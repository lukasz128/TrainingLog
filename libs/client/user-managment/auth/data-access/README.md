# auth/data-access

Secondary entry point of `auth`. It can be used by importing from `auth/data-access`.

## Auth API

`AuthHttpService` calls the API's `/auth` endpoints. The types in `auth.types.ts` mirror `libs/api/auth/src/lib/auth.types.ts`; change both together.

| Method                   | Request               | Response      |
| ------------------------ | --------------------- | ------------- |
| `login$(credentials)`    | `POST /auth/login`    | `AuthTokens`  |
| `register$(credentials)` | `POST /auth/register` | empty         |
| `refresh$(refreshToken)` | `POST /auth/refresh`  | `AuthTokens`  |
| `logout$(refreshToken)`  | `POST /auth/logout`   | empty         |
| `me$()`                  | `GET /auth/me`        | `UserProfile` |

The base URL is `apiUrl` from `ENVIRONMENT_CONFIG` (`apps/client/src/environments`). Development uses the relative `/api` through `proxy.conf.json`. The production build, which the native apps bundle, needs an absolute URL. The API must list the app's origin in `CORS_ORIGINS`.

## Refresh token storage

Inject `REFRESH_TOKEN_STORE` (interface `RefreshTokenStore`), not the implementation:

```ts
private readonly _refreshTokens = inject(REFRESH_TOKEN_STORE);

await this._refreshTokens.setRefreshToken(token);
await this._refreshTokens.getRefreshToken(); // null when nothing is stored
await this._refreshTokens.clearRefreshToken();
```

The default is `SecureTokenStorageService`, which uses `capacitor-secure-storage-plugin`: the Keychain on iOS, and a value encrypted with an AndroidKeyStore key on Android.

- **Errors:** a storage failure rejects with `SecureStorageError`. It never means that no token is stored, so don't treat it as a logout.
- **Browser and server:** every call rejects with `SecureStorageUnavailableError`. There is deliberately no fallback, because the plugin's own web version writes base64 to `localStorage`. A web client should provide its own `REFRESH_TOKEN_STORE`.
- **iOS reinstall:** Keychain items survive uninstalling the app, so a reinstalled app can still find the old token.
- **Android limitation:** if the AndroidKeyStore can't be opened when the app starts, the plugin silently stores base64 in the app's private SharedPreferences for that run. The plugin doesn't report this, so the service can't detect it.

## Plugin setup

Stay on `capacitor-secure-storage-plugin` 0.14.x while the app uses Capacitor 8; 0.15 needs Capacitor 9. After installing or updating the plugin:

```bash
npm install
npx nx build client
npx cap sync
```

Then rebuild the native apps. A native build without the plugin rejects every call with `SecureStorageError`.
