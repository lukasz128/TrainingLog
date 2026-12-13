import { ConfigService } from '@nestjs/config';
import { JwtModuleOptions, JwtVerifyOptions } from '@nestjs/jwt';
import { AuthEnvironmentVariables, durationToSeconds } from './auth.config';

/**
 * The only algorithm used to sign and accepted when verifying access tokens.
 * Pinning it on both sides blocks `alg: none` and algorithm-confusion tokens.
 */
export const ACCESS_TOKEN_ALGORITHM = 'HS256' as const;

export interface AccessTokenSettings {
  secret: string;
  issuer: string;
  audience: string;
  ttlSeconds: number;
}

/** Reads access-token settings from validated config; throws if any is missing. */
export function readAccessTokenSettings(
  config: ConfigService<AuthEnvironmentVariables, true>,
): AccessTokenSettings {
  return {
    // getOrThrow: never sign or verify with an undefined secret, even if
    // this module is ever imported without the app-level env validation.
    secret: config.getOrThrow('JWT_SECRET', { infer: true }),
    issuer: config.getOrThrow('JWT_ISSUER', { infer: true }),
    audience: config.getOrThrow('JWT_AUDIENCE', { infer: true }),
    ttlSeconds: durationToSeconds(
      config.getOrThrow('JWT_ACCESS_TTL', { infer: true }),
    ),
  };
}

/** Claim checks applied to every incoming access token. */
export function accessTokenVerifyOptions(
  settings: AccessTokenSettings,
): JwtVerifyOptions {
  return {
    issuer: settings.issuer,
    audience: settings.audience,
    algorithms: [ACCESS_TOKEN_ALGORITHM],
  };
}

/** Options for the global `JwtModule`: signs with iss/aud/exp and an explicit algorithm. */
export function accessTokenJwtModuleOptions(
  settings: AccessTokenSettings,
): JwtModuleOptions {
  return {
    secret: settings.secret,
    signOptions: {
      algorithm: ACCESS_TOKEN_ALGORITHM,
      expiresIn: settings.ttlSeconds,
      issuer: settings.issuer,
      audience: settings.audience,
    },
    verifyOptions: accessTokenVerifyOptions(settings),
  };
}
