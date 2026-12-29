import { inject, InjectionToken } from '@angular/core';
import { SecureTokenStorageService } from './secure-token-storage.service';

/** Where the refresh token is kept between app launches. */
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
 */
export const REFRESH_TOKEN_STORE = new InjectionToken<RefreshTokenStore>(
  'Refresh token store',
  {
    providedIn: 'root',
    factory: () => inject(SecureTokenStorageService),
  },
);
