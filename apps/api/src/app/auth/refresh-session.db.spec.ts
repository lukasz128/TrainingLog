import { ConfigService } from '@nestjs/config';
import {
  AuthEnvironmentVariables,
  hashRefreshToken,
  RefreshSession,
  RefreshSessionService,
  User,
} from 'api-auth';
import { randomUUID } from 'node:crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';

/**
 * Runs against a real Postgres only when TEST_DATABASE_URL is set, e.g.
 *   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/traininglog npx nx test api
 * It creates its own temporary schema and drops it afterwards, so it never
 * touches the app's tables. Skipped otherwise.
 */
const DATABASE_URL = process.env['TEST_DATABASE_URL'];
const describeDb = DATABASE_URL ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-13T12:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

describeDb('RefreshSession on Postgres', () => {
  const schema = `test_refresh_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let admin: DataSource;
  let db: DataSource;
  let sessions: Repository<RefreshSession>;
  let service: RefreshSessionService;
  let user: User;

  beforeAll(async () => {
    admin = await new DataSource({
      type: 'postgres',
      url: DATABASE_URL,
    }).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);

    db = await new DataSource({
      type: 'postgres',
      url: DATABASE_URL,
      schema,
      entities: [User, RefreshSession],
      synchronize: true,
    }).initialize();
    sessions = db.getRepository(RefreshSession);
    service = new RefreshSessionService(sessions, {
      getOrThrow: (key: string) =>
        ({ REFRESH_TTL: '30d', REFRESH_ABSOLUTE_TTL: '90d' })[key],
    } as unknown as ConfigService<AuthEnvironmentVariables, true>);
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.destroy();
  });

  beforeEach(async () => {
    await db.query(
      `TRUNCATE "${schema}"."refresh_session", "${schema}"."user"`,
    );
    user = await db
      .getRepository(User)
      .save(
        db
          .getRepository(User)
          .create({ email: `${randomUUID()}@x.test`, password: 'x' }),
      );
  });

  it('rejects a duplicate tokenHash (unique constraint)', async () => {
    const { session } = await service.create({ userId: user.id }, NOW);

    const duplicate = sessions.create({
      ...session,
      id: undefined,
      familyId: randomUUID(),
    });
    const error = await sessions.save(duplicate).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(QueryFailedError);
    expect(
      ((error as QueryFailedError).driverError as { code?: string }).code,
    ).toBe('23505');
  });

  it('finds an active session by the hash of its raw token', async () => {
    const { session, refreshToken } = await service.create(
      { userId: user.id },
      NOW,
    );

    const found = await service.findActiveByHash(
      hashRefreshToken(refreshToken),
      at(1000),
    );
    expect(found?.id).toBe(session.id);
    expect(found?.expiresAt).toEqual(at(30 * DAY_MS));

    expect(
      await service.findActiveByHash(hashRefreshToken('other'), at(1000)),
    ).toBeNull();
    expect(
      await service.findActiveByHash(
        hashRefreshToken(refreshToken),
        at(31 * DAY_MS),
      ),
    ).toBeNull();
  });

  it('never stores the raw token', async () => {
    const { refreshToken } = await service.create({ userId: user.id }, NOW);

    const rows: unknown[] = await db.query(
      `SELECT * FROM "${schema}"."refresh_session"`,
    );
    expect(JSON.stringify(rows)).not.toContain(refreshToken);
  });

  it('revokes the whole family on logout, and only that family', async () => {
    const first = await service.create({ userId: user.id }, NOW);
    const rotated = await service.create(
      {
        userId: user.id,
        familyId: first.session.familyId,
        absoluteExpiresAt: first.session.absoluteExpiresAt,
      },
      NOW,
    );
    const otherLogin = await service.create({ userId: user.id }, NOW);

    await service.revokeForLogout(rotated.refreshToken, at(1000));
    await service.revokeForLogout(rotated.refreshToken, at(2000)); // idempotent

    const byId = async (id: string) => sessions.findOneByOrFail({ id });
    expect((await byId(first.session.id)).revokedAt).toEqual(at(1000));
    expect((await byId(rotated.session.id)).revokedAt).toEqual(at(1000));
    expect((await byId(otherLogin.session.id)).revokedAt).toBeNull();
  });

  it('deleteExpired removes expired and revoked rows and keeps usable ones', async () => {
    const active = await service.create({ userId: user.id }, NOW);
    const consumed = await service.create({ userId: user.id }, NOW);
    await sessions.update(consumed.session.id, { consumedAt: at(1000) });
    const expired = await service.create({ userId: user.id }, at(-31 * DAY_MS));
    const revoked = await service.create({ userId: user.id }, NOW);
    await service.revokeFamily(revoked.session.familyId, NOW);

    await expect(service.deleteExpired(at(2000))).resolves.toBe(2);

    const left = (await sessions.find()).map((s) => s.id).sort();
    expect(left).toEqual([active.session.id, consumed.session.id].sort());
    expect(left).not.toContain(expired.session.id);
  });

  it('deleteExpired keeps consumed rows until the absolute expiry, so old tokens are still detected as reuse', async () => {
    const login = await service.create({ userId: user.id }, NOW);
    const rotated = await service.rotate(login.refreshToken, at(29 * DAY_MS));
    expect(rotated.status).toBe('rotated');

    await service.deleteExpired(at(40 * DAY_MS));

    await expect(
      service.rotate(login.refreshToken, at(40 * DAY_MS)),
    ).resolves.toMatchObject({ status: 'reused' });

    const other = await service.create({ userId: user.id }, NOW);
    await sessions.update(other.session.id, { consumedAt: at(1000) });
    await service.deleteExpired(at(90 * DAY_MS));
    await expect(sessions.count()).resolves.toBe(0);
  });

  it('logout racing a refresh of the same token never leaves a live session', async () => {
    const login = await service.create({ userId: user.id }, NOW);
    let logout: Promise<void> | undefined;

    // An in-flight rotation: token row locked, replacement not committed yet.
    await db.transaction(async (manager) => {
      await manager.getRepository(RefreshSession).findOneOrFail({
        where: { id: login.session.id },
        lock: { mode: 'pessimistic_write' },
      });
      await service.create(
        {
          userId: user.id,
          familyId: login.session.familyId,
          absoluteExpiresAt: login.session.absoluteExpiresAt,
        },
        NOW,
        manager,
      );
      await manager
        .getRepository(RefreshSession)
        .update(login.session.id, { consumedAt: at(1000) });
      logout = service.revokeForLogout(login.refreshToken, at(1000));
      // Let the logout reach the locked row before this commits.
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    await logout;

    const rows = await sessions.find();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
  });

  it('deletes sessions when their user is deleted (ON DELETE CASCADE)', async () => {
    await service.create({ userId: user.id }, NOW);
    await db.getRepository(User).delete({ id: user.id });

    await expect(sessions.count()).resolves.toBe(0);
  });

  describe('rotate', () => {
    const byId = (id: string) => sessions.findOneByOrFail({ id });

    it('consumes the token and links a replacement in the same family', async () => {
      const login = await service.create({ userId: user.id }, NOW);

      const result = await service.rotate(login.refreshToken, at(DAY_MS));

      expect(result.status).toBe('rotated');
      if (result.status !== 'rotated') return;
      const old = await byId(login.session.id);
      const next = await byId(result.session.id);
      expect(old.consumedAt).toEqual(at(DAY_MS));
      expect(old.replacedById).toBe(next.id);
      expect(next.familyId).toBe(login.session.familyId);
      expect(next.absoluteExpiresAt).toEqual(login.session.absoluteExpiresAt);
      expect(next.expiresAt).toEqual(at(31 * DAY_MS));
      expect(next.tokenHash).toBe(hashRefreshToken(result.refreshToken));
      expect(next.consumedAt).toBeNull();
    });

    it('rejects a consumed token as reuse and revokes the whole family', async () => {
      const login = await service.create({ userId: user.id }, NOW);
      const first = await service.rotate(login.refreshToken, at(1000));
      if (first.status !== 'rotated') throw new Error('rotation failed');
      const otherLogin = await service.create({ userId: user.id }, NOW);

      await expect(
        service.rotate(login.refreshToken, at(2000)),
      ).resolves.toEqual({
        status: 'reused',
        userId: user.id,
        familyId: login.session.familyId,
      });

      expect((await byId(login.session.id)).revokedAt).toEqual(at(2000));
      expect((await byId(first.session.id)).revokedAt).toEqual(at(2000));
      expect((await byId(otherLogin.session.id)).revokedAt).toBeNull();
      // The legitimate holder's newer token is dead too.
      await expect(
        service.rotate(first.refreshToken, at(3000)),
      ).resolves.toEqual({ status: 'invalid' });
    });

    it('rejects a revoked token', async () => {
      const login = await service.create({ userId: user.id }, NOW);
      await service.revokeForLogout(login.refreshToken, at(1000));

      await expect(
        service.rotate(login.refreshToken, at(2000)),
      ).resolves.toEqual({ status: 'invalid' });
    });

    it('rejects an expired token and an unknown one', async () => {
      const login = await service.create({ userId: user.id }, NOW);

      await expect(
        service.rotate(login.refreshToken, at(30 * DAY_MS)),
      ).resolves.toEqual({ status: 'invalid' });
      await expect(service.rotate('unknown', NOW)).resolves.toEqual({
        status: 'invalid',
      });
      expect((await byId(login.session.id)).consumedAt).toBeNull();
    });

    it('never extends the absolute expiry', async () => {
      const login = await service.create({ userId: user.id }, NOW);
      let token = login.refreshToken;
      for (const day of [29, 58, 87]) {
        const result = await service.rotate(token, at(day * DAY_MS));
        if (result.status !== 'rotated') throw new Error(`day ${day}`);
        token = result.refreshToken;
        expect(result.session.absoluteExpiresAt).toEqual(at(90 * DAY_MS));
      }
      // Last rotation's sliding expiry is capped at the absolute one.
      await expect(
        service.rotate(token, at(90 * DAY_MS)),
      ).resolves.toEqual({ status: 'invalid' });
    });

    it.each([2, 5])(
      '%i concurrent refreshes of one token: exactly one succeeds, the family is revoked',
      async (parallel) => {
        const login = await service.create({ userId: user.id }, NOW);

        const results = await Promise.all(
          Array.from({ length: parallel }, () =>
            service.rotate(login.refreshToken, at(1000)),
          ),
        );

        // The first loser detects reuse and revokes the family; any later
        // loser then finds the row revoked (`invalid`). Both are a 401.
        const statuses = results.map((r) => r.status);
        expect(statuses.filter((s) => s === 'rotated')).toHaveLength(1);
        expect(statuses.filter((s) => s === 'reused')).toHaveLength(1);
        expect(statuses.filter((s) => s === 'invalid')).toHaveLength(
          parallel - 2,
        );
        // One replacement only, and reuse revoked the whole family.
        const rows = await sessions.find({
          where: { familyId: login.session.familyId },
        });
        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.revokedAt !== null)).toBe(true);
      },
    );
  });
});
