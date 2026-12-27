# api-auth

Shared authentication building blocks for API libraries:

- `AuthGuard` – requires `Authorization: Bearer <access token>` and puts the verified `{ sub, sid }` claims on `request.user`
- `@CurrentUserId()` – route param decorator returning `request.user.sub`

`JwtService` is provided by the global `JwtModule` registered in `AuthModule` via `registerAsync`, configured from validated environment variables (`AuthEnvironmentVariables` in `auth.config.ts`). The app validates them at startup (`apps/api/src/app/config/env.validation.ts`) and refuses to start if `JWT_SECRET` is missing or shorter than 32 characters.

## Access token

- Payload: `{ sub, sid }` (`sub` = user id, `sid` = refresh-session family id: one per login, unchanged by rotation).
- Signed with `HS256`, `iss` = `JWT_ISSUER`, `aud` = `JWT_AUDIENCE`, `exp` = `JWT_ACCESS_TTL` (default `15m`). See `access-token.ts`.
- `AuthGuard` verifies the signature with only `HS256` allowed, checks `iss`, `aud` and `exp`, and requires `sub` and `sid` to be non-empty strings. Every failure is a bare `401 Unauthorized`.
- The guard depends only on global providers (`JwtService`, `ConfigService`), so any module can use `@UseGuards(AuthGuard)` without importing `AuthModule`.

## Refresh sessions

`RefreshSession` (table `refresh_session`) stores one row per refresh token; `RefreshSessionService` manages them. Login creates a family; `POST /auth/refresh` rotates it.

- Token: `randomBytes(32).toString('base64url')` (43 chars). Only its SHA-256 hex is stored, in `tokenHash` (unique index). The raw token is never persisted or logged.
- Every login starts a family (`familyId`, later the access token's `sid`). Rotation consumes a row (`consumedAt`, `replacedById`) and inserts its replacement in the same family with the same `absoluteExpiresAt`.
- `expiresAt` = now + `REFRESH_TTL` (default `30d`), capped at `absoluteExpiresAt` = login + `REFRESH_ABSOLUTE_TTL` (default `90d`).
- Rows are deleted with their user (`ON DELETE CASCADE`).
- Methods: `create`, `findActiveByHash`, `rotate`, `revokeFamily`, `revokeForLogout` (idempotent, silent for unknown tokens), `deleteExpired` (removes expired or revoked rows; consumed rows still in date are kept for reuse detection). All but `rotate` take an optional `EntityManager`.
- Times are compared with JS `Date`s, not SQL `now()`, because the columns are `timestamp` without time zone.

## Rotation (`POST /auth/refresh`)

`RefreshSessionService.rotate()` runs in one transaction:

1. Hash the presented token and `SELECT ... FOR UPDATE` its row.
2. Unknown or revoked → `401`.
3. Already consumed → **reuse**: revoke the whole family (committed), log a warning with the family and user ids, `401`.
4. Past `expiresAt` or `absoluteExpiresAt` → `401`. Reuse is checked before expiry, so an old stolen token still kills the family.
5. Otherwise insert the replacement (same `familyId` and `absoluteExpiresAt`), mark the old row `consumedAt` + `replacedById` with a compare-and-set update, and return a new pair.

After rotation the user is re-read; a deleted or inactive user gets `401` and the family is revoked. Every failure is the same bare `401`.

**Concurrency:** the row lock serializes two refreshes of the same token. The first rotates it; the second then sees it consumed, which counts as reuse and revokes the family, including the winner's new token. This is deliberate: the client must serialize refreshes (one in-flight refresh shared by all callers, Step 10). If real devices hit this (for example a refresh whose response was lost), a short grace window can be added later.

## Endpoints

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | – | `201`, `409` if the email is taken |
| `POST` | `/api/auth/login` | – | `201` `{ accessToken, accessTokenExpiresIn, refreshToken, user: { id, email } }`, `401 Invalid credentials` |
| `POST` | `/api/auth/refresh` | – (body `{ refreshToken }`) | `200` same shape as login, `401` for an unknown, expired, revoked or reused token, `400` for a malformed body |
| `GET` | `/api/auth/me` | Bearer | `{ id, email }`, `401` for a bad token or a deleted / inactive user |

`accessTokenExpiresIn` is in seconds. Login and refresh responses carry `Cache-Control: no-store`.

The DB tests (`refresh-session.db.spec.ts`, `token-pair.db.spec.ts`) run only with `TEST_DATABASE_URL` set; each uses its own temporary schema.
