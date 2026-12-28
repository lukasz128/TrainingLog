import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  AuthModule,
  AuthTokens,
  hashRefreshToken,
  RefreshSession,
  User,
} from 'api-auth';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { configureApp } from '../config/configure-app';
import { validateEnv } from '../config/env.validation';

/**
 * Login + refresh rotation over HTTP against a real Postgres. Opt-in like
 * refresh-session.db.spec.ts:
 *   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/traininglog npx nx test api
 * Uses its own temporary schema and drops it afterwards.
 */
const DATABASE_URL = process.env['TEST_DATABASE_URL'];
const describeDb = DATABASE_URL ? describe : describe.skip;

const EMAIL = 'lifter@traininglog.test';
const PASSWORD = 'correct-horse-battery';

describeDb('login token pair + refresh + logout (HTTP, Postgres)', () => {
  const schema = `test_tokens_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let admin: DataSource;
  let app: INestApplication;
  let db: DataSource;
  let jwt: JwtService;
  let baseUrl: string;

  beforeAll(async () => {
    admin = await new DataSource({
      type: 'postgres',
      url: DATABASE_URL,
    }).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: (env) =>
            validateEnv({
              ...env,
              JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
            }),
        }),
        TypeOrmModule.forRoot({
          type: 'postgres',
          url: DATABASE_URL,
          schema,
          entities: [User, RefreshSession],
          synchronize: true,
        }),
        AuthModule,
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/api`.replace('[::1]', '127.0.0.1');
    db = app.get(DataSource);
    jwt = app.get(JwtService);

    const registered = await post('/auth/register', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(registered.status).toBe(201);
  });

  afterAll(async () => {
    await app?.close();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.destroy();
  });

  function post(path: string, body: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async function login(): Promise<AuthTokens> {
    const response = await post('/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as AuthTokens;
  }

  const refresh = (refreshToken: string) =>
    post('/auth/refresh', { refreshToken });

  const me = (accessToken: string) =>
    fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });

  const sid = (accessToken: string) =>
    (jwt.decode(accessToken) as { sid: string }).sid;

  const familyRows = (familyId: string) =>
    db.getRepository(RefreshSession).find({ where: { familyId } });

  it('login returns a pair whose sid is a stored session family', async () => {
    const tokens = await login();

    expect(tokens).toEqual({
      accessToken: expect.any(String),
      accessTokenExpiresIn: 900,
      refreshToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      user: { id: expect.any(String), email: EMAIL },
    });
    const rows = await familyRows(sid(tokens.accessToken));
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(tokens.user.id);
    expect(rows[0].tokenHash).toBe(hashRefreshToken(tokens.refreshToken));
    expect((await me(tokens.accessToken)).status).toBe(200);
  });

  it('every login starts a new family', async () => {
    const a = await login();
    const b = await login();

    expect(sid(a.accessToken)).not.toBe(sid(b.accessToken));
  });

  it('rotates: new pair, same family, old token consumed', async () => {
    const first = await login();

    const response = await refresh(first.refreshToken);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const second = (await response.json()) as AuthTokens;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.user).toEqual(first.user);
    expect(sid(second.accessToken)).toBe(sid(first.accessToken));
    expect((await me(second.accessToken)).status).toBe(200);

    const third = await refresh(second.refreshToken);
    expect(third.status).toBe(200);
  });

  it('reuse of a consumed token returns 401 and revokes the family', async () => {
    const first = await login();
    const rotated = (await (
      await refresh(first.refreshToken)
    ).json()) as AuthTokens;
    const otherDevice = await login();

    const reuse = await refresh(first.refreshToken);

    expect(reuse.status).toBe(401);
    await expect(reuse.json()).resolves.toEqual({
      statusCode: 401,
      message: 'Unauthorized',
    });
    expect((await refresh(rotated.refreshToken)).status).toBe(401);
    const rows = await familyRows(sid(first.accessToken));
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
    // Another login (device) is unaffected.
    expect((await refresh(otherDevice.refreshToken)).status).toBe(200);
  });

  it('two concurrent refreshes of one token: exactly one succeeds', async () => {
    const tokens = await login();

    const responses = await Promise.all([
      refresh(tokens.refreshToken),
      refresh(tokens.refreshToken),
    ]);

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 401]);
    // Parallel use of one token counts as reuse, so the winner's new token
    // is revoked with the family too (the client serializes refreshes).
    const [winnerResponse] = responses.filter((r) => r.status === 200);
    const winner = (await winnerResponse.json()) as AuthTokens;
    expect((await refresh(winner.refreshToken)).status).toBe(401);
  });

  it('rejects a revoked token', async () => {
    const tokens = await login();
    await db
      .getRepository(RefreshSession)
      .update({ familyId: sid(tokens.accessToken) }, { revokedAt: new Date() });

    expect((await refresh(tokens.refreshToken)).status).toBe(401);
  });

  it('rejects an unknown token', async () => {
    expect((await refresh('not-a-real-refresh-token')).status).toBe(401);
  });

  it('rejects refresh for a deactivated user and revokes the family', async () => {
    const email = `${randomUUID()}@traininglog.test`;
    await post('/auth/register', { email, password: PASSWORD });
    const response = await post('/auth/login', { email, password: PASSWORD });
    const tokens = (await response.json()) as AuthTokens;
    await db
      .getRepository(User)
      .update({ id: tokens.user.id }, { isActive: false });

    expect((await refresh(tokens.refreshToken)).status).toBe(401);
    const rows = await familyRows(sid(tokens.accessToken));
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
  });

  describe('POST /auth/logout', () => {
    const logout = (refreshToken: string) =>
      post('/auth/logout', { refreshToken });

    it('revokes the session: refresh afterwards returns 401', async () => {
      const first = await login();
      const second = (await (
        await refresh(first.refreshToken)
      ).json()) as AuthTokens;
      const otherDevice = await login();

      expect((await logout(second.refreshToken)).status).toBe(204);

      expect((await refresh(second.refreshToken)).status).toBe(401);
      const rows = await familyRows(sid(first.accessToken));
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
      // Another login (device) is unaffected.
      expect((await refresh(otherDevice.refreshToken)).status).toBe(200);
    });

    it('is idempotent and answers the same for an unknown token', async () => {
      const tokens = await login();

      for (const token of [
        tokens.refreshToken,
        tokens.refreshToken,
        'not-a-real-refresh-token',
      ]) {
        const response = await logout(token);
        expect(response.status).toBe(204);
        await expect(response.text()).resolves.toBe('');
      }
    });

    it('leaves no live session when it races a refresh', async () => {
      for (let i = 0; i < 10; i++) {
        const tokens = await login();

        const [, loggedOut] = await Promise.all([
          refresh(tokens.refreshToken),
          logout(tokens.refreshToken),
        ]);

        expect(loggedOut.status).toBe(204);
        const rows = await familyRows(sid(tokens.accessToken));
        expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
      }
    });
  });
});
