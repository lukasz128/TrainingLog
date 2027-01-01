import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  credentials,
  expectAuthenticatedAs,
  expectNoSession,
  expectRequest,
  expectRevoked,
  fail,
  FakeRefreshTokenStore,
  logInAs,
  logOut,
  nextRequest,
  recordStates,
  refresh,
  refreshError,
  settle,
  setupAuth,
  tokensOf,
} from '../mocks/auth.mocks';
import { AuthSessionService } from './auth-session.service';
import { InvalidSessionError, RetryableRefreshError } from './auth.errors';
import { LoginService } from './login.service';
import { RefreshService } from './refresh.service';
import { SecureStorageError } from './secure-storage.error';

describe('RefreshService', () => {
  let service: RefreshService;
  let session: AuthSessionService;
  let storage: FakeRefreshTokenStore;

  beforeEach(() => {
    localStorage.clear();
    storage = setupAuth();
    service = TestBed.inject(RefreshService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    expect(localStorage).toHaveLength(0);
  });

  it('stores the rotated token before it uses the session', async () => {
    storage.token = 'old-refresh';
    const write = storage.deferWrite();
    const refreshed = refresh();
    const request = await nextRequest('refresh');
    expect(request.request.body).toEqual({ refreshToken: 'old-refresh' });
    request.flush(tokensOf('new'));
    await settle();

    expect(session.accessToken).toBeNull();

    write.finish();
    await refreshed;

    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');
  });

  it('makes one request for concurrent callers', async () => {
    storage.token = 'old-refresh';
    const calls = [refresh(), refresh()];
    const request = await nextRequest('refresh');
    calls.push(refresh());
    request.flush(tokensOf('new'));

    expect(await Promise.all(calls)).toEqual([
      { status: 'success' },
      { status: 'success' },
      { status: 'success' },
    ]);

    expect(storage.setRefreshToken).toHaveBeenCalledTimes(1);

    const later = refresh();
    (await nextRequest('refresh')).flush(tokensOf('later'));
    await later;
    expectAuthenticatedAs('later');
  });

  it('finishes when nobody listens', async () => {
    await logInAs('old');
    service.refresh();
    (await nextRequest('refresh')).flush(tokensOf('new'));
    await settle();

    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');
  });

  it('goes through pending and success back to idle', async () => {
    await logInAs('old');
    const states = recordStates(service.refresh$);

    service.refresh();
    expect(states).toEqual([{ status: 'idle' }, { status: 'pending' }]);
    (await nextRequest('refresh')).flush(tokensOf('new'));
    await settle();

    expect(states).toEqual([
      { status: 'idle' },
      { status: 'pending' },
      { status: 'success' },
      { status: 'idle' },
    ]);
  });

  it('has replaced an old error when refresh() returns', async () => {
    await logInAs('old');
    const failed = refreshError();
    fail(await nextRequest('refresh'), 503);
    await failed;
    expect(recordStates(service.refresh$)).toMatchObject([{ status: 'error' }]);

    service.refresh();
    expect(recordStates(service.refresh$)).toEqual([{ status: 'pending' }]);

    (await nextRequest('refresh')).flush(tokensOf('new'));
    await settle();
  });

  it('has failed when refresh() returns without a session', async () => {
    await logOut();

    service.refresh();

    expect(recordStates(service.refresh$)).toEqual([
      { status: 'error', error: expect.any(InvalidSessionError) },
    ]);
  });

  it('forgets an error after a new login', async () => {
    await refreshError();

    await logInAs('new');

    expect(recordStates(service.refresh$)).toEqual([{ status: 'idle' }]);
  });

  it('can be retried after a failure', async () => {
    await logInAs('old');
    const error = refreshError();
    fail(await nextRequest('refresh'), 503);
    await error;

    const retry = refresh();
    (await nextRequest('refresh')).flush(tokensOf('new'));
    await retry;

    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');
  });

  it('ends the session when no token is stored', async () => {
    expect(await refreshError()).toBeInstanceOf(InvalidSessionError);
    expectNoSession();
  });

  it('ends the session and clears the token on 401', async () => {
    await logInAs('old');

    const error = refreshError();
    fail(await nextRequest('refresh'), 401);

    expect(await error).toBeInstanceOf(InvalidSessionError);
    expect(storage.token).toBeNull();
    expectNoSession();
  });

  it.each([0, 400, 429, 500, 503])(
    'keeps the token and the user on status %s',
    async (status) => {
      await logInAs('old');

      const error = refreshError();
      fail(await nextRequest('refresh'), status);

      expect(await error).toBeInstanceOf(RetryableRefreshError);
      expect(await error).toMatchObject({ status });
      expect(storage.token).toBe('old-refresh');
      expectAuthenticatedAs('old');
    },
  );

  it('keeps the session when the stored token cannot be read', async () => {
    await logInAs('old');
    storage.getRefreshToken.mockRejectedValueOnce(new Error('locked'));

    const error = await refreshError();

    expect(error).toBeInstanceOf(SecureStorageError);
    expect(error).toMatchObject({ operation: 'get' });
    expect(storage.token).toBe('old-refresh');
    expectAuthenticatedAs('old');
  });

  it.each([false, true])(
    'ends the session when the rotated token cannot be stored (clearing fails too: %s)',
    async (clearFails) => {
      await logInAs('old');
      storage.setRefreshToken.mockRejectedValueOnce(new Error('disk full'));
      if (clearFails) {
        storage.failNextClear(new Error('locked'));
      }

      const error = refreshError();
      (await nextRequest('refresh')).flush(tokensOf('new'));

      expect(await error).toBeInstanceOf(SecureStorageError);
      expect(await error).toMatchObject({ operation: 'set' });
      expect(String(await error)).not.toContain('new-refresh');
      expectRevoked('new-refresh');
      expect(storage.token).toBe(clearFails ? 'old-refresh' : null);
      expectNoSession();
    },
  );

  it('drops a refresh at logout', async () => {
    await logInAs('old');
    const refreshed = refresh();
    const request = await nextRequest('refresh');

    await logOut();

    expect(await refreshed).toEqual({ status: 'idle' });
    expect(request.cancelled).toBe(true);
    // The API revokes the whole session, so also a token it has just rotated.
    expectRevoked('old-refresh');
    expect(storage.token).toBeNull();
    expectNoSession();
  });

  it('clears a rotated token that was being written at logout', async () => {
    await logInAs('old');
    const write = storage.deferWrite();
    const refreshed = refresh();
    (await nextRequest('refresh')).flush(tokensOf('stale'));
    await settle();

    const logout = logOut();
    write.finish();
    await logout;

    expect(await refreshed).toEqual({ status: 'idle' });
    expectRevoked('stale-refresh');
    expect(storage.token).toBeNull();
    expectNoSession();
  });

  it('keeps a refresh while a login may still fail', async () => {
    await logInAs('old');
    const refreshed = refresh();
    const refreshRequest = await nextRequest('refresh');
    TestBed.inject(LoginService).login(credentials);

    refreshRequest.flush(tokensOf('rotated'));
    await refreshed;
    fail(expectRequest('login'), 401);

    expect(storage.token).toBe('rotated-refresh');
    expectAuthenticatedAs('rotated');
  });

  it('drops a refresh when a login is answered, and then starts a new one', async () => {
    await logInAs('old');
    const stale = refresh();
    const staleRequest = await nextRequest('refresh');

    await logInAs('new');

    expect(await stale).toEqual({ status: 'idle' });
    expect(staleRequest.cancelled).toBe(true);
    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');

    const refreshed = refresh();
    const request = await nextRequest('refresh');
    expect(request.request.body).toEqual({ refreshToken: 'new-refresh' });
    request.flush(tokensOf('newer'));
    await refreshed;
    expectAuthenticatedAs('newer');
  });

  it('replaces a rotated token that was being written at login', async () => {
    await logInAs('old');
    const write = storage.deferWrite();
    const stale = refresh();
    (await nextRequest('refresh')).flush(tokensOf('stale'));
    await settle();

    const login = logInAs('new');
    write.finish();
    await login;

    expect(await stale).toEqual({ status: 'idle' });
    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');
  });

  it('does not let a refresh clear a token that a login is storing', async () => {
    await logOut();
    const write = storage.deferWrite();
    const login = logInAs('new');

    expect(await refreshError()).toBeInstanceOf(InvalidSessionError);
    write.finish();
    await login;

    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');
  });
});
