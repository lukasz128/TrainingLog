# api-auth

Shared authentication building blocks for API libraries:

- `AuthGuard` – verifies the `Bearer` JWT and puts its payload on `request.user`
- `@CurrentUserId()` – route param decorator returning `request.user.sub`

`JwtService` is provided by the global `JwtModule` registered in `AuthModule` via `registerAsync`, configured from validated environment variables (`AuthEnvironmentVariables` in `auth.config.ts`). The app validates them at startup (`apps/api/src/app/config/env.validation.ts`) and refuses to start if `JWT_SECRET` is missing or shorter than 32 characters.
