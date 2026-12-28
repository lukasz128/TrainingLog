import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule, AuthTokens } from 'api-auth';
import { randomUUID } from 'node:crypto';
import {
  StrengthActivityDto,
  StrengthExerciseDictionary,
  StrengthModule,
  WorkoutTemplateDto,
} from 'strength-service';
import { DataSource } from 'typeorm';
import { configureApp } from '../config/configure-app';
import { validateEnv } from '../config/env.validation';

/**
 * Strength endpoints never expose or change another user's data. Opt-in like
 * the auth DB tests:
 *   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/traininglog npx nx test api
 * Uses its own temporary schema and drops it afterwards.
 */
const DATABASE_URL = process.env['TEST_DATABASE_URL'];
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb('strength resource ownership (HTTP, Postgres)', () => {
  const schema = `test_owner_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let admin: DataSource;
  let app: INestApplication;
  let baseUrl: string;
  let owner: string;
  let intruder: string;
  let template: WorkoutTemplateDto;
  let activity: StrengthActivityDto;
  let templatePayload: object;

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
          autoLoadEntities: true,
          synchronize: true,
        }),
        AuthModule,
        StrengthModule,
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/api`.replace('[::1]', '127.0.0.1');

    owner = await signUp('owner@traininglog.test');
    intruder = await signUp('intruder@traininglog.test');

    const exercises = app
      .get(DataSource)
      .getRepository(StrengthExerciseDictionary);
    const exercise = await exercises.save(
      exercises.create({ name: 'Squat', description: 'Barbell back squat' }),
    );
    templatePayload = {
      name: 'Leg day',
      alternativeGroups: [],
      items: [{ exerciseId: exercise.id, sets: 3, reps: '5' }],
    };
    template = await json(
      request(owner, 'POST', '/templates', templatePayload),
      201,
    );
    activity = await json(
      request(owner, 'POST', `/templates/${template.id}/start`),
      201,
    );
  });

  afterAll(async () => {
    await app?.close();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.destroy();
  });

  function send(method: string, path: string, body?: unknown, token?: string) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const request = (
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
  ) => send(method, `/activities/strength${path}`, body, token);

  async function json<T>(
    response: Promise<Response>,
    status = 200,
  ): Promise<T> {
    const result = await response;
    expect(result.status).toBe(status);
    return (await result.json()) as T;
  }

  /** Registers and logs in; returns the access token. */
  async function signUp(email: string): Promise<string> {
    const credentials = { email, password: 'correct-horse-battery' };
    expect((await send('POST', '/auth/register', credentials)).status).toBe(
      201,
    );
    const tokens = await json<AuthTokens>(
      send('POST', '/auth/login', credentials),
      201,
    );
    return tokens.accessToken;
  }

  const sets = [{ done: true, weight: 1, reps: 1 }];
  const none = () => undefined;
  const routes: Array<[string, string, () => string, () => unknown]> = [
    ['read a template', 'GET', () => `/templates/${template.id}`, none],
    [
      'update a template',
      'PUT',
      () => `/templates/${template.id}`,
      () => templatePayload,
    ],
    ['delete a template', 'DELETE', () => `/templates/${template.id}`, none],
    ['start a template', 'POST', () => `/templates/${template.id}/start`, none],
    [
      'save sets (PUT)',
      'PUT',
      () => `/exercises/${activity.items[0].id}/sets`,
      () => sets,
    ],
    [
      'save sets (POST)',
      'POST',
      () => `/exercises/${activity.items[0].id}/sets`,
      () => sets,
    ],
    ['finish an activity', 'POST', () => `/${activity.id}/finish`, none],
  ];

  it.each(routes)(
    'answers 404 when trying to %s of another user, and 401 without a token',
    async (_case, method, path, body) => {
      expect((await request(intruder, method, path(), body())).status).toBe(
        404,
      );
      expect((await request(undefined, method, path(), body())).status).toBe(
        401,
      );
    },
  );

  it("does not list another user's templates or activities", async () => {
    await expect(json(request(intruder, 'GET', '/templates'))).resolves.toEqual(
      [],
    );
    await expect(json(request(intruder, 'GET', ''))).resolves.toEqual([]);
    expect((await request(intruder, 'GET', '/active')).status).toBe(404);
  });

  it("leaves the owner's data unchanged and usable", async () => {
    await expect(
      json(request(owner, 'GET', `/templates/${template.id}`)),
    ).resolves.toEqual(template);
    await expect(json(request(owner, 'GET', '/active'))).resolves.toEqual(
      activity,
    );
  });
});
