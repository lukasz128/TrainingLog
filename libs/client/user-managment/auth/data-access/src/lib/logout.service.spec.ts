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
  recordStates,
  settle,
  setupAuth,
  tokensOf,
} from '../mocks/auth.mocks';
import { LoginService } from './login.service';
import { LogoutService } from './logout.service';
import { SecureStorageError } from './secure-storage.error';

describe('LogoutService', () => {
  let service: LogoutService;
  let storage: FakeRefreshTokenStore;

  beforeEach(() => {
    localStorage.clear();
    storage = setupAuth();
    service = TestBed.inject(LogoutService);
  });

  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    expect(localStorage).toHaveLength(0);
  });

  const idle = { status: 'idle' };
  const pending = { status: 'pending' };
  const success = { status: 'success' };

  it('goes through pending and success back to idle', async () => {
    await logInAs('user');
    const states = recordStates(service.logout$);
    expect(states).toEqual([idle]);

    await logOut();
    expectRevoked('user-refresh');

    expect(states).toEqual([idle, pending, success, idle]);
    expect(recordStates(service.logout$)).toEqual([idle]);
  });

  it('ends the session at once and does not wait for the API', async () => {
    await logInAs('user');

    service.logout();
    expectNoSession();
    expect(storage.token).toBe('user-refresh');
    await settle();

    expect(storage.token).toBeNull();
    fail(expectRequest('logout'), 0);
    await settle();

    expect(recordStates(service.logout$)).toEqual([idle]);
    expectNoSession();
    expect(storage.setRefreshToken).toHaveBeenCalledTimes(1);
  });

  it('makes no request when no token is stored', async () => {
    expect(await logOut()).toEqual(success);

    expectNoSession();
  });

  it('reports a failed clear, but still revokes the token', async () => {
    await logInAs('user');
    const error = new SecureStorageError('clear');
    storage.failNextClear(error);

    expect(await logOut()).toEqual({ status: 'error', error });
    expectRevoked('user-refresh');
    expectNoSession();
    expect(recordStates(service.logout$)).toEqual([{ status: 'error', error }]);

    expect(await logOut()).toEqual(success);
    expectRevoked('user-refresh');
    expect(storage.token).toBeNull();
  });

  it('forgets an error after a new login', async () => {
    storage.failNextClear(new Error('locked'));
    await logOut();

    await logInAs('new');

    expect(recordStates(service.logout$)).toEqual([idle]);
  });

  it('still clears a token that cannot be read', async () => {
    await logInAs('user');
    storage.getRefreshToken.mockRejectedValueOnce(new Error('locked'));

    expect(await logOut()).toEqual(success);

    expect(storage.token).toBeNull();
    expectNoSession();
  });

  it('is not ignored while an earlier logout is still running', async () => {
    service.logout();
    // The storage is not cleared yet, and the user logs in again.
    TestBed.inject(LoginService).login(credentials);
    const login = expectRequest('login');
    service.logout();
    await settle();

    expect(login.cancelled).toBe(true);
    expect(storage.token).toBeNull();
    expectNoSession();
  });

  it('clears a login token that was being written at logout', async () => {
    const write = storage.deferWrite();
    TestBed.inject(LoginService).login(credentials);
    expectRequest('login').flush(tokensOf('stale'));

    const logout = logOut();
    write.finish();
    await logout;

    expectRevoked('stale-refresh');
    expect(storage.token).toBeNull();
    expectNoSession();
  });

  it('keeps the token of a login that directly follows a logout', async () => {
    await logInAs('old');

    await Promise.all([logOut(), logInAs('new')]);

    expectRevoked('old-refresh');
    expect(storage.token).toBe('new-refresh');
    expectAuthenticatedAs('new');
  });
});
