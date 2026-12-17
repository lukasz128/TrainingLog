# api-auth

Shared authentication building blocks for API libraries:

- `AuthGuard` – requires `Authorization: Bearer <access token>` and puts the verified `{ sub, sid }` claims on `request.user`
- `@CurrentUserId()` – route param decorator returning `request.user.sub`

`JwtService` is provided by the global `JwtModule` registered in `AuthModule` via `registerAsync`, configured from validated environment variables (`AuthEnvironmentVariables` in `auth.config.ts`). The app validates them at startup (`apps/api/src/app/config/env.validation.ts`) and refuses to start if `JWT_SECRET` is missing or shorter than 32 characters.

## Access token

- Payload: `{ sub, sid }` (`sub` = user id, `sid` = session id; a per-login placeholder until login creates refresh sessions in Step 5).
- Signed with `HS256`, `iss` = `JWT_ISSUER`, `aud` = `JWT_AUDIENCE`, `exp` = `JWT_ACCESS_TTL` (default `15m`). See `access-token.ts`.
- `AuthGuard` verifies the signature with only `HS256` allowed, checks `iss`, `aud` and `exp`, and requires `sub` and `sid` to be non-empty strings. Every failure is a bare `401 Unauthorized`.
- The guard depends only on global providers (`JwtService`, `ConfigService`), so any module can use `@UseGuards(AuthGuard)` without importing `AuthModule`.

## Refresh sessions

`RefreshSession` (table `refresh_session`) stores one row per refresh token; `RefreshSessionService` manages them. Login and refresh start using it in Step 5.

- Token: `randomBytes(32).toString('base64url')` (43 chars). Only its SHA-256 hex is stored, in `tokenHash` (unique index). The raw token is never persisted or logged.
- Every login starts a family (`familyId`, later the access token's `sid`). Rotation consumes a row (`consumedAt`, `replacedById`) and inserts its replacement in the same family with the same `absoluteExpiresAt`.
- `expiresAt` = now + `REFRESH_TTL` (default `30d`), capped at `absoluteExpiresAt` = login + `REFRESH_ABSOLUTE_TTL` (default `90d`).
- Rows are deleted with their user (`ON DELETE CASCADE`).
- Methods: `create`, `findActiveByHash`, `revokeFamily`, `revokeForLogout` (idempotent, silent for unknown tokens), `deleteExpired` (removes expired or revoked rows; consumed rows still in date are kept for reuse detection). Each takes an optional `EntityManager` so Step 5 can run them in one transaction.
- Times are compared with JS `Date`s, not SQL `now()`, because the columns are `timestamp` without time zone.

## Endpoints

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | – | `201`, `409` if the email is taken |
| `POST` | `/api/auth/login` | – | `{ access_token }`, `401 Invalid credentials` |
| `GET` | `/api/auth/me` | Bearer | `{ id, email }`, `401` for a bad token or a deleted / inactive user |
