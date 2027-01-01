import { HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TimeoutError } from 'rxjs';
import {
  credentials,
  expectAuthenticatedAs,
  expectRequest,
  FakeRefreshTokenStore,
  logInAs,
  logOut,
  recordStates,
  settle,
  setupAuth,
  tokensOf,
} from '../mocks/auth.mocks';
import { AuthActionState } from './auth-action-state';
import { AuthSessionService } from './auth-session.service';
import { LoginService } from './login.service';
import { SecureStorageError } from './secure-storage.error';

const idle = { status: 'idle' };
const pending = { status: 'pending' };
const success = { status: 'success' };

describe('LoginService', () => {
  let service: LoginService;
  let session: AuthSessionService;
  let storage: FakeRefreshTokenStore;

  beforeEach(() => {
    storage = setupAuth();
    service = TestBed.inject(LoginService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('goes through pending and success back to idle', async () => {
    const states = recordStates(service.login$);
    expect(states).toEqual([idle]);

    service.login(credentials);
    expect(states).toEqual([idle, pending]);
    expectRequest('login').flush(tokensOf('user'));
    await settle();

    expect(states).toEqual([idle, pending, success, idle]);
    expect(session.status()).toBe('authenticated');
    expect(session.user()).toEqual(tokensOf('user').user);
    expect(session.accessToken).toBe('user-access');
  });

  it('stores the refresh token before it succeeds', async () => {
    const write = storage.deferWrite();
    const states = recordStates(service.login$);

    service.login(credentials);
    expectRequest('login').flush(tokensOf('user'));
    await settle();

    expect(storage.setRefreshToken).toHaveBeenCalledWith('user-refresh');
    expect(states).toEqual([idle, pending]);
    expect(session.accessToken).toBeNull();

    write.finish();
    await settle();
    expect(states).toEqual([idle, pending, success, idle]);
    expect(session.accessToken).toBe('user-access');
  });

  it('works when nobody listens, and shows no old success later', async () => {
    service.login(credentials);
    expectRequest('login').flush(tokensOf('user'));
    await settle();

    expect(session.status()).toBe('authenticated');
    expect(recordStates(service.login$)).toEqual([idle]);
  });

  it('shows a running login to a view that is opened later', () => {
    service.login(credentials);

    expect(recordStates(service.login$)).toEqual([pending]);
    expectRequest('login');
  });

  it('ignores a login from another view until the first one has ended', async () => {
    const states = recordStates(service.login$);
    service.login(credentials);
    service.login({ ...credentials, email: 'other@example.com' });

    const request = expectRequest('login');
    expect(request.request.body).toEqual(credentials);
    request.flush(tokensOf('user'));
    // The first login still has to store its token.
    service.login(credentials);
    await settle();

    expect(states).toEqual([idle, pending, success, idle]);
  });

  it('fails with the API error and keeps the current session', async () => {
    await logInAs('old');
    const states = recordStates(service.login$);

    service.login(credentials);
    expectRequest('login').flush(null, { status: 401, statusText: 'Error' });

    expect(session.accessToken).toBe('old-access');
    expect(storage.token).toBe('old-refresh');
    await expectFailedAndUsable(states, expect.any(HttpErrorResponse));
  });

  it('fails when the token cannot be stored, and revokes it', async () => {
    const error = new SecureStorageError('set');
    storage.setRefreshToken.mockRejectedValueOnce(error);
    const states = recordStates(service.login$);

    service.login(credentials);
    expectRequest('login').flush(tokensOf('user'));
    await settle();

    const revoke = expectRequest('logout');
    expect(revoke.request.body).toEqual({ refreshToken: 'user-refresh' });
    revoke.flush(null);
    expect(session.status()).toBe('unauthenticated');
    expect(session.accessToken).toBeNull();
    await expectFailedAndUsable(states, error);
  });

  it('fails when the API does not answer in time', async () => {
    jest.useFakeTimers();
    const states = recordStates(service.login$);
    service.login(credentials);
    const request = expectRequest('login');
    jest.advanceTimersByTime(14_999);
    expect(states).toEqual([idle, pending]);
    jest.advanceTimersByTime(1);
    jest.useRealTimers();

    expect(request.cancelled).toBe(true);
    await expectFailedAndUsable(states, expect.any(TimeoutError));
  });

  it('goes back to idle when a logout drops the login', async () => {
    const states = recordStates(service.login$);
    service.login(credentials);
    const request = expectRequest('login');

    await logOut();

    expect(request.cancelled).toBe(true);
    expect(states).toEqual([idle, pending, idle]);
    expect(session.status()).toBe('unauthenticated');

    await logInAs('next');
    expect(states).toEqual([idle, pending, idle, pending, success, idle]);
  });

  it('forgets an error after a logout', async () => {
    service.login(credentials);
    expectRequest('login').flush(null, { status: 401, statusText: 'Error' });

    await logOut();

    expect(recordStates(service.login$)).toEqual([idle]);
  });

  /** The login has ended with `error`, and the next one works. */
  async function expectFailedAndUsable(
    states: AuthActionState[],
    error: unknown,
  ): Promise<void> {
    const failed = { status: 'error', error };
    expect(states).toEqual([idle, pending, failed]);
    expect(recordStates(service.login$)).toEqual([failed]);

    await logInAs('next');
    expect(states).toEqual([idle, pending, failed, pending, success, idle]);
    expect(storage.token).toBe('next-refresh');
    expectAuthenticatedAs('next');
  }
});
