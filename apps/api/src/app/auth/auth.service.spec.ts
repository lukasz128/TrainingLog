import {
  ConflictException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  AuthEnvironmentVariables,
  AuthService,
  PasswordHasher,
  RefreshRotationResult,
  RefreshSession,
  RefreshSessionService,
  User,
} from 'api-auth';
import { QueryFailedError, Repository } from 'typeorm';

type RefreshSessionsMock = jest.Mocked<
  Pick<
    RefreshSessionService,
    'create' | 'rotate' | 'revokeFamily' | 'revokeForLogout' | 'cleanUpIfDue'
  >
>;

const config = {
  getOrThrow: (key: string) => ({ JWT_ACCESS_TTL: '15m' })[key],
} as unknown as ConfigService<AuthEnvironmentVariables, true>;

function sessionOf(familyId: string, userId = 'user-1'): RefreshSession {
  return { id: `session-of-${familyId}`, familyId, userId } as RefreshSession;
}

type UsersRepo = jest.Mocked<
  Pick<Repository<User>, 'findOne' | 'create' | 'save'>
>;

describe('AuthService', () => {
  const hasher = new PasswordHasher();
  let repo: UsersRepo;
  let jwt: jest.Mocked<Pick<JwtService, 'signAsync'>>;
  let refreshSessions: RefreshSessionsMock;
  let service: AuthService;
  let storedHash: string;

  beforeAll(async () => {
    storedHash = await hasher.hash('correct-horse');
  });

  beforeEach(() => {
    repo = {
      findOne: jest.fn(),
      create: jest.fn((data) => data as User),
      save: jest.fn(async (user) => user as User),
    } as unknown as UsersRepo;
    jwt = { signAsync: jest.fn().mockResolvedValue('signed.jwt') };
    let family = 0;
    refreshSessions = {
      create: jest.fn(async ({ userId }: { userId: string }) => ({
        session: sessionOf(`family-${++family}`, userId),
        refreshToken: `refresh-${family}`,
      })),
      rotate: jest.fn(),
      revokeFamily: jest.fn().mockResolvedValue(1),
      revokeForLogout: jest.fn().mockResolvedValue(undefined),
      cleanUpIfDue: jest.fn().mockResolvedValue(undefined),
    };
    service = new AuthService(
      repo as unknown as Repository<User>,
      jwt as unknown as JwtService,
      hasher,
      refreshSessions as unknown as RefreshSessionService,
      config,
    );
  });

  function existingUser(overrides: Partial<User> = {}): User {
    return {
      id: 'user-1',
      email: 'dev@traininglog.local',
      password: storedHash,
      isActive: true,
      ...overrides,
    } as User;
  }

  describe('login', () => {
    it('returns an access + refresh pair and the public profile', async () => {
      repo.findOne.mockResolvedValue(existingUser());

      await expect(
        service.login({
          email: 'dev@traininglog.local',
          password: 'correct-horse',
        }),
      ).resolves.toEqual({
        accessToken: 'signed.jwt',
        accessTokenExpiresIn: 15 * 60,
        refreshToken: 'refresh-1',
        user: { id: 'user-1', email: 'dev@traininglog.local' },
      });
      expect(refreshSessions.create).toHaveBeenCalledWith({ userId: 'user-1' });
      expect(refreshSessions.cleanUpIfDue).toHaveBeenCalledTimes(1);
    });

    it('never returns the password hash', async () => {
      repo.findOne.mockResolvedValue(existingUser());

      const result = await service.login({
        email: 'dev@traininglog.local',
        password: 'correct-horse',
      });

      expect(JSON.stringify(result)).not.toContain(storedHash);
    });

    it('does not create a session for bad credentials', async () => {
      repo.findOne.mockResolvedValue(existingUser());

      await service
        .login({ email: 'dev@traininglog.local', password: 'nope' })
        .catch(() => undefined);

      expect(refreshSessions.create).not.toHaveBeenCalled();
      expect(refreshSessions.cleanUpIfDue).not.toHaveBeenCalled();
    });

    it('signs only { sub, sid }, with sid = a new family id per login', async () => {
      repo.findOne.mockResolvedValue(existingUser());
      const credentials = {
        email: 'dev@traininglog.local',
        password: 'correct-horse',
      };

      await service.login(credentials);
      await service.login(credentials);

      const [first, second] = jwt.signAsync.mock.calls.map(
        ([payload]) => payload as Record<string, unknown>,
      );
      expect(Object.keys(first).sort()).toEqual(['sid', 'sub']);
      expect(first).toEqual({ sub: 'user-1', sid: 'family-1' });
      expect(second).toEqual({ sub: 'user-1', sid: 'family-2' });
    });

    it('looks the user up by normalized email only and selects the hash', async () => {
      repo.findOne.mockResolvedValue(existingUser());

      await service.login({
        email: '  Dev@TrainingLog.local ',
        password: 'correct-horse',
      });

      expect(repo.findOne).toHaveBeenCalledWith({
        where: { email: 'dev@traininglog.local' },
        select: { id: true, email: true, password: true, isActive: true },
      });
    });

    it('rejects a wrong password with a generic 401', async () => {
      repo.findOne.mockResolvedValue(existingUser());

      await expect(
        service.login({ email: 'dev@traininglog.local', password: 'nope' }),
      ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));
    });

    it('rejects an unknown email with the same 401', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.login({ email: 'ghost@example.com', password: 'whatever' }),
      ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));
    });

    it('rejects a leftover plain-text password instead of crashing', async () => {
      repo.findOne.mockResolvedValue(existingUser({ password: 'dev' }));

      await expect(
        service.login({ email: 'dev@traininglog.local', password: 'dev' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects an inactive user with the same 401', async () => {
      repo.findOne.mockResolvedValue(existingUser({ isActive: false }));

      await expect(
        service.login({
          email: 'dev@traininglog.local',
          password: 'correct-horse',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));
    });
  });

  describe('refresh', () => {
    const rotated = (
      familyId = 'family-7',
      userId = 'user-1',
    ): RefreshRotationResult => ({
      status: 'rotated',
      session: sessionOf(familyId, userId),
      refreshToken: 'rotated-refresh',
    });

    it('returns a new pair with sid = the same family', async () => {
      refreshSessions.rotate.mockResolvedValue(rotated());
      repo.findOne.mockResolvedValue(existingUser());

      await expect(service.refresh('old-refresh')).resolves.toEqual({
        accessToken: 'signed.jwt',
        accessTokenExpiresIn: 15 * 60,
        refreshToken: 'rotated-refresh',
        user: { id: 'user-1', email: 'dev@traininglog.local' },
      });
      expect(refreshSessions.rotate).toHaveBeenCalledWith('old-refresh');
      expect(jwt.signAsync).toHaveBeenCalledWith({
        sub: 'user-1',
        sid: 'family-7',
      });
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        select: { id: true, email: true, isActive: true },
      });
    });

    it('returns a bare 401 for an invalid token', async () => {
      refreshSessions.rotate.mockResolvedValue({ status: 'invalid' });

      const error = await service.refresh('bad').catch((e: unknown) => e);

      expect(error).toEqual(new UnauthorizedException());
      expect(jwt.signAsync).not.toHaveBeenCalled();
    });

    it('returns the same bare 401 on reuse and logs ids only', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      refreshSessions.rotate.mockResolvedValue({
        status: 'reused',
        userId: 'user-1',
        familyId: 'family-7',
      });

      const error = await service
        .refresh('stolen-refresh')
        .catch((e: unknown) => e);

      expect(error).toEqual(new UnauthorizedException());
      expect(warn).toHaveBeenCalledTimes(1);
      const [message] = warn.mock.calls[0];
      expect(message).toContain('family-7');
      expect(message).not.toContain('stolen-refresh');
      warn.mockRestore();
    });

    it.each([
      ['deleted', null],
      ['inactive', { isActive: false }],
    ])(
      'revokes the family and returns 401 for a %s user',
      async (_case, overrides) => {
        refreshSessions.rotate.mockResolvedValue(rotated());
        repo.findOne.mockResolvedValue(
          overrides ? existingUser(overrides) : null,
        );

        await expect(service.refresh('old-refresh')).rejects.toEqual(
          new UnauthorizedException(),
        );
        expect(refreshSessions.revokeFamily).toHaveBeenCalledWith('family-7');
        expect(jwt.signAsync).not.toHaveBeenCalled();
      },
    );
  });

  describe('logout', () => {
    it('revokes the session of the given token', async () => {
      await expect(service.logout('raw-refresh')).resolves.toBeUndefined();

      expect(refreshSessions.revokeForLogout).toHaveBeenCalledWith(
        'raw-refresh',
      );
    });
  });

  describe('getProfile', () => {
    it('returns only id and email', async () => {
      repo.findOne.mockResolvedValue(existingUser());

      await expect(service.getProfile('user-1')).resolves.toEqual({
        id: 'user-1',
        email: 'dev@traininglog.local',
      });
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        select: { id: true, email: true, isActive: true },
      });
    });

    it('returns 401 for a user that no longer exists', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.getProfile('gone')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('returns 401 for an inactive user', async () => {
      repo.findOne.mockResolvedValue(existingUser({ isActive: false }));

      await expect(service.getProfile('user-1')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });

  describe('register', () => {
    it('stores an Argon2id hash, never the raw password', async () => {
      await service.register({
        email: ' New@Example.com',
        password: 'long-enough-pw',
      });

      const saved = repo.save.mock.calls[0][0] as User;
      expect(saved.email).toBe('new@example.com');
      expect(saved.password).not.toBe('long-enough-pw');
      expect(saved.password.startsWith('$argon2id$')).toBe(true);
      await expect(hasher.verify(saved.password, 'long-enough-pw')).resolves.toBe(
        true,
      );
    });

    it('maps a duplicate email (23505) to 409 without driver details', async () => {
      const driverError = Object.assign(new Error('duplicate key value'), {
        code: '23505',
        detail: 'Key (email)=(a@b.c) already exists.',
      });
      repo.save.mockRejectedValue(
        new QueryFailedError('INSERT ...', [], driverError),
      );

      const error = await service
        .register({ email: 'a@b.c', password: 'long-enough-pw' })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(JSON.stringify((error as ConflictException).getResponse())).not.toMatch(
        /duplicate key|Key \(email\)/,
      );
    });

    it('rethrows other database errors', async () => {
      repo.save.mockRejectedValue(new Error('connection lost'));

      await expect(
        service.register({ email: 'a@b.c', password: 'long-enough-pw' }),
      ).rejects.toThrow('connection lost');
    });
  });
});

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();

  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hasher.hash('secret-password');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(hasher.verify(hash, 'secret-password')).resolves.toBe(true);
    await expect(hasher.verify(hash, 'other-password')).resolves.toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hasher.hash('same')).not.toBe(await hasher.hash('same'));
  });

  it('returns false for a value that is not an Argon2 hash', async () => {
    await expect(hasher.verify('plain-text', 'plain-text')).resolves.toBe(
      false,
    );
  });
});
