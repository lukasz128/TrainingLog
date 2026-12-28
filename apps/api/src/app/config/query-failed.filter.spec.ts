import { Controller, Get, INestApplication, Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { QueryFailedError } from 'typeorm';
import { inspect } from 'node:util';
import { configureApp } from './configure-app';
import { validateEnv } from './env.validation';

const SECRET_HASH = '$argon2id$v=19$secret-hash';

@Controller('broken')
class BrokenController {
  @Get()
  fail() {
    throw new QueryFailedError(
      'INSERT INTO "user"("password") VALUES ($1)',
      [SECRET_HASH],
      Object.assign(new Error('null value in column "email"'), {
        code: '23502',
        detail: `Failing row contains (null, ${SECRET_HASH}).`,
      }),
    );
  }
}

describe('QueryFailedFilter (HTTP)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: (env) =>
            validateEnv({ ...env, JWT_SECRET: 'a'.repeat(32) }),
        }),
      ],
      controllers: [BrokenController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('answers a bare 500 and logs the query without its values', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const response = await fetch(`${await app.getUrl()}/api/broken`);
    const body = await response.text();
    const logged = inspect(error.mock.calls, { depth: 10 });
    error.mockRestore();

    expect(response.status).toBe(500);
    expect(JSON.parse(body)).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(logged).toContain('23502');
    expect(logged).toContain('INSERT INTO');
    expect(logged).not.toContain(SECRET_HASH);
  });
});
