import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  expectAuthenticatedAs,
  expectNoSession,
  expectRevoked,
  fail,
  FakeRefreshTokenStore,
  logInAs,
  logOut,
  nextRequest,
  refresh,
  settle,
  setupAuth,
  tokensOf,
} from '../mocks/auth.mocks';
import { AuthSessionService } from './auth-session.service';
import { RestoreSessionService } from './restore-session.service';
import { SecureStorageError } from './secure-storage.error';

describe('RestoreSessionService', () => {
  let service: RestoreSessionService;
  let session: AuthSessionService;
  let storage: FakeRefreshTokenStore;

  beforeEach(() => {
    localStorage.clear();
    storage = setupAuth();
    service = TestBed.inject(RestoreSessionService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    expect(localStorage).toHaveLength(0);
  });

  it('restores the stored session without loading the user', async () => {
    storage.token = 'old-refresh';
    service.restoreSession();
    (await nextRequest('refresh')).flush(tokensOf('new'));
    expect(service.initialized()).toBe(false);

    await settle();

    expect(service.initialized()).toBe(true);
    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');
  });

  it('runs once', async () => {
    storage.token = 'old-refresh';
    service.restoreSession();
    service.restoreSession();
    (await nextRequest('refresh')).flush(tokensOf('new'));
    await settle();
    service.restoreSession();
    await settle();

    expect(storage.getRefreshToken).toHaveBeenCalledTimes(1);
  });

  it('is unauthenticated when no token is stored', async () => {
    service.restoreSession();
    await settle();

    expect(service.initialized()).toBe(true);
    expectNoSession();
  });

  it('is unauthenticated and clears the token on 401', async () => {
    storage.token = 'old-refresh';
    service.restoreSession();
    fail(await nextRequest('refresh'), 401);
    await settle();

    expect(service.initialized()).toBe(true);
    expect(storage.token).toBeNull();
    expectNoSession();
  });

  it.each([0, 503])(
    'is offline on status %s and can be retried',
    async (status) => {
      storage.token = 'old-refresh';
      service.restoreSession();
      fail(await nextRequest('refresh'), status);
      await settle();

      expect(service.initialized()).toBe(true);
      expect(session.status()).toBe('offline');
      expect(storage.token).toBe('old-refresh');

      const retry = refresh();
      (await nextRequest('refresh')).flush(tokensOf('new'));
      await retry;
      expectAuthenticatedAs('new');
    },
  );

  it('is unauthenticated when the storage fails, but keeps the token', async () => {
    storage.token = 'old-refresh';
    storage.getRefreshToken.mockRejectedValue(new SecureStorageError('get'));

    service.restoreSession();
    await settle();

    expect(service.initialized()).toBe(true);
    expect(storage.token).toBe('old-refresh');
    expectNoSession();
  });

  it('does not refresh after a login', async () => {
    await logInAs('user');

    service.restoreSession();
    await settle();

    expect(service.initialized()).toBe(true);
    expectAuthenticatedAs('user');
  });

  it('finishes when a logout happens meanwhile', async () => {
    storage.token = 'old-refresh';
    service.restoreSession();
    await nextRequest('refresh');
    await logOut();
    expectRevoked('old-refresh');
    await settle();

    expect(service.initialized()).toBe(true);
    expect(storage.token).toBeNull();
    expectNoSession();
  });
});
