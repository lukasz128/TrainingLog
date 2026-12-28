import { Controller, Get, INestApplication, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  AuthModule,
  RefreshSession,
  RefreshSessionService,
  User,
} from 'api-auth';
import { configureApp } from './configure-app';
import { validateEnv } from './env.validation';
import { ThrottlingModule } from './throttling.module';

const AUTH_LIMIT = 2;
const DEFAULT_LIMIT = 4;

@Controller('plain')
class PlainController {
  @Get()
  ok() {
    return { ok: true };
  }
}

@Module({ controllers: [PlainController] })
class PlainModule {}

describe('ThrottlingModule (HTTP)', () => {
  let app: INestApplication;
  let baseUrl: string;
  const usersRepo = {
    findOne: jest.fn(),
    create: jest.fn((user) => user),
    save: jest.fn(),
  };

  // A new app per test, because the counters live in its memory.
  beforeEach(async () => {
    usersRepo.findOne.mockReset().mockResolvedValue(null);
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: (env) =>
            validateEnv({
              ...env,
              JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
              THROTTLE_TTL: '1m',
              THROTTLE_LIMIT: DEFAULT_LIMIT,
              THROTTLE_AUTH_TTL: '2m',
              THROTTLE_AUTH_LIMIT: AUTH_LIMIT,
            }),
        }),
        ThrottlingModule,
        AuthModule,
        PlainModule,
      ],
    })
      .overrideProvider(getRepositoryToken(User))
      .useValue(usersRepo)
      .overrideProvider(getRepositoryToken(RefreshSession))
      .useValue({})
      .overrideProvider(RefreshSessionService)
      .useValue({
        rotate: jest.fn().mockResolvedValue({ status: 'invalid' }),
        revokeForLogout: jest.fn().mockResolvedValue(undefined),
      })
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/api`.replace('[::1]', '127.0.0.1');
  });

  afterEach(async () => {
    await app?.close();
  });

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  async function statuses(count: number, request: () => Promise<Response>) {
    const result: number[] = [];
    for (let i = 0; i < count; i++) {
      result.push((await request()).status);
    }
    return result;
  }

  const credentials = {
    email: 'lifter@traininglog.test',
    password: 'long-enough-pw',
  };

  it.each([
    ['/auth/login', credentials, 401],
    ['/auth/register', credentials, 201],
    ['/auth/refresh', { refreshToken: 'x' }, 401],
  ])('applies the strict limit to POST %s', async (path, body, status) => {
    await expect(
      statuses(AUTH_LIMIT + 1, () => post(path, body)),
    ).resolves.toEqual([...Array(AUTH_LIMIT).fill(status), 429]);
  });

  it.each([
    ['GET /plain', () => fetch(`${baseUrl}/plain`), 200],
    [
      'POST /auth/logout',
      () => post('/auth/logout', { refreshToken: 'x' }),
      204,
    ],
  ])('applies the default limit to %s', async (_route, request, status) => {
    await expect(statuses(DEFAULT_LIMIT + 1, request)).resolves.toEqual([
      ...Array(DEFAULT_LIMIT).fill(status),
      429,
    ]);
  });

  it('answers 429 with the common error shape and Retry-After in seconds', async () => {
    await statuses(AUTH_LIMIT, () => post('/auth/login', credentials));

    const response = await post('/auth/login', credentials);

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('120');
    await expect(response.json()).resolves.toEqual({
      statusCode: 429,
      message: 'Too Many Requests',
    });
    // Blocked before the credentials are looked at.
    expect(usersRepo.findOne).toHaveBeenCalledTimes(AUTH_LIMIT);
  });

  it('counts each route separately', async () => {
    await statuses(AUTH_LIMIT + 1, () => post('/auth/login', credentials));

    expect((await post('/auth/refresh', { refreshToken: 'x' })).status).toBe(
      401,
    );
    expect((await fetch(`${baseUrl}/plain`)).status).toBe(200);
  });
});
