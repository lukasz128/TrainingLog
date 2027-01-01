import { inject, InjectionToken, Signal } from '@angular/core';
import { Observable } from 'rxjs';
import type { AuthActionState } from './auth-action-state';
import { AuthStoreService } from './auth-store.service';
import type { LoginCredentials, UserProfile } from './auth.types';

/**
 * - `unknown`: the stored session has not been checked yet.
 * - `offline`: a stored session could not be checked; `refresh()` can retry.
 */
export type AuthStatus =
  | 'unknown'
  | 'authenticated'
  | 'unauthenticated'
  | 'offline';

/** Everything the app needs to know and do about the user's session. */
export interface AuthStore {
  readonly user: Signal<UserProfile | null>;
  readonly status: Signal<AuthStatus>;
  /** `true` once `restoreSession()` is done, whatever the outcome. */
  readonly initialized: Signal<boolean>;
  /** Without the "Bearer " prefix. `null` when there is no session. */
  readonly accessToken: string | null;

  /** Ignored while another login is running, from whichever view. */
  login(credentials: LoginCredentials): void;
  /**
   * The login being processed, starting with the current state. `success` is
   * followed by `idle` at once, so a view opened later doesn't see an old one.
   * `error` stays until the next login or a logout.
   *
   * Errors: `HttpErrorResponse`, `TimeoutError` (RxJS), `SecureStorageError`.
   */
  readonly login$: Observable<AuthActionState>;

  /** Ends the session at once, without waiting for the API. */
  logout(): void;
  /**
   * The logout being processed, with the same states as `login$`. `error` stays
   * until the next logout or an accepted login.
   *
   * Errors: `SecureStorageError` when the stored token could not be cleared. The
   * user is logged out in this run of the app also then.
   */
  readonly logout$: Observable<AuthActionState>;

  /** Gets new tokens. Joins a refresh that is already running. */
  refresh(): void;
  /**
   * The refresh being processed, with the same states as `login$`. A logout or
   * an accepted login drops a running refresh, which leads to `idle`.
   *
   * To wait for a result, call `refresh()` first and then take the first state
   * that isn't `pending`. `refresh()` has replaced any older state when it
   * returns, so `idle` then means that the refresh was dropped.
   *
   * Errors: `InvalidSessionError`, `RetryableRefreshError`,
   * `SecureStorageError`.
   */
  readonly refresh$: Observable<AuthActionState>;

  /**
   * Checks the stored session. Only the first call has an effect. `initialized`
   * tells when it is done, and `status` the outcome.
   */
  restoreSession(): void;
}

/** Inject this token: the services behind it are not exported. */
export const AUTH_STORE = new InjectionToken<AuthStore>('Auth store', {
  providedIn: 'root',
  factory: () => inject(AuthStoreService),
});
