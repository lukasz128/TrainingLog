import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsInt,
  Matches,
  Min,
  validateSync,
  ValidationError,
} from 'class-validator';
import {
  AuthEnvironmentVariables,
  DURATION_PATTERN,
  durationToSeconds,
} from 'api-auth';

/**
 * `scheme://host[:port]` with no path and no trailing slash.
 * Covers `https://...`, `http://localhost:3000` and Capacitor's `capacitor://localhost`.
 * `*` is intentionally not accepted.
 */
const ORIGIN_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

const DURATION_MESSAGE =
  '$property must be a positive integer followed by s, m, h or d (e.g. 1m)';

function parseOriginList(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw;
  }
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export class EnvironmentVariables extends AuthEnvironmentVariables {
  /** Default rate-limit window for all endpoints. */
  @Matches(DURATION_PATTERN, { message: DURATION_MESSAGE })
  THROTTLE_TTL = '1m';

  /** Default max requests per window for all endpoints. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  THROTTLE_LIMIT = 100;

  /** Window for login / register / refresh. */
  @Matches(DURATION_PATTERN, { message: DURATION_MESSAGE })
  THROTTLE_AUTH_TTL = '1m';

  /** Max requests per window for login / register / refresh. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  THROTTLE_AUTH_LIMIT = 10;

  /** Comma-separated allowlist, e.g. `capacitor://localhost,https://localhost`. */
  @Transform(({ obj }) => parseOriginList(obj.CORS_ORIGINS))
  @IsArray()
  @ArrayNotEmpty()
  @Matches(ORIGIN_PATTERN, {
    each: true,
    message:
      'each value in CORS_ORIGINS must be an origin like https://example.com or capacitor://localhost (no path, no trailing slash, no *)',
  })
  CORS_ORIGINS: string[] = ['capacitor://localhost', 'https://localhost'];
}

function formatErrors(errors: ValidationError[]): string[] {
  // Only constraint messages are reported, never the offending values,
  // so secrets can't end up in startup logs.
  return errors.flatMap((error) =>
    Object.values(error.constraints ?? {}).map(
      (message) => `${error.property}: ${message}`,
    ),
  );
}

/**
 * `ConfigModule.forRoot({ validate })` hook. Throws on invalid configuration,
 * which aborts application startup.
 */
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const env = plainToInstance(EnvironmentVariables, config);
  const problems = formatErrors(
    validateSync(env, {
      skipMissingProperties: false,
      validationError: { target: false, value: false },
    }),
  );

  if (
    problems.length === 0 &&
    durationToSeconds(env.REFRESH_ABSOLUTE_TTL) <
      durationToSeconds(env.REFRESH_TTL)
  ) {
    problems.push(
      'REFRESH_ABSOLUTE_TTL: must be greater than or equal to REFRESH_TTL',
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n${problems
        .map((problem) => `  - ${problem}`)
        .join('\n')}`,
    );
  }

  return env;
}
