import { inject, Injectable, signal } from '@angular/core';
import {
  catchError,
  defer,
  merge,
  Observable,
  of,
  Subject,
  switchMap,
  tap,
  throwError,
  timeout,
} from 'rxjs';
import { AuthHttpService } from './auth-http.service';
import type { AuthStatus } from './auth-store';
import { AuthTokens, UserProfile } from './auth.types';
import { REFRESH_TOKEN_STORE } from './refresh-token-store';
import {
  SecureStorageError,
  SecureStorageOperation,
} from './secure-storage.error';

const REVOKE_TIMEOUT_MS = 10_000;

/**
 * The session's state and stored token, shared by login, refresh and logout.
 * Internal to the library. Relies on `RefreshTokenStore` running its calls in
 * order.
 */
@Injectable({ providedIn: 'root' })
export class AuthSessionService {
  private readonly _http = inject(AuthHttpService);
  private readonly _refreshTokens = inject(REFRESH_TOKEN_STORE);

  private readonly _user = signal<UserProfile | null>(null);
  private readonly _status = signal<AuthStatus>('unknown');
  private _accessToken: string | null = null;

  private readonly _started$ = new Subject<void>();
  private readonly _ended$ = new Subject<void>();

  readonly user = this._user.asReadonly();
  readonly status = this._status.asReadonly();
  /** An accepted login. */
  readonly started$ = this._started$.asObservable();
  /** A logout: cancels a login. */
  readonly ended$ = this._ended$.asObservable();
  /** An accepted login or a logout: cancels a refresh. */
  readonly replaced$ = merge(this._started$, this._ended$);

  get accessToken(): string | null {
    return this._accessToken;
  }

  /** For a login: replaces the current session. */
  start$(tokens: AuthTokens): Observable<void> {
    return defer(() => {
      this._started$.next();
      return this.update$(tokens);
    });
  }

  /** For a refresh. Stores the token, and only then uses the session. */
  update$({ accessToken, refreshToken, user }: AuthTokens): Observable<void> {
    return this._storage$('set', () =>
      this._refreshTokens.setRefreshToken(refreshToken),
    ).pipe(
      tap(() => {
        this._accessToken = accessToken;
        this._user.set(user);
        this._status.set('authenticated');
      }),
      catchError((error: unknown) => {
        // The previous token can't be used either: a refresh has consumed it.
        this.revoke(refreshToken);
        return this.fail$(error);
      }),
    );
  }

  /** Ends the session and then fails with `reason`, also if clearing fails. */
  fail$(reason: unknown): Observable<never> {
    return defer(() => {
      this.reset();
      return this.clearStoredToken$();
    }).pipe(
      catchError(() => of(undefined)),
      switchMap(() => throwError(() => reason)),
    );
  }

  /** For a logout. Leaves the stored token to the caller. */
  end(): void {
    this._ended$.next();
    this.reset();
  }

  /** Makes the user unauthenticated, but cancels nothing. */
  reset(): void {
    this._accessToken = null;
    this._user.set(null);
    this._status.set('unauthenticated');
  }

  /** The session could not be checked. A logged-in user stays logged in. */
  markUnchecked(): void {
    if (this._status() !== 'authenticated') this._status.set('offline');
  }

  readStoredToken$(): Observable<string | null> {
    return this._storage$('get', () => this._refreshTokens.getRefreshToken());
  }

  clearStoredToken$(): Observable<void> {
    return this._storage$('clear', () =>
      this._refreshTokens.clearRefreshToken(),
    );
  }

  /** Best effort: nobody waits for it, and it is never retried. */
  revoke(refreshToken: string): void {
    this._http
      .logout$(refreshToken)
      .pipe(timeout(REVOKE_TIMEOUT_MS))
      .subscribe({ error: () => undefined });
  }

  private _storage$<T>(
    operation: SecureStorageOperation,
    call: () => Promise<T>,
  ): Observable<T> {
    return defer(call).pipe(
      catchError((error: unknown) =>
        throwError(() =>
          error instanceof SecureStorageError
            ? error
            : new SecureStorageError(operation, undefined, error),
        ),
      ),
    );
  }
}
