import {
  Controller,
  Get,
  INestApplication,
  Module,
  UseGuards,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  AuthGuard,
  AuthModule,
  CurrentUserId,
  PasswordHasher,
  RefreshSession,
  RefreshSessionService,
  User,
} from 'api-auth';
import { createHmac } from 'node:crypto';
import { configureApp } from '../config/configure-app';
import { validateEnv } from '../config/env.validation';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';
const ISSUER = 'traininglog-api';
const AUDIENCE = 'traininglog-app';

/**
 * A protected route outside AuthModule, like the strength controllers:
 * proves the guard works with only global providers.
 */
@UseGuards(AuthGuard)
@Controller('protected')
class ProtectedController {
  @Get()
  whoAmI(@CurrentUserId() userId: string) {
    return { userId };
  }
}

@Module({ controllers: [ProtectedController] })
class ProtectedModule {}

const devUser = {
  id: 'user-1',
  email: 'dev@traininglog.local',
  isActive: true,
} as User;

describe('access token + AuthGuard + GET /auth/me (HTTP)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let jwt: JwtService;
  const usersRepo = { findOne: jest.fn(), create: jest.fn(), save: jest.fn() };
  const refreshSessions = {
    create: jest.fn(),
    rotate: jest.fn(),
    revokeFamily: jest.fn(),
    revokeForLogout: jest.fn(),
    cleanUpIfDue: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: (env) =>
            validateEnv({
              ...env,
              JWT_SECRET: SECRET,
              JWT_ISSUER: ISSUER,
              JWT_AUDIENCE: AUDIENCE,
              JWT_ACCESS_TTL: '15m',
            }),
        }),
        AuthModule,
        ProtectedModule,
      ],
    })
      .overrideProvider(getRepositoryToken(User))
      .useValue(usersRepo)
      .overrideProvider(getRepositoryToken(RefreshSession))
      .useValue({})
      .overrideProvider(RefreshSessionService)
      .useValue(refreshSessions)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/api`.replace('[::1]', '127.0.0.1');
    jwt = app.get(JwtService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    usersRepo.findOne.mockReset();
    refreshSessions.rotate.mockReset();
    refreshSessions.revokeForLogout.mockReset().mockResolvedValue(undefined);
    refreshSessions.create.mockReset().mockResolvedValue({
      session: { familyId: 'family-1' } as RefreshSession,
      refreshToken: 'raw-refresh-token',
    });
  });

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const get = (path: string, token?: string, scheme = 'Bearer') =>
    fetch(`${baseUrl}${path}`, {
      headers: token ? { authorization: `${scheme} ${token}` } : {},
    });

  /** Signs with the app's JwtService, so iss/aud/exp/alg come from config. */
  const validToken = (claims: object = { sub: 'user-1', sid: 'session-1' }) =>
    jwt.signAsync(claims);

  /** Builds an HS256 token by hand, for claims the app would never sign. */
  function rawToken(
    payload: object,
    { secret = SECRET, alg = 'HS256' } = {},
  ): string {
    const encode = (part: object) =>
      Buffer.from(JSON.stringify(part)).toString('base64url');
    const unsigned = `${encode({ alg, typ: 'JWT' })}.${encode(payload)}`;
    if (alg === 'none') {
      return `${unsigned}.`;
    }
    const signature = createHmac('sha256', secret)
      .update(unsigned)
      .digest('base64url');
    return `${unsigned}.${signature}`;
  }

  const now = () => Math.floor(Date.now() / 1000);
  const goodClaims = () => ({
    sub: 'user-1',
    sid: 'session-1',
    iss: ISSUER,
    aud: AUDIENCE,
    iat: now(),
    exp: now() + 900,
  });

  function withoutClaim(name: keyof ReturnType<typeof goodClaims>) {
    const claims: Record<string, unknown> = goodClaims();
    delete claims[name];
    return claims;
  }

  describe('issued token', () => {
    it('carries sub, sid, iss, aud and a 15 min exp, signed with HS256', async () => {
      const token = await validToken();
      const decoded = jwt.decode(token, { complete: true }) as {
        header: { alg: string };
        payload: Record<string, unknown>;
      };

      expect(decoded.header.alg).toBe('HS256');
      expect(decoded.payload).toMatchObject({
        sub: 'user-1',
        sid: 'session-1',
        iss: ISSUER,
        aud: AUDIENCE,
      });
      expect(
        (decoded.payload['exp'] as number) - (decoded.payload['iat'] as number),
      ).toBe(15 * 60);
      expect(decoded.payload).not.toHaveProperty('username');
    });

    it('login returns such a token', async () => {
      usersRepo.findOne.mockResolvedValue({
        ...devUser,
        password: await new PasswordHasher().hash('dev-password'),
      });

      const response = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'dev@traininglog.local',
          password: 'dev-password',
        }),
      });
      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = await response.json();
      expect(body).toEqual({
        accessToken: expect.any(String),
        accessTokenExpiresIn: 900,
        refreshToken: 'raw-refresh-token',
        user: { id: 'user-1', email: 'dev@traininglog.local' },
      });
      const { accessToken } = body as { accessToken: string };
      expect(jwt.decode(accessToken)).toMatchObject({
        sub: 'user-1',
        sid: 'family-1',
      });

      const protectedResponse = await get('/protected', accessToken);
      expect(protectedResponse.status).toBe(200);
      await expect(protectedResponse.json()).resolves.toEqual({
        userId: 'user-1',
      });
    });
  });

  describe('AuthGuard', () => {
    it('accepts a valid token and exposes only the verified sub', async () => {
      const response = await get('/protected', await validToken());

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ userId: 'user-1' });
    });

    it('accepts a hand-built token with all expected claims', async () => {
      const response = await get('/protected', rawToken(goodClaims()));
      expect(response.status).toBe(200);
    });

    const rejected: Array<[string, () => Promise<Response>]> = [
      ['missing header', () => get('/protected')],
      ['wrong scheme', async () => get('/protected', await validToken(), 'Basic')],
      ['lower-case scheme', async () => get('/protected', await validToken(), 'bearer')],
      ['garbage token', () => get('/protected', 'not.a.jwt')],
      [
        'wrong signature',
        () =>
          get(
            '/protected',
            rawToken(goodClaims(), {
              secret: 'another-secret-that-is-at-least-32-chars',
            }),
          ),
      ],
      [
        'tampered payload',
        async () => {
          const [header, , signature] = (await validToken()).split('.');
          const forged = Buffer.from(
            JSON.stringify({ ...goodClaims(), sub: 'someone-else' }),
          ).toString('base64url');
          return get('/protected', `${header}.${forged}.${signature}`);
        },
      ],
      [
        'alg none',
        () => get('/protected', rawToken(goodClaims(), { alg: 'none' })),
      ],
      [
        'expired token',
        () =>
          get(
            '/protected',
            rawToken({ ...goodClaims(), iat: now() - 1000, exp: now() - 100 }),
          ),
      ],
      [
        'wrong issuer',
        () => get('/protected', rawToken({ ...goodClaims(), iss: 'someone-else' })),
      ],
      [
        'wrong audience',
        () => get('/protected', rawToken({ ...goodClaims(), aud: 'other-app' })),
      ],
      [
        'missing issuer',
        () => get('/protected', rawToken(withoutClaim('iss'))),
      ],
      [
        'missing audience',
        () => get('/protected', rawToken(withoutClaim('aud'))),
      ],
      [
        'missing sub',
        () => get('/protected', rawToken(withoutClaim('sub'))),
      ],
      [
        'missing sid',
        () => get('/protected', rawToken(withoutClaim('sid'))),
      ],
      [
        'empty sub',
        () => get('/protected', rawToken({ ...goodClaims(), sub: '' })),
      ],
      [
        'non-string sid',
        () => get('/protected', rawToken({ ...goodClaims(), sid: 42 })),
      ],
      [
        'old token shape { sub, username }',
        () => validToken({ sub: 'user-1', username: 'dev@traininglog.local' }).then(
          (token) => get('/protected', token),
        ),
      ],
    ];

    it.each(rejected)('returns 401 for %s', async (_case, request) => {
      const response = await request();

      expect(response.status).toBe(401);
      const body = await response.json();
      expect(body).toEqual({ statusCode: 401, message: 'Unauthorized' });
    });
  });

  describe('GET /auth/me', () => {
    it('returns { id, email } of the token owner', async () => {
      usersRepo.findOne.mockResolvedValue(devUser);

      const response = await get('/auth/me', await validToken());

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        id: 'user-1',
        email: 'dev@traininglog.local',
      });
      expect(usersRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'user-1' } }),
      );
    });

    it('returns 401 without a token and never hits the database', async () => {
      const response = await get('/auth/me');

      expect(response.status).toBe(401);
      expect(usersRepo.findOne).not.toHaveBeenCalled();
    });

    it('returns 401 for an expired token', async () => {
      const response = await get(
        '/auth/me',
        rawToken({ ...goodClaims(), iat: now() - 1000, exp: now() - 1 }),
      );

      expect(response.status).toBe(401);
      expect(usersRepo.findOne).not.toHaveBeenCalled();
    });

    it('returns 401 when the user no longer exists', async () => {
      usersRepo.findOne.mockResolvedValue(null);

      const response = await get('/auth/me', await validToken());

      expect(response.status).toBe(401);
    });
  });

  describe('POST /auth/refresh (validation and HTTP shape)', () => {
    it('returns 200 with a new pair and Cache-Control: no-store', async () => {
      refreshSessions.rotate.mockResolvedValue({
        status: 'rotated',
        session: { userId: 'user-1', familyId: 'family-5' } as RefreshSession,
        refreshToken: 'next-refresh-token',
      });
      usersRepo.findOne.mockResolvedValue(devUser);

      const response = await post('/auth/refresh', {
        refreshToken: 'current-refresh-token',
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = (await response.json()) as { accessToken: string };
      expect(body).toEqual({
        accessToken: expect.any(String),
        accessTokenExpiresIn: 900,
        refreshToken: 'next-refresh-token',
        user: { id: 'user-1', email: 'dev@traininglog.local' },
      });
      expect(jwt.decode(body.accessToken)).toMatchObject({
        sub: 'user-1',
        sid: 'family-5',
      });
      expect(refreshSessions.rotate).toHaveBeenCalledWith(
        'current-refresh-token',
      );
      expect((await get('/protected', body.accessToken)).status).toBe(200);
    });

    it.each([
      ['invalid', { status: 'invalid' }],
      ['reused', { status: 'reused', userId: 'user-1', familyId: 'f' }],
    ])('returns a bare 401 for an %s token', async (_case, result) => {
      refreshSessions.rotate.mockResolvedValue(result);

      const response = await post('/auth/refresh', { refreshToken: 'x' });

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({
        statusCode: 401,
        message: 'Unauthorized',
      });
    });

    it.each([
      ['missing token', {}],
      ['empty token', { refreshToken: '' }],
      ['non-string token', { refreshToken: 42 }],
      ['oversized token', { refreshToken: 'a'.repeat(129) }],
      ['extra field', { refreshToken: 'x', userId: 'user-2' }],
    ])('returns 400 for %s without touching sessions', async (_case, body) => {
      const response = await post('/auth/refresh', body);

      expect(response.status).toBe(400);
      expect(refreshSessions.rotate).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/logout (validation and HTTP shape)', () => {
    it('returns an empty 204 without needing an access token', async () => {
      const response = await post('/auth/logout', { refreshToken: 'raw' });

      expect(response.status).toBe(204);
      await expect(response.text()).resolves.toBe('');
      expect(refreshSessions.revokeForLogout).toHaveBeenCalledWith('raw');
    });

    it.each([
      ['missing token', {}],
      ['non-string token', { refreshToken: 42 }],
      ['extra field', { refreshToken: 'x', userId: 'user-2' }],
    ])('returns 400 for %s without touching sessions', async (_case, body) => {
      const response = await post('/auth/logout', body);

      expect(response.status).toBe(400);
      expect(refreshSessions.revokeForLogout).not.toHaveBeenCalled();
    });
  });
});
