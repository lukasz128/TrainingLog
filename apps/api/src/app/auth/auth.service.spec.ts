import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService, PasswordHasher, User } from 'api-auth';
import { QueryFailedError, Repository } from 'typeorm';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type UsersRepo = jest.Mocked<
  Pick<Repository<User>, 'findOne' | 'create' | 'save'>
>;

describe('AuthService', () => {
  const hasher = new PasswordHasher();
  let repo: UsersRepo;
  let jwt: jest.Mocked<Pick<JwtService, 'signAsync'>>;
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
    service = new AuthService(
      repo as unknown as Repository<User>,
      jwt as unknown as JwtService,
      hasher,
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
    it('returns a token for correct credentials', async () => {
      repo.findOne.mockResolvedValue(existingUser());

      await expect(
        service.login({
          email: 'dev@traininglog.local',
          password: 'correct-horse',
        }),
      ).resolves.toEqual({ access_token: 'signed.jwt' });
    });

    it('signs only { sub, sid }, with a fresh sid per login', async () => {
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
      expect(first.sub).toBe('user-1');
      expect(first.sid).toMatch(UUID);
      expect(second.sid).toMatch(UUID);
      expect(second.sid).not.toBe(first.sid);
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
