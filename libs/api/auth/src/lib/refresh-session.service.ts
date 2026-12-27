import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { AuthEnvironmentVariables, durationToSeconds } from './auth.config';
import { RefreshSession } from './refresh-session.entity';

/** 32 random bytes = 256 bits of entropy. */
export const REFRESH_TOKEN_BYTES = 32;

/** New opaque refresh token: 32 random bytes, base64url (43 chars). */
export function generateRefreshToken(): string {
  return randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
}

/** SHA-256 hex of a raw refresh token: the only form that is stored. */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * `true` when the session can still be used: not consumed, not revoked,
 * and both the sliding and the absolute expiry are in the future.
 */
export function isRefreshSessionActive(
  session: Pick<
    RefreshSession,
    'consumedAt' | 'revokedAt' | 'expiresAt' | 'absoluteExpiresAt'
  >,
  now: Date = new Date(),
): boolean {
  return (
    session.consumedAt === null &&
    session.revokedAt === null &&
    session.expiresAt.getTime() > now.getTime() &&
    session.absoluteExpiresAt.getTime() > now.getTime()
  );
}

export interface CreateRefreshSessionInput {
  userId: string;
  /** Omit to start a new family (login); pass it when rotating. */
  familyId?: string;
  /** Omit for a new family; pass the consumed session's value when rotating. */
  absoluteExpiresAt?: Date;
}

export interface CreatedRefreshSession {
  session: RefreshSession;
  /** Raw token for the client. Never store or log it. */
  refreshToken: string;
}

/**
 * Outcome of `RefreshSessionService.rotate()`:
 * - `rotated`: the token was consumed and `session` / `refreshToken` replace it.
 * - `reused`: the token had already been consumed; its whole family has been
 *   revoked (committed) and the caller must answer `401`.
 * - `invalid`: unknown, revoked or expired token; the caller must answer `401`.
 */
export type RefreshRotationResult =
  | ({ status: 'rotated' } & CreatedRefreshSession)
  | { status: 'reused'; userId: string; familyId: string }
  | { status: 'invalid' };

/**
 * Persistence for refresh sessions. Every method except `rotate` (which opens
 * its own transaction) takes an optional `EntityManager`, so callers can run
 * them inside a transaction.
 *
 * Timestamps are compared against a JS `Date` (never SQL `now()`), because the
 * columns are `timestamp` without time zone, like the rest of the schema.
 */
@Injectable()
export class RefreshSessionService {
  private readonly ttlSeconds: number;
  private readonly absoluteTtlSeconds: number;

  constructor(
    @InjectRepository(RefreshSession)
    private readonly sessions: Repository<RefreshSession>,
    config: ConfigService<AuthEnvironmentVariables, true>,
  ) {
    this.ttlSeconds = durationToSeconds(
      config.getOrThrow('REFRESH_TTL', { infer: true }),
    );
    this.absoluteTtlSeconds = durationToSeconds(
      config.getOrThrow('REFRESH_ABSOLUTE_TTL', { infer: true }),
    );
  }

  /** Stores a new session and returns it with its raw token. */
  async create(
    input: CreateRefreshSessionInput,
    now: Date = new Date(),
    manager?: EntityManager,
  ): Promise<CreatedRefreshSession> {
    const refreshToken = generateRefreshToken();
    const absoluteExpiresAt =
      input.absoluteExpiresAt ?? addSeconds(now, this.absoluteTtlSeconds);
    const slidingExpiresAt = addSeconds(now, this.ttlSeconds);

    const repo = this.repo(manager);
    const session = await repo.save(
      repo.create({
        userId: input.userId,
        familyId: input.familyId ?? randomUUID(),
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt:
          slidingExpiresAt < absoluteExpiresAt
            ? slidingExpiresAt
            : absoluteExpiresAt,
        absoluteExpiresAt,
        consumedAt: null,
        revokedAt: null,
        replacedById: null,
      }),
    );

    return { session, refreshToken };
  }

  /**
   * The session for this hash if it is active (see `isRefreshSessionActive`),
   * otherwise `null`. Callers that must tell "consumed" apart (reuse
   * detection) read the row themselves inside their transaction.
   */
  async findActiveByHash(
    tokenHash: string,
    now: Date = new Date(),
    manager?: EntityManager,
  ): Promise<RefreshSession | null> {
    const session = await this.repo(manager).findOne({
      where: { tokenHash },
    });
    return session && isRefreshSessionActive(session, now) ? session : null;
  }

  /** Revokes every not-yet-revoked session of the family. Returns the count. */
  async revokeFamily(
    familyId: string,
    now: Date = new Date(),
    manager?: EntityManager,
  ): Promise<number> {
    const result = await this.repo(manager).update(
      { familyId, revokedAt: IsNull() },
      { revokedAt: now },
    );
    return result.affected ?? 0;
  }

  /**
   * Logout: revokes the family of the given raw token. Unknown, expired or
   * already revoked tokens are a silent no-op, so logout is idempotent and
   * reveals nothing.
   */
  async revokeForLogout(
    refreshToken: string,
    now: Date = new Date(),
    manager?: EntityManager,
  ): Promise<void> {
    const session = await this.repo(manager).findOne({
      where: { tokenHash: hashRefreshToken(refreshToken) },
      select: { id: true, familyId: true },
    });
    if (session) {
      await this.revokeFamily(session.familyId, now, manager);
    }
  }

  /**
   * Atomically consumes `refreshToken` and issues its replacement.
   *
   * Runs in one transaction and locks the token's row (`SELECT ... FOR
   * UPDATE`), so two concurrent calls with the same token are serialized: the
   * first rotates it, the second then sees it consumed and is treated as
   * reuse, which revokes the family. The client is expected to serialize its
   * refreshes, so a parallel refresh of one token is suspicious by design.
   *
   * Checks, in order: unknown or revoked -> `invalid`; already consumed ->
   * `reused` (checked before expiry, so a stolen old token always kills the
   * family); past either expiry -> `invalid`; otherwise the row is marked
   * consumed, linked to its replacement (`replacedById`), and the replacement
   * keeps the family id and `absoluteExpiresAt`.
   */
  async rotate(
    refreshToken: string,
    now: Date = new Date(),
  ): Promise<RefreshRotationResult> {
    const tokenHash = hashRefreshToken(refreshToken);

    return this.sessions.manager.transaction(async (manager) => {
      const repo = this.repo(manager);
      const current = await repo.findOne({
        where: { tokenHash },
        lock: { mode: 'pessimistic_write' },
      });

      if (!current || current.revokedAt !== null) {
        return { status: 'invalid' };
      }

      if (current.consumedAt !== null) {
        // Returned, not thrown: throwing would roll back the revocation.
        await this.revokeFamily(current.familyId, now, manager);
        return {
          status: 'reused',
          userId: current.userId,
          familyId: current.familyId,
        };
      }

      if (!isRefreshSessionActive(current, now)) {
        return { status: 'invalid' };
      }

      const replacement = await this.create(
        {
          userId: current.userId,
          familyId: current.familyId,
          absoluteExpiresAt: current.absoluteExpiresAt,
        },
        now,
        manager,
      );

      // Compare-and-set on top of the row lock: if the row was consumed after
      // all, fail the transaction so the replacement is rolled back too.
      const consumed = await repo.update(
        { id: current.id, consumedAt: IsNull(), revokedAt: IsNull() },
        { consumedAt: now, replacedById: replacement.session.id },
      );
      if (consumed.affected !== 1) {
        throw new Error('Refresh session changed during rotation');
      }

      return { status: 'rotated', ...replacement };
    });
  }

  /**
   * Deletes rows that can never be used again: past either expiry, or
   * revoked. Consumed rows that are still within their expiry are kept so
   * that reuse of a rotated token can still be detected. Returns the count.
   */
  async deleteExpired(
    now: Date = new Date(),
    manager?: EntityManager,
  ): Promise<number> {
    const result = await this.repo(manager)
      .createQueryBuilder()
      .delete()
      .from(RefreshSession)
      .where('"expiresAt" <= :now', { now })
      .orWhere('"absoluteExpiresAt" <= :now', { now })
      .orWhere('"revokedAt" IS NOT NULL')
      .execute();
    return result.affected ?? 0;
  }

  private repo(manager?: EntityManager): Repository<RefreshSession> {
    return manager ? manager.getRepository(RefreshSession) : this.sessions;
  }
}

function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}
