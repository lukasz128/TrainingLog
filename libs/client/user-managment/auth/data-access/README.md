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

## Auth store

Inject `AUTH_STORE` (interface `AuthStore`). It is the only way to the session; the services behind it are internal and not exported:

| Service                 | Responsibility                                                  |
| ----------------------- | --------------------------------------------------------------- |
| `AuthStoreService`      | The facade behind `AUTH_STORE`, without logic                   |
| `LoginService`          | Login and its state                                             |
| `LogoutService`         | Logout and its state                                            |
| `RefreshService`        | Replacing the token pair                                        |
| `RestoreSessionService` | Checking the stored session at app start, with `RefreshService` |
| `AuthSessionService`    | User, status and tokens, shared by the services above           |

The access token stays in memory and the refresh token only in `REFRESH_TOKEN_STORE`.

| Member                         | Description                                                        |
| ------------------------------ | ------------------------------------------------------------------ |
| `user`                         | Signal: `UserProfile` or `null`                                    |
| `status`                       | Signal: `unknown`, `authenticated`, `unauthenticated` or `offline` |
| `initialized`                  | Signal: `true` once `restoreSession()` is done                     |
| `accessToken`                  | Raw token for the interceptor, or `null`                           |
| `login(credentials)`, `login$` | Starts a login; state of the login being processed                 |
| `logout()`, `logout$`          | Ends the session at once; state of the logout being processed      |
| `refresh()`, `refresh$`        | Replaces the token pair; state of the refresh being processed      |
| `restoreSession()`             | Checks the stored session, once; nothing calls it at app start yet |

### Login, logout and refresh

```ts
private readonly _authStore = inject(AUTH_STORE);

this._authStore.login(credentials);
this._authStore.login$.subscribe(({ status }) => ...);
```

Every action works the same: a method starts it, and a stream gives its state, beginning with the current one. An action runs to its end even if nobody listens.

| Status    | Meaning                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `idle`    | Nothing is running. A logout drops a running login to `idle`; a logout or an accepted login does the same to a running refresh.                                    |
| `pending` | Running. Further `login()` calls are ignored, `refresh()` calls join the running one, and a logout is never ignored.                                               |
| `success` | Done. `idle` follows at once, so handle it as an event.                                                                                                            |
| `error`   | Failed, see `error`. Stays until the next call of the same action. A logout also clears a login or refresh error, and an accepted login a logout or refresh error. |

Login errors:

- `HttpErrorResponse`: the API's answer, for example `401` for wrong credentials. The current session is kept.
- `TimeoutError` (RxJS): no answer within 15 seconds. The current session is kept.
- `SecureStorageError`: the refresh token could not be stored. The session has ended.

A logout fails only with `SecureStorageError`, when the token could not be cleared. The user is logged out in this run of the app, but the token may still be stored. Revoking it on the API is best effort and never retried.

A refresh fails with the errors below. To wait for its result, call `refresh()` first and then take the first state that isn't `pending`:

```ts
this._authStore.refresh();
this._authStore.refresh$.pipe(first(({ status }) => status !== 'pending'));
```

`refresh()` has replaced any older state when it returns, so `idle` here means that the refresh was dropped.

| Error                   | Meaning                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `InvalidSessionError`   | No session, no stored token, or `401`. The user is logged out.                                        |
| `RetryableRefreshError` | Network error or any other status (in `status`). The token and a logged-in user are kept.             |
| `SecureStorageError`    | The storage failed, see `operation`. A failed `set` ends the session; a failed `get` changes nothing. |

### Restoring the session

`restoreSession()` runs a refresh if nothing is known about the session yet. `initialized` tells when it is done, and `status` the outcome. `offline` means that the stored session could not be checked: call `refresh()` to try again.

### Interceptor

`authInterceptor` is registered in `app.config.ts`. It sends the access token to the origin of `apiUrl` and nowhere else, so build API URLs from `ENVIRONMENT_CONFIG`: in the production build a relative `/api/...` goes to another origin. `/auth/login`, `/auth/register`, `/auth/refresh` and `/auth/logout` are left alone; `/auth/me` is treated like any other request.

After a `401` the interceptor refreshes the session and repeats the request once. Requests that fail together share one refresh. If another request has already refreshed the session, the current token is used without a new refresh. Other errors, such as `403`, `500` or a network error, are passed on as they are.

| Refresh                         | The caller gets              | Also                                    |
| ------------------------------- | ---------------------------- | --------------------------------------- |
| succeeds                        | the result of the second try |                                         |
| fails: `InvalidSessionError`    | the original `401`           | The session is cleared; goes to `/auth` |
| fails: any other error          | the error of the refresh     | No navigation                           |
| is dropped by a logout or login | the original `401`           | The request isn't repeated              |

A request is never repeated in the name of another user: if the user has changed since it was sent, the caller gets the original `401`. A request sent without a user can be repeated, for example when a stored session is restored.

`navigator.sendBeacon` bypasses the interceptor and can't send the token.

### Mocking

To mock the store in a spec, provide only the members that are used:

```ts
{ provide: AUTH_STORE, useValue: { accessToken: 'token' } satisfies Partial<AuthStore> }
```

## Refresh token storage

Inject `REFRESH_TOKEN_STORE` (interface `RefreshTokenStore`), not the implementation:

```ts
private readonly _refreshTokens = inject(REFRESH_TOKEN_STORE);

await this._refreshTokens.setRefreshToken(token);
await this._refreshTokens.getRefreshToken(); // null when nothing is stored
await this._refreshTokens.clearRefreshToken();
```

The token provides itself in the root injector, so the app needs no setup. It selects `SecureTokenStorageService`, except for development in a browser. That service uses `capacitor-secure-storage-plugin`: the Keychain on iOS, and a value encrypted with an AndroidKeyStore key on Android.

- **Order:** an implementation must run and settle its calls in the order they are made. `AuthSessionService` relies on it instead of queueing.
- **Errors:** a storage failure rejects with `SecureStorageError`. It never means that no token is stored, so don't treat it as a logout.
- **Browser and server:** every call rejects with `SecureStorageUnavailableError`. There is deliberately no fallback, because the plugin's own web version writes base64 to `localStorage`. A web client should provide its own `REFRESH_TOKEN_STORE`.
- **Development in a browser:** the token selects `InMemoryRefreshTokenStore` only for a non-production build on the `web` platform. Login then works in `nx serve` and is lost on reload. A production web build rejects login, and native apps always use the secure storage.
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
