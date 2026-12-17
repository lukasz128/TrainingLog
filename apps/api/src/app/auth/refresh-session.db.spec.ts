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
  });

  it('deletes sessions when their user is deleted (ON DELETE CASCADE)', async () => {
    await service.create({ userId: user.id }, NOW);
    await db.getRepository(User).delete({ id: user.id });

    await expect(sessions.count()).resolves.toBe(0);
  });
});
