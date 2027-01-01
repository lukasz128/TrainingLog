import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { expect, jest } from '@jest/globals';
import { ENVIRONMENT_CONFIG } from 'common';
import { filter, firstValueFrom, Observable, skip, Subject } from 'rxjs';
import { AuthActionState } from '../lib/auth-action-state';
import { AuthSessionService } from '../lib/auth-session.service';
import { AuthTokens } from '../lib/auth.types';
import { LoginService } from '../lib/login.service';
import { LogoutService } from '../lib/logout.service';
import { RefreshService } from '../lib/refresh.service';
import {
  REFRESH_TOKEN_STORE,
  RefreshTokenStore,
} from '../lib/refresh-token-store';

export const credentials = {
  email: 'user@example.com',
  password: 'secret-password',
};

export const tokensOf = (name: string): AuthTokens => ({
  accessToken: `${name}-access`,
  accessTokenExpiresIn: 900,
  refreshToken: `${name}-refresh`,
  user: { id: name, email: `${name}@example.com` },
});

/** Runs its calls in order, like the real stores. */
export class FakeRefreshTokenStore implements RefreshTokenStore {
  token: string | null = null;

  private _writeGate: Promise<void> = Promise.resolve();
  private _last: Promise<unknown> = Promise.resolve();

  readonly getRefreshToken = jest.fn(() => this._run(async () => this.token));
  readonly setRefreshToken = jest.fn((token: string) =>
    this._run(async () => {
      await this._writeGate;
      this.token = token;
    }),
  );
  readonly clearRefreshToken = jest.fn(() =>
    this._run(async () => {
      this.token = null;
    }),
  );

  failNextClear(error: Error): void {
    this.clearRefreshToken.mockImplementationOnce(() =>
      this._run(() => Promise.reject(error)),
    );
  }

  /** Makes writes wait until `finish()` is called. */
  deferWrite(): { finish: () => void } {
    const gate = new Subject<void>();
    this._writeGate = firstValueFrom(gate);
    return { finish: () => gate.next() };
  }

  private _run<T>(action: () => Promise<T>): Promise<T> {
    const result = this._last.then(action);
    this._last = result.catch(() => undefined);
    return result;
  }
}

/** The real auth services with a fake API and a fake token store. */
export function setupAuth(): FakeRefreshTokenStore {
  const storage = new FakeRefreshTokenStore();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: REFRESH_TOKEN_STORE, useValue: storage },
      {
        provide: ENVIRONMENT_CONFIG,
        useValue: { production: false, backendMock: false, apiUrl: '/api' },
      },
    ],
  });
  return storage;
}

/** Lets all pending promise callbacks run. */
export const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

export function recordStates(
  state$: Observable<AuthActionState>,
): AuthActionState[] {
  const states: AuthActionState[] = [];
  state$.subscribe((state) => states.push(state));
  return states;
}

export function expectRequest(endpoint: string): TestRequest {
  return TestBed.inject(HttpTestingController).expectOne({
    method: 'POST',
    url: `/api/auth/${endpoint}`,
  });
}

/** For requests that are made only after the storage was read. */
export async function nextRequest(endpoint: string): Promise<TestRequest> {
  await settle();
  return expectRequest(endpoint);
}

/** Status `0` is a network error. */
export function fail(request: TestRequest, status: number): void {
  if (status === 0) request.error(new ProgressEvent('error'));
  else request.flush(null, { status, statusText: 'Error' });
}

export async function logInAs(name: string): Promise<void> {
  const service = TestBed.inject(LoginService);
  const ended = endOf(service.login$);
  service.login(credentials);
  expectRequest('login').flush(tokensOf(name));
  await ended;
}

/** Resolves with the state in which the logout ended. */
export function logOut(): Promise<AuthActionState> {
  const service = TestBed.inject(LogoutService);
  const ended = endOf(service.logout$);
  service.logout();
  return ended;
}

/** Refreshes like the interceptor will: resolves with the first result. */
export function refresh(): Promise<AuthActionState> {
  const service = TestBed.inject(RefreshService);
  service.refresh();
  return firstValueFrom(
    service.refresh$.pipe(filter(({ status }) => status !== 'pending')),
  );
}

export async function refreshError(): Promise<unknown> {
  const state = await refresh();
  if (state.status !== 'error') throw new Error('Expected an error');
  return state.error;
}

function endOf(state$: Observable<AuthActionState>): Promise<AuthActionState> {
  return firstValueFrom(
    state$.pipe(
      skip(1), // The current state.
      filter(({ status }) => status === 'success' || status === 'error'),
    ),
  );
}

export function expectRevoked(refreshToken: string): void {
  const request = expectRequest('logout');
  expect(request.request.body).toEqual({ refreshToken });
  request.flush(null);
}

export function expectAuthenticatedAs(name: string): void {
  const session = TestBed.inject(AuthSessionService);
  expect(session.status()).toBe('authenticated');
  expect(session.user()).toEqual(tokensOf(name).user);
  expect(session.accessToken).toBe(`${name}-access`);
}

export function expectNoSession(): void {
  const session = TestBed.inject(AuthSessionService);
  expect(session.status()).toBe('unauthenticated');
  expect(session.user()).toBeNull();
  expect(session.accessToken).toBeNull();
}
