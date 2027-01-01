import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { ENVIRONMENT_CONFIG } from 'common';
import { InMemoryRefreshTokenStore } from './in-memory-refresh-token-store';
import { REFRESH_TOKEN_STORE, RefreshTokenStore } from './refresh-token-store';
import { SecureStorageUnavailableError } from './secure-storage.error';
import { SecureTokenStorageService } from './secure-token-storage.service';

function setup(production: boolean, platform: string): RefreshTokenStore {
  jest.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
  TestBed.configureTestingModule({
    providers: [
      {
        provide: ENVIRONMENT_CONFIG,
        useValue: { production, backendMock: false, apiUrl: '/api' },
      },
    ],
  });
  return TestBed.inject(REFRESH_TOKEN_STORE);
}

describe('REFRESH_TOKEN_STORE', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses the in-memory store for development in a browser', () => {
    expect(setup(false, 'web')).toBeInstanceOf(InMemoryRefreshTokenStore);
  });

  it.each([
    [true, 'web'],
    [true, 'ios'],
    [true, 'android'],
    [false, 'ios'],
    [false, 'android'],
  ])(
    'uses the secure storage with production: %s on %s',
    (production, platform) => {
      expect(setup(production, platform)).toBe(
        TestBed.inject(SecureTokenStorageService),
      );
    },
  );

  it('still rejects in a browser with a production build', async () => {
    await expect(setup(true, 'web').setRefreshToken('token')).rejects.toThrow(
      SecureStorageUnavailableError,
    );
  });
});

describe('InMemoryRefreshTokenStore', () => {
  it('runs overlapping calls in order', async () => {
    const store = new InMemoryRefreshTokenStore();

    const [, first, , second] = await Promise.all([
      store.setRefreshToken('token'),
      store.getRefreshToken(),
      store.clearRefreshToken(),
      store.getRefreshToken(),
    ]);

    expect(first).toBe('token');
    expect(second).toBeNull();
  });

  it('stores, replaces and clears the token, only in memory', async () => {
    localStorage.clear();
    const store = new InMemoryRefreshTokenStore();
    expect(await store.getRefreshToken()).toBeNull();

    await store.setRefreshToken('first');
    await store.setRefreshToken('second');
    expect(await store.getRefreshToken()).toBe('second');
    expect(localStorage).toHaveLength(0);
    expect(await new InMemoryRefreshTokenStore().getRefreshToken()).toBeNull();

    await store.clearRefreshToken();
    expect(await store.getRefreshToken()).toBeNull();
  });
});
