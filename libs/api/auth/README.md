# api-auth

Shared authentication building blocks for API libraries:

- `AuthGuard` – requires `Authorization: Bearer <access token>` and puts the verified `{ sub, sid }` claims on `request.user`
- `@CurrentUserId()` – route param decorator returning `request.user.sub`

`JwtService` is provided by the global `JwtModule` registered in `AuthModule` via `registerAsync`, configured from validated environment variables (`AuthEnvironmentVariables` in `auth.config.ts`). The app validates them at startup (`apps/api/src/app/config/env.validation.ts`) and refuses to start if `JWT_SECRET` is missing or shorter than 32 characters.

## Access token

- Payload: `{ sub, sid }` (`sub` = user id, `sid` = session id; a per-login placeholder until refresh sessions exist).
- Signed with `HS256`, `iss` = `JWT_ISSUER`, `aud` = `JWT_AUDIENCE`, `exp` = `JWT_ACCESS_TTL` (default `15m`). See `access-token.ts`.
- `AuthGuard` verifies the signature with only `HS256` allowed, checks `iss`, `aud` and `exp`, and requires `sub` and `sid` to be non-empty strings. Every failure is a bare `401 Unauthorized`.
- The guard depends only on global providers (`JwtService`, `ConfigService`), so any module can use `@UseGuards(AuthGuard)` without importing `AuthModule`.

## Endpoints

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | – | `201`, `409` if the email is taken |
| `POST` | `/api/auth/login` | – | `{ access_token }`, `401 Invalid credentials` |
| `GET` | `/api/auth/me` | Bearer | `{ id, email }`, `401` for a bad token or a deleted / inactive user |
