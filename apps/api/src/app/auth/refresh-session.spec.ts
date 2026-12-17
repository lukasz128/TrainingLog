import { ConfigService } from '@nestjs/config';
import {
  AuthEnvironmentVariables,
  generateRefreshToken,
  hashRefreshToken,
  isRefreshSessionActive,
  REFRESH_SESSION_TOKEN_HASH_UNIQUE_INDEX,
  RefreshSession,
  RefreshSessionService,
  User,
} from 'api-auth';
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
    it('finds the session by the hash of the raw token and revokes its family', async () => {
      repo.findOne.mockResolvedValue(sessionRow({ familyId: 'family-9' }));

      await service.revokeForLogout('raw-token', NOW);

      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tokenHash: hashRefreshToken('raw-token') },
        }),
      );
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
