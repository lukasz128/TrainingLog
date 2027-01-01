import { inject, InjectionToken } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { ENVIRONMENT_CONFIG } from 'common';
import { InMemoryRefreshTokenStore } from './in-memory-refresh-token-store';
import { SecureTokenStorageService } from './secure-token-storage.service';

/**
 * Where the refresh token is kept between app launches.
 *
 * Calls must run and settle in the order they are made, also when an earlier one
 * is still running: `AuthSessionService` relies on a clear undoing a write in progress.
 */
export interface RefreshTokenStore {
  /** Resolves with `null` when no token is stored. */
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  /** Resolves also when no token is stored. */
  clearRefreshToken(): Promise<void>;
}

/**
 * Inject this token instead of `SecureTokenStorageService`, so that a future web
 * client can provide a cookie-based implementation.
 *
 * Uses the in-memory store in a browser with a non-production build, so that
 * login works in `nx serve`. Everything else gets the secure storage, which
 * rejects in a browser.
 */
export const REFRESH_TOKEN_STORE = new InjectionToken<RefreshTokenStore>(
  'Refresh token store',
  {
    providedIn: 'root',
    factory: () =>
      !inject(ENVIRONMENT_CONFIG).production &&
      Capacitor.getPlatform() === 'web'
        ? new InMemoryRefreshTokenStore()
        : inject(SecureTokenStorageService),
  },
);
