import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import type { RefreshTokenStore } from './refresh-token-store';
import {
  SecureStorageError,
  SecureStorageOperation,
  SecureStorageUnavailableError,
} from './secure-storage.error';

const REFRESH_TOKEN_KEY = 'refresh_token';
const NATIVE_PLATFORMS = ['ios', 'android'];

/**
 * Keeps the refresh token in the iOS Keychain or, on Android, encrypted with an
 * AndroidKeyStore key. There is deliberately no fallback for other platforms:
 * the plugin's own web version writes base64 to `localStorage`.
 */
@Injectable({ providedIn: 'root' })
export class SecureTokenStorageService implements RefreshTokenStore {
  private _lastOperation: Promise<unknown> = Promise.resolve();

  getRefreshToken(): Promise<string | null> {
    return this._run('get', () => this._read('get'));
  }

  setRefreshToken(token: string): Promise<void> {
    return this._run('set', async () => {
      await SecureStoragePlugin.set({ key: REFRESH_TOKEN_KEY, value: token });

      // On Android the plugin reports success even when encrypting failed and
      // nothing was written, so read the token back.
      if ((await this._read('set')) !== token) {
        throw new SecureStorageError('set', 'The refresh token was not stored');
      }
    });
  }

  clearRefreshToken(): Promise<void> {
    return this._run('clear', async () => {
      try {
        await SecureStoragePlugin.remove({ key: REFRESH_TOKEN_KEY });
      } catch (error) {
        await this._assertKeyIsMissing('clear', error);
      }
    });
  }

  private async _read(
    operation: SecureStorageOperation,
  ): Promise<string | null> {
    try {
      const { value } = await SecureStoragePlugin.get({
        key: REFRESH_TOKEN_KEY,
      });
      return value;
    } catch (error) {
      await this._assertKeyIsMissing(operation, error);
      return null;
    }
  }

  /**
   * The plugin rejects for a missing key. On Android it gives the same reason
   * when the key exists but the Keystore could not decrypt it, so also check
   * the list of keys, which needs no decryption.
   */
  private async _assertKeyIsMissing(
    operation: SecureStorageOperation,
    error: unknown,
  ): Promise<void> {
    if (!isMissingKeyError(error)) throw error;

    const { value: keys } = await SecureStoragePlugin.keys();

    if (keys.includes(REFRESH_TOKEN_KEY)) {
      throw new SecureStorageError(
        operation,
        'The stored refresh token cannot be read',
        error,
      );
    }
  }

  /**
   * Runs operations one at a time, so that a logout during a token rotation
   * can't slip in between writing the token and reading it back.
   */
  private _run<T>(
    operation: SecureStorageOperation,
    action: () => Promise<T>,
  ): Promise<T> {
    const result = this._lastOperation.then(async () => {
      const platform = Capacitor.getPlatform();

      if (!NATIVE_PLATFORMS.includes(platform)) {
        throw new SecureStorageUnavailableError(operation, platform);
      }

      try {
        return await action();
      } catch (error) {
        throw error instanceof SecureStorageError
          ? error
          : new SecureStorageError(operation, undefined, error);
      }
    });

    this._lastOperation = result.catch(() => undefined);

    return result;
  }
}

function isMissingKeyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : error;

  return (
    typeof message === 'string' &&
    /^Item with (given|specified) key does not exist/i.test(message)
  );
}
