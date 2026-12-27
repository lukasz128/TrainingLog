import { Transform } from 'class-transformer';
import { Request } from 'express';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * Claims the app reads from a verified access token.
 * `sub` = user id, `sid` = refresh-session family id (one per login, kept
 * across rotations). `iss`, `aud`, `exp` and `iat` are checked by `AuthGuard`.
 */
export interface JwtPayload {
  sub: string;
  sid: string;
}

export type AuthenticatedRequest = Request & { user?: JwtPayload };

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** `true` when `value` carries non-empty string `sub` and `sid` claims. */
export function isAccessTokenPayload(value: unknown): value is JwtPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { sub, sid } = value as Record<string, unknown>;
  return isNonEmptyString(sub) && isNonEmptyString(sid);
}

/** Public profile returned by `GET /auth/me`. Never add `password` here. */
export interface UserProfile {
  id: string;
  email: string;
}

/**
 * Returned by `POST /auth/login` and `POST /auth/refresh`.
 * The refresh token is returned once and only its hash is stored.
 */
export interface AuthTokens {
  accessToken: string;
  /** Access-token lifetime in seconds (`JWT_ACCESS_TTL`). */
  accessTokenExpiresIn: number;
  refreshToken: string;
  user: UserProfile;
}

/** Issued tokens are 43 chars; anything much longer is not worth hashing. */
export const REFRESH_TOKEN_MAX_LENGTH = 128;

export class RefreshTokenRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(REFRESH_TOKEN_MAX_LENGTH)
  refreshToken!: string;
}

/** RFC 5321 limit for a full address. */
export const EMAIL_MAX_LENGTH = 254;
export const PASSWORD_MIN_LENGTH = 8;
/** Upper bound so a huge body can't make Argon2 do pointless work. */
export const PASSWORD_MAX_LENGTH = 128;

/** Trims and lower-cases emails so `A@x.com ` and `a@x.com` are one account. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const toNormalizedEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeEmail(value) : value;

export class LoginCredentials {
  @Transform(toNormalizedEmail)
  @IsEmail()
  @MaxLength(EMAIL_MAX_LENGTH)
  email!: string;

  // No minimum here: login must not reveal the password policy, and older
  // accounts (e.g. the dev user) may predate it.
  @IsString()
  @IsNotEmpty()
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;
}

export class RegisterCredentials {
  @Transform(toNormalizedEmail)
  @IsEmail()
  @MaxLength(EMAIL_MAX_LENGTH)
  email!: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;
}
