import { IsNotEmpty, IsString, Matches, MinLength } from 'class-validator';

/**
 * Positive integer followed by a unit: `s`, `m`, `h` or `d` (e.g. `15m`, `30d`).
 */
export const DURATION_PATTERN = /^[1-9]\d*(s|m|h|d)$/;

const UNIT_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 24 * 60 * 60,
};

/** Converts a validated duration string (`15m`, `30d`, ...) to seconds. */
export function durationToSeconds(value: string): number {
  const match = DURATION_PATTERN.exec(value);
  if (!match) {
    throw new Error(
      `Invalid duration "${value}". Expected a positive integer followed by s, m, h or d (e.g. 15m).`,
    );
  }
  return Number(value.slice(0, -1)) * UNIT_SECONDS[match[1]];
}

const DURATION_MESSAGE =
  '$property must be a positive integer followed by s, m, h or d (e.g. 15m, 30d)';

/**
 * Environment variables owned by the auth library.
 * Validated at startup by the app (see `apps/api` `validateEnv`).
 */
export class AuthEnvironmentVariables {
  @IsString()
  @MinLength(32, {
    message:
      'JWT_SECRET must be at least 32 characters (generate one with `openssl rand -base64 48`)',
  })
  JWT_SECRET!: string;

  @IsString()
  @IsNotEmpty()
  JWT_ISSUER = 'traininglog-api';

  @IsString()
  @IsNotEmpty()
  JWT_AUDIENCE = 'traininglog-app';

  @Matches(DURATION_PATTERN, { message: DURATION_MESSAGE })
  JWT_ACCESS_TTL = '15m';

  @Matches(DURATION_PATTERN, { message: DURATION_MESSAGE })
  REFRESH_TTL = '30d';

  @Matches(DURATION_PATTERN, { message: DURATION_MESSAGE })
  REFRESH_ABSOLUTE_TTL = '90d';
}
