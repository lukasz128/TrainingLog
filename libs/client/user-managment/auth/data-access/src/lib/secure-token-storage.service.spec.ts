import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { REFRESH_TOKEN_STORE, RefreshTokenStore } from './refresh-token-store';
import {
  SecureStorageError,
  SecureStorageUnavailableError,
} from './secure-storage.error';
import { SecureTokenStorageService } from './secure-token-storage.service';

jest.mock('capacitor-secure-storage-plugin', () => ({
  SecureStoragePlugin: {
    get: jest.fn(),
    set: jest.fn(),
    remove: jest.fn(),
    keys: jest.fn(),
  },
}));

const plugin = jest.mocked(SecureStoragePlugin);
const missingKey = () => new Error('Item with given key does not exist');

describe('SecureTokenStorageService', () => {
  /** What the fake native plugin holds. */
  let stored: Map<string, string>;
  let store: RefreshTokenStore;
  let getPlatform: jest.SpyInstance;

  beforeEach(() => {
    stored = new Map();
    getPlatform = jest.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios');

    plugin.get.mockReset().mockImplementation(async ({ key }) => {
      const value = stored.get(key);
      if (value === undefined) throw missingKey();
      return { value };
    });
    plugin.set.mockReset().mockImplementation(async ({ key, value }) => {
      stored.set(key, value);
      return { value: true };
    });
    plugin.remove.mockReset().mockImplementation(async ({ key }) => {
      if (!stored.delete(key)) throw missingKey();
      return { value: true };
    });
    plugin.keys
      .mockReset()
      .mockImplementation(async () => ({ value: [...stored.keys()] }));

    store = TestBed.inject(REFRESH_TOKEN_STORE);
  });

  afterEach(() => jest.restoreAllMocks());

  it('is the default refresh token store', () => {
    expect(store).toBe(TestBed.inject(SecureTokenStorageService));
  });

  describe.each(['ios', 'android'])('on %s', (platform) => {
    beforeEach(() => getPlatform.mockReturnValue(platform));

    it('stores, replaces and clears the token', async () => {
      await store.setRefreshToken('first');
      expect(await store.getRefreshToken()).toBe('first');

      await store.setRefreshToken('second');
      expect(await store.getRefreshToken()).toBe('second');

      await store.clearRefreshToken();
      expect(await store.getRefreshToken()).toBeNull();
      expect(stored.size).toBe(0);
    });

    it('returns null for a missing token', async () => {
      expect(await store.getRefreshToken()).toBeNull();
    });

    it('clears without an error when there is no token', async () => {
      await expect(store.clearRefreshToken()).resolves.toBeUndefined();
    });
  });

  it('accepts a missing-key rejection that is a plain string', async () => {
    plugin.get.mockRejectedValue('Item with given key does not exist');

    expect(await store.getRefreshToken()).toBeNull();
  });

  it.each([
    ['get', () => store.getRefreshToken()],
    ['set', () => store.setRefreshToken('token')],
    ['clear', () => store.clearRefreshToken()],
  ] as const)('passes on a storage failure of %s', async (operation, call) => {
    const reason = new Error('Keychain error -25308: interaction not allowed');
    plugin.get.mockRejectedValue(reason);
    plugin.set.mockRejectedValue(reason);
    plugin.remove.mockRejectedValue(reason);

    const error = await call().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SecureStorageError);
    expect(error).not.toBeInstanceOf(SecureStorageUnavailableError);
    expect(error).toMatchObject({ operation, reason });
  });

  it('fails when the token exists but cannot be decrypted', async () => {
    stored.set('refresh_token', 'token');
    plugin.get.mockRejectedValue(missingKey());
    plugin.remove.mockRejectedValue(missingKey());

    await expect(store.getRefreshToken()).rejects.toThrow(SecureStorageError);
    await expect(store.clearRefreshToken()).rejects.toThrow(SecureStorageError);
  });

  it('fails when the plugin reports success but stored nothing', async () => {
    plugin.set.mockResolvedValue({ value: true });

    const error = await store.setRefreshToken('secret').catch((e) => e);

    expect(error).toBeInstanceOf(SecureStorageError);
    expect(error.message).not.toContain('secret');
  });

  it('fails when the plugin reports success but kept the old token', async () => {
    stored.set('refresh_token', 'old');
    plugin.set.mockResolvedValue({ value: true });

    await expect(store.setRefreshToken('new')).rejects.toThrow(
      SecureStorageError,
    );
  });

  it('runs overlapping calls in order', async () => {
    const results = await Promise.allSettled([
      store.setRefreshToken('first'),
      store.setRefreshToken('second'),
      store.clearRefreshToken(),
    ]);

    expect(results.map(({ status }) => status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    expect(stored.size).toBe(0);
  });

  it('keeps working after a failed call', async () => {
    plugin.set.mockRejectedValueOnce(new Error('Keychain error -34018'));

    await expect(store.setRefreshToken('token')).rejects.toThrow();
    await store.setRefreshToken('token');

    expect(await store.getRefreshToken()).toBe('token');
  });

  describe('on web', () => {
    const openDatabase = jest.fn();

    beforeEach(() => {
      getPlatform.mockReturnValue('web');
      localStorage.clear();
      openDatabase.mockClear();
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: { open: openDatabase },
      });

      // The real plugin, which falls back to localStorage in a browser.
      const real = jest.requireActual<
        typeof import('capacitor-secure-storage-plugin')
      >('capacitor-secure-storage-plugin').SecureStoragePlugin;
      plugin.get.mockImplementation((options) => real.get(options));
      plugin.set.mockImplementation((options) => real.set(options));
      plugin.remove.mockImplementation((options) => real.remove(options));
    });

    afterEach(() => Reflect.deleteProperty(globalThis, 'indexedDB'));

    it('rejects every call and writes nothing', async () => {
      const unavailable = SecureStorageUnavailableError;

      await expect(store.setRefreshToken('token')).rejects.toThrow(unavailable);
      await expect(store.getRefreshToken()).rejects.toThrow(unavailable);
      await expect(store.clearRefreshToken()).rejects.toThrow(unavailable);

      expect(plugin.set).not.toHaveBeenCalled();
      expect(plugin.get).not.toHaveBeenCalled();
      expect(plugin.remove).not.toHaveBeenCalled();
      expect(localStorage).toHaveLength(0);
      expect(openDatabase).not.toHaveBeenCalled();
    });
  });
});
