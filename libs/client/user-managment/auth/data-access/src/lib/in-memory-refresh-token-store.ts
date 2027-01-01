import type { RefreshTokenStore } from './refresh-token-store';

/**
 * Keeps the refresh token until the page is reloaded. Only for development in a
 * browser, see `REFRESH_TOKEN_STORE`.
 */
export class InMemoryRefreshTokenStore implements RefreshTokenStore {
  private _token: string | null = null;

  async getRefreshToken(): Promise<string | null> {
    return this._token;
  }

  async setRefreshToken(token: string): Promise<void> {
    this._token = token;
  }

  async clearRefreshToken(): Promise<void> {
    this._token = null;
  }
}
