import { ConfigModule } from '@nestjs/config';
import { durationToSeconds } from 'api-auth';
import { validateEnv } from './env.validation';

const VALID_SECRET = 'a'.repeat(32);

function env(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { JWT_SECRET: VALID_SECRET, ...overrides };
}

describe('validateEnv', () => {
  describe('JWT_SECRET', () => {
    it('rejects a missing secret', () => {
      expect(() => validateEnv({})).toThrow(/JWT_SECRET/);
    });

    it('rejects an empty secret', () => {
      expect(() => validateEnv(env({ JWT_SECRET: '' }))).toThrow(/JWT_SECRET/);
    });

    it('rejects a secret shorter than 32 characters', () => {
      expect(() => validateEnv(env({ JWT_SECRET: 'a'.repeat(31) }))).toThrow(
        /JWT_SECRET must be at least 32 characters/,
      );
    });

    it('never includes the secret value in the error', () => {
      const weakSecret = 'super-secret-but-short';
      let message = '';
      try {
        validateEnv(env({ JWT_SECRET: weakSecret }));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/JWT_SECRET/);
      expect(message).not.toContain(weakSecret);
    });

    it('accepts a 32+ character secret', () => {
      expect(validateEnv(env()).JWT_SECRET).toBe(VALID_SECRET);
    });
  });

  it('applies defaults for optional variables', () => {
    const config = validateEnv(env());

    expect(config).toMatchObject({
      JWT_ISSUER: 'traininglog-api',
      JWT_AUDIENCE: 'traininglog-app',
      JWT_ACCESS_TTL: '15m',
      REFRESH_TTL: '30d',
      REFRESH_ABSOLUTE_TTL: '90d',
      THROTTLE_TTL: '1m',
      THROTTLE_LIMIT: 100,
      THROTTLE_AUTH_TTL: '1m',
      THROTTLE_AUTH_LIMIT: 10,
      CORS_ORIGINS: ['capacitor://localhost', 'https://localhost'],
    });
  });

  it('keeps unrelated variables (e.g. DB_*) available', () => {
    expect(validateEnv(env({ DB_HOST: 'localhost' }))).toMatchObject({
      DB_HOST: 'localhost',
    });
  });

  it('rejects an empty JWT_ISSUER or JWT_AUDIENCE', () => {
    expect(() => validateEnv(env({ JWT_ISSUER: '' }))).toThrow(/JWT_ISSUER/);
    expect(() => validateEnv(env({ JWT_AUDIENCE: '' }))).toThrow(
      /JWT_AUDIENCE/,
    );
  });

  describe('durations', () => {
    it.each(['15 minutes', '15', '0m', '-5m', '1.5h', '15M', ''])(
      'rejects JWT_ACCESS_TTL=%p',
      (value) => {
        expect(() => validateEnv(env({ JWT_ACCESS_TTL: value }))).toThrow(
          /JWT_ACCESS_TTL/,
        );
      },
    );

    it('accepts custom durations', () => {
      expect(
        validateEnv(
          env({ JWT_ACCESS_TTL: '30s', REFRESH_TTL: '7d', THROTTLE_TTL: '2h' }),
        ),
      ).toMatchObject({
        JWT_ACCESS_TTL: '30s',
        REFRESH_TTL: '7d',
        THROTTLE_TTL: '2h',
      });
    });

    it('rejects REFRESH_ABSOLUTE_TTL shorter than REFRESH_TTL', () => {
      expect(() =>
        validateEnv(env({ REFRESH_TTL: '30d', REFRESH_ABSOLUTE_TTL: '7d' })),
      ).toThrow(/REFRESH_ABSOLUTE_TTL/);
    });
  });

  describe('throttling', () => {
    it('converts numeric strings to numbers', () => {
      const config = validateEnv(
        env({ THROTTLE_LIMIT: '20', THROTTLE_AUTH_LIMIT: '3' }),
      );
      expect(config.THROTTLE_LIMIT).toBe(20);
      expect(config.THROTTLE_AUTH_LIMIT).toBe(3);
    });

    it.each(['abc', '0', '-1', '1.5', ''])(
      'rejects THROTTLE_LIMIT=%p',
      (value) => {
        expect(() => validateEnv(env({ THROTTLE_LIMIT: value }))).toThrow(
          /THROTTLE_LIMIT/,
        );
      },
    );
  });

  describe('CORS_ORIGINS', () => {
    it('parses a comma-separated list and trims whitespace', () => {
      expect(
        validateEnv(
          env({
            CORS_ORIGINS:
              ' capacitor://localhost , https://localhost,http://192.168.1.10:3000 ',
          }),
        ).CORS_ORIGINS,
      ).toEqual([
        'capacitor://localhost',
        'https://localhost',
        'http://192.168.1.10:3000',
      ]);
    });

    it.each([
      '*',
      'https://example.com/',
      'https://example.com/path',
      'example.com',
      'https://localhost,*',
    ])('rejects %p', (value) => {
      expect(() => validateEnv(env({ CORS_ORIGINS: value }))).toThrow(
        /CORS_ORIGINS/,
      );
    });

    it('rejects an empty list', () => {
      expect(() => validateEnv(env({ CORS_ORIGINS: ' , ' }))).toThrow(
        /CORS_ORIGINS/,
      );
    });
  });

  it('reports every problem at once', () => {
    let message = '';
    try {
      validateEnv({ JWT_ACCESS_TTL: 'soon', THROTTLE_LIMIT: 'many' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('JWT_SECRET');
    expect(message).toContain('JWT_ACCESS_TTL');
    expect(message).toContain('THROTTLE_LIMIT');
  });
});

describe('durationToSeconds', () => {
  it.each([
    ['30s', 30],
    ['15m', 900],
    ['2h', 7200],
    ['30d', 2_592_000],
  ])('%s → %d', (value, seconds) => {
    expect(durationToSeconds(value)).toBe(seconds);
  });

  it('throws on an invalid duration', () => {
    expect(() => durationToSeconds('15 minutes')).toThrow(/Invalid duration/);
  });
});

describe('ConfigModule with validateEnv (app startup)', () => {
  const originalSecret = process.env.JWT_SECRET;

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalSecret;
    }
  });

  it('fails when JWT_SECRET is missing from the environment', async () => {
    delete process.env.JWT_SECRET;

    // forRoot may throw synchronously or reject depending on the version;
    // wrapping in a promise covers both.
    await expect(
      Promise.resolve().then(() =>
        ConfigModule.forRoot({ ignoreEnvFile: true, validate: validateEnv }),
      ),
    ).rejects.toThrow(/JWT_SECRET/);
  });
});
