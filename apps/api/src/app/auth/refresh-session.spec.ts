import { ConfigService } from '@nestjs/config';
import {
  AuthEnvironmentVariables,
  generateRefreshToken,
  hashRefreshToken,
  isRefreshSessionActive,
  REFRESH_SESSION_CLEANUP_INTERVAL_MS,
  REFRESH_SESSION_TOKEN_HASH_UNIQUE_INDEX,
  RefreshSession,
  RefreshSessionService,
  User,
} from 'api-auth';
import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { EntityManager, getMetadataArgsStorage, Repository } from 'typeorm';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-13T12:00:00.000Z');

function at(offsetMs: number): Date {
  return new Date(NOW.getTime() + offsetMs);
}

function sessionRow(overrides: Partial<RefreshSession> = {}): RefreshSession {
  return {
    id: 'session-1',
    userId: 'user-1',
    familyId: 'family-1',
    tokenHash: hashRefreshToken('raw-token'),
    createdAt: at(-DAY_MS),
    expiresAt: at(29 * DAY_MS),
    absoluteExpiresAt: at(89 * DAY_MS),
    consumedAt: null,
    revokedAt: null,
    replacedById: null,
    ...overrides,
  } as RefreshSession;
}

function config(
  values: Partial<AuthEnvironmentVariables> = {},
): ConfigService<AuthEnvironmentVariables, true> {
  const all: Record<string, string> = {
    REFRESH_TTL: '30d',
    REFRESH_ABSOLUTE_TTL: '90d',
    ...values,
  };
  return {
    getOrThrow: (key: string) => {
      if (!(key in all)) throw new Error(`missing ${key}`);
      return all[key];
    },
  } as unknown as ConfigService<AuthEnvironmentVariables, true>;
}

describe('refresh token helpers', () => {
  it('generates 32 random bytes as base64url (43 chars, no padding)', () => {
    const token = generateRefreshToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
  });

  it('generates a different token every time', () => {
    const tokens = new Set(
      Array.from({ length: 100 }, () => generateRefreshToken()),
    );
    expect(tokens.size).toBe(100);
  });

  it('hashes to SHA-256 hex, deterministically', () => {
    const token = generateRefreshToken();
    const expected = createHash('sha256').update(token).digest('hex');

    expect(hashRefreshToken(token)).toBe(expected);
    expect(hashRefreshToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRefreshToken(token)).toBe(hashRefreshToken(token));
    expect(hashRefreshToken(token)).not.toBe(
      hashRefreshToken(generateRefreshToken()),
    );
  });
});

describe('isRefreshSessionActive (expiry checks)', () => {
  it('is active when unused, unrevoked and before both expiries', () => {
    expect(isRefreshSessionActive(sessionRow(), NOW)).toBe(true);
  });

  it.each([
    ['consumed', { consumedAt: at(-1000) }],
    ['revoked', { revokedAt: at(-1000) }],
    ['past sliding expiry', { expiresAt: at(-1) }],
    ['exactly at sliding expiry', { expiresAt: NOW }],
    ['past absolute expiry', { absoluteExpiresAt: at(-1) }],
    ['exactly at absolute expiry', { absoluteExpiresAt: NOW }],
  ])('is not active when %s', (_label, overrides) => {
    expect(isRefreshSessionActive(sessionRow(overrides), NOW)).toBe(false);
  });

  it('becomes inactive as time passes', () => {
    const session = sessionRow({ expiresAt: at(1000) });
    expect(isRefreshSessionActive(session, at(999))).toBe(true);
    expect(isRefreshSessionActive(session, at(1000))).toBe(false);
  });
});

type SessionsRepo = jest.Mocked<
  Pick<Repository<RefreshSession>, 'create' | 'save' | 'findOne' | 'update'>
>;

describe('RefreshSessionService', () => {
  let repo: SessionsRepo;
  let service: RefreshSessionService;

  beforeEach(() => {
    repo = {
      create: jest.fn((data) => data as RefreshSession),
      save: jest.fn(
        async (row) => ({ id: 'new-id', ...row }) as RefreshSession,
      ),
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 2 }),
    } as unknown as SessionsRepo;
    service = new RefreshSessionService(
      repo as unknown as Repository<RefreshSession>,
      config(),
    );
  });

  describe('create', () => {
    it('starts a new family with REFRESH_TTL / REFRESH_ABSOLUTE_TTL', async () => {
      const { session } = await service.create({ userId: 'user-1' }, NOW);

      expect(session.userId).toBe('user-1');
      expect(session.familyId).toMatch(UUID);
      expect(session.expiresAt).toEqual(at(30 * DAY_MS));
      expect(session.absoluteExpiresAt).toEqual(at(90 * DAY_MS));
      expect(session.consumedAt).toBeNull();
      expect(session.revokedAt).toBeNull();
      expect(session.replacedById).toBeNull();
    });

    it('stores only the SHA-256 hash and returns the raw token', async () => {
      const { session, refreshToken } = await service.create(
        { userId: 'user-1' },
        NOW,
      );

      expect(refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(session.tokenHash).toBe(hashRefreshToken(refreshToken));
      const persisted = JSON.stringify(repo.save.mock.calls);
      expect(persisted).not.toContain(refreshToken);
    });

    it('gives every login its own family and token', async () => {
      const a = await service.create({ userId: 'user-1' }, NOW);
      const b = await service.create({ userId: 'user-1' }, NOW);

      expect(a.session.familyId).not.toBe(b.session.familyId);
      expect(a.refreshToken).not.toBe(b.refreshToken);
      expect(a.session.tokenHash).not.toBe(b.session.tokenHash);
    });

    it('keeps family and absolute expiry when rotating', async () => {
      const absoluteExpiresAt = at(60 * DAY_MS);
      const { session } = await service.create(
        { userId: 'user-1', familyId: 'family-1', absoluteExpiresAt },
        NOW,
      );

      expect(session.familyId).toBe('family-1');
      expect(session.absoluteExpiresAt).toEqual(absoluteExpiresAt);
      expect(session.expiresAt).toEqual(at(30 * DAY_MS));
    });

    it('never lets the sliding expiry pass the absolute expiry', async () => {
      const absoluteExpiresAt = at(5 * DAY_MS);
      const { session } = await service.create(
        { userId: 'user-1', familyId: 'family-1', absoluteExpiresAt },
        NOW,
      );

      expect(session.expiresAt).toEqual(absoluteExpiresAt);
    });

    it('reads TTLs from config', async () => {
      service = new RefreshSessionService(
        repo as unknown as Repository<RefreshSession>,
        config({ REFRESH_TTL: '1h', REFRESH_ABSOLUTE_TTL: '2d' }),
      );
      const { session } = await service.create({ userId: 'user-1' }, NOW);

      expect(session.expiresAt).toEqual(at(60 * 60 * 1000));
      expect(session.absoluteExpiresAt).toEqual(at(2 * DAY_MS));
    });
  });

  describe('findActiveByHash (hash lookup)', () => {
    it('looks the session up by hash and returns it when active', async () => {
      const row = sessionRow();
      repo.findOne.mockResolvedValue(row);

      await expect(service.findActiveByHash(row.tokenHash, NOW)).resolves.toBe(
        row,
      );
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { tokenHash: row.tokenHash },
      });
    });

    it('returns null for an unknown hash', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        service.findActiveByHash(hashRefreshToken('nope'), NOW),
      ).resolves.toBeNull();
    });

    it.each([
      ['consumed', { consumedAt: at(-1000) }],
      ['revoked', { revokedAt: at(-1000) }],
      ['expired', { expiresAt: at(-1) }],
      ['past absolute expiry', { absoluteExpiresAt: at(-1) }],
    ])('returns null when the session is %s', async (_label, overrides) => {
      repo.findOne.mockResolvedValue(sessionRow(overrides));
      await expect(
        service.findActiveByHash(hashRefreshToken('raw-token'), NOW),
      ).resolves.toBeNull();
    });
  });

  describe('revokeFamily', () => {
    it('revokes every unrevoked session of the family', async () => {
      await expect(service.revokeFamily('family-1', NOW)).resolves.toBe(2);

      expect(repo.update).toHaveBeenCalledWith(
        { familyId: 'family-1', revokedAt: expect.anything() },
        { revokedAt: NOW },
      );
    });
  });

  describe('revokeForLogout', () => {
    let transaction: jest.Mock;

    beforeEach(() => {
      transaction = jest.fn((work: (m: EntityManager) => unknown) =>
        work({ getRepository: () => repo } as unknown as EntityManager),
      );
      Object.assign(repo, { manager: { transaction } });
    });

    it('locks the session by the hash of the raw token and revokes its family', async () => {
      repo.findOne.mockResolvedValue(sessionRow({ familyId: 'family-9' }));

      await service.revokeForLogout('raw-token', NOW);

      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tokenHash: hashRefreshToken('raw-token') },
          lock: { mode: 'pessimistic_write' },
        }),
      );
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(repo.update).toHaveBeenCalledWith(
        { familyId: 'family-9', revokedAt: expect.anything() },
        { revokedAt: NOW },
      );
    });

    it('is a silent no-op for an unknown token', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.revokeForLogout('unknown', NOW),
      ).resolves.toBeUndefined();
      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe('rotate (transaction logic; the real locking is in refresh-session.db.spec.ts)', () => {
    let txRepo: SessionsRepo;
    let manager: EntityManager;
    let transaction: jest.Mock;

    beforeEach(() => {
      txRepo = {
        create: jest.fn((data) => data as RefreshSession),
        save: jest.fn(
          async (row) => ({ id: 'replacement-id', ...row }) as RefreshSession,
        ),
        findOne: jest.fn(),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      } as unknown as SessionsRepo;
      manager = {
        getRepository: jest.fn().mockReturnValue(txRepo),
      } as unknown as EntityManager;
      transaction = jest.fn((work: (m: EntityManager) => unknown) =>
        work(manager),
      );
      Object.assign(repo, { manager: { transaction } });
    });

    it('locks the row by hash inside one transaction', async () => {
      txRepo.findOne.mockResolvedValue(sessionRow());

      await service.rotate('raw-token', NOW);

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(txRepo.findOne).toHaveBeenCalledWith({
        where: { tokenHash: hashRefreshToken('raw-token') },
        lock: { mode: 'pessimistic_write' },
      });
      expect(repo.findOne).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('consumes the token and inserts a replacement in the same family', async () => {
      txRepo.findOne.mockResolvedValue(sessionRow());

      const result = await service.rotate('raw-token', NOW);

      expect(result.status).toBe('rotated');
      if (result.status !== 'rotated') return;
      expect(result.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(result.refreshToken).not.toBe('raw-token');
      expect(result.session).toMatchObject({
        id: 'replacement-id',
        userId: 'user-1',
        familyId: 'family-1',
        tokenHash: hashRefreshToken(result.refreshToken),
        absoluteExpiresAt: at(89 * DAY_MS),
        expiresAt: at(30 * DAY_MS),
      });
      expect(txRepo.update).toHaveBeenCalledWith(
        {
          id: 'session-1',
          consumedAt: expect.anything(),
          revokedAt: expect.anything(),
        },
        { consumedAt: NOW, replacedById: 'replacement-id' },
      );
    });

    it.each([
      ['unknown', null],
      ['revoked', sessionRow({ revokedAt: at(-1000) })],
      ['expired', sessionRow({ expiresAt: at(-1) })],
      ['past absolute expiry', sessionRow({ absoluteExpiresAt: at(-1) })],
    ])('returns invalid for a %s token and writes nothing', async (_l, row) => {
      txRepo.findOne.mockResolvedValue(row);

      await expect(service.rotate('raw-token', NOW)).resolves.toEqual({
        status: 'invalid',
      });
      expect(txRepo.save).not.toHaveBeenCalled();
      expect(txRepo.update).not.toHaveBeenCalled();
    });

    it('treats a consumed token as reuse and revokes its family', async () => {
      txRepo.findOne.mockResolvedValue(
        sessionRow({ consumedAt: at(-1000), familyId: 'family-3' }),
      );

      await expect(service.rotate('raw-token', NOW)).resolves.toEqual({
        status: 'reused',
        userId: 'user-1',
        familyId: 'family-3',
      });
      expect(txRepo.save).not.toHaveBeenCalled();
      expect(txRepo.update).toHaveBeenCalledWith(
        { familyId: 'family-3', revokedAt: expect.anything() },
        { revokedAt: NOW },
      );
    });

    it('checks reuse before expiry, so an old stolen token still revokes the family', async () => {
      txRepo.findOne.mockResolvedValue(
        sessionRow({ consumedAt: at(-40 * DAY_MS), expiresAt: at(-1) }),
      );

      await expect(service.rotate('raw-token', NOW)).resolves.toMatchObject({
        status: 'reused',
      });
    });

    it('fails the transaction if the row was consumed after all', async () => {
      txRepo.findOne.mockResolvedValue(sessionRow());
      txRepo.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });

      await expect(service.rotate('raw-token', NOW)).rejects.toThrow(
        'Refresh session changed during rotation',
      );
    });
  });

  describe('cleanUpIfDue', () => {
    let deleteExpired: jest.SpyInstance;

    beforeEach(() => {
      deleteExpired = jest
        .spyOn(service, 'deleteExpired')
        .mockResolvedValue(0);
    });

    it('runs on the first call, then at most once per interval', async () => {
      await service.cleanUpIfDue(NOW);
      await service.cleanUpIfDue(at(REFRESH_SESSION_CLEANUP_INTERVAL_MS - 1));
      expect(deleteExpired).toHaveBeenCalledTimes(1);
      expect(deleteExpired).toHaveBeenCalledWith(NOW);

      await service.cleanUpIfDue(at(REFRESH_SESSION_CLEANUP_INTERVAL_MS));
      expect(deleteExpired).toHaveBeenCalledTimes(2);
    });

    it('swallows a failure and logs only the error name', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      deleteExpired.mockRejectedValue(new Error('row with secret-hash'));

      await expect(service.cleanUpIfDue(NOW)).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledWith(
        'Refresh session cleanup failed: Error',
      );
      warn.mockRestore();
    });
  });

  it('uses the given EntityManager instead of the injected repository', async () => {
    const txRepo = {
      findOne: jest.fn().mockResolvedValue(sessionRow()),
    };
    const manager = {
      getRepository: jest.fn().mockReturnValue(txRepo),
    } as unknown as EntityManager;

    await service.findActiveByHash('hash', NOW, manager);

    expect(manager.getRepository).toHaveBeenCalledWith(RefreshSession);
    expect(txRepo.findOne).toHaveBeenCalled();
    expect(repo.findOne).not.toHaveBeenCalled();
  });
});

describe('RefreshSession entity mapping (unique constraint)', () => {
  const storage = getMetadataArgsStorage();

  it('has a unique index on tokenHash', () => {
    const index = storage.indices.find(
      (i) =>
        i.target === RefreshSession &&
        i.name === REFRESH_SESSION_TOKEN_HASH_UNIQUE_INDEX,
    );
    expect(index?.unique).toBe(true);
    expect(index?.columns).toEqual(['tokenHash']);
  });

  it('deletes sessions with their user (FK ON DELETE CASCADE)', () => {
    const relation = storage.relations.find(
      (r) => r.target === RefreshSession && r.propertyName === 'user',
    );
    expect(relation?.relationType).toBe('many-to-one');
    expect(relation?.options.onDelete).toBe('CASCADE');
    expect((relation?.type as () => unknown)()).toBe(User);
  });

  it('maps consumedAt, revokedAt and replacedById as nullable', () => {
    const nullable = storage.columns
      .filter((c) => c.target === RefreshSession && c.options.nullable)
      .map((c) => c.propertyName)
      .sort();
    expect(nullable).toEqual(['consumedAt', 'replacedById', 'revokedAt']);
  });
});
