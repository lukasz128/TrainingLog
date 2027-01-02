import {
  HttpClient,
  HttpContext,
  HttpContextToken,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ENVIRONMENT_CONFIG } from 'common';
import { Observable } from 'rxjs';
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
  refresh,
  settle,
  setupAuth,
  tokensOf,
} from '../mocks/auth.mocks';
import { AUTH_STORE } from './auth-store';
import { RetryableRefreshError } from './auth.errors';
import { authInterceptor } from './auth.interceptor';
import { LoginService } from './login.service';
import { SecureStorageError } from './secure-storage.error';

const provideInterceptor = () => [
  provideHttpClient(withInterceptors([authInterceptor])),
  provideHttpClientTesting(),
];

/** Sends a request and records how it ends. */
function send(request$: Observable<unknown>) {
  const result: { value?: unknown; error?: unknown } = {};
  request$.subscribe({
    next: (value) => (result.value = value),
    error: (error: unknown) => (result.error = error),
  });
  return result;
}

const get = (url = '/api/data', options = {}) =>
  send(TestBed.inject(HttpClient).get(url, options));

const expectOne = (url = '/api/data'): TestRequest =>
  TestBed.inject(HttpTestingController).expectOne(url);

/** What a refresh returns: new tokens for the same user. */
const rotatedTokens = { ...tokensOf('rotated'), user: tokensOf('old').user };

async function rotate(): Promise<void> {
  (await nextRequest('refresh')).flush(rotatedTokens);
  await settle();
}

const authorizationOf = ({ request }: TestRequest) =>
  request.headers.get('Authorization');

describe('authInterceptor', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  describe('with a mocked session and an absolute API URL', () => {
    const apiUrl = 'https://api.example.com/api';
    const refreshSession = jest.fn();

    function setup(accessToken: string | null): void {
      refreshSession.mockReset();
      TestBed.configureTestingModule({
        providers: [
          provideInterceptor(),
          { provide: ENVIRONMENT_CONFIG, useValue: { apiUrl } },
          {
            provide: AUTH_STORE,
            useValue: {
              accessToken,
              user: () => null,
              refresh: refreshSession,
            },
          },
        ],
      });
    }

    it.each([`${apiUrl}/data`, `${apiUrl}/auth/me`])(
      'sends the token to %s',
      (url) => {
        setup('token');
        get(url);
        expect(authorizationOf(expectOne(url))).toBe('Bearer token');
      },
    );

    it('sends no header without a token', () => {
      setup(null);
      get(`${apiUrl}/data`);
      expect(authorizationOf(expectOne(`${apiUrl}/data`))).toBeNull();
    });

    it.each([
      'https://example.com/data',
      'https://api.example.com.evil.com/api/data',
      '/api/data',
      `${apiUrl}/auth/login`,
      `${apiUrl}/auth/register`,
      `${apiUrl}/auth/refresh`,
      `${apiUrl}/auth/logout`,
      `${apiUrl}/auth/logout?a=b`,
    ])('leaves %s alone, also after a 401', (url) => {
      setup('token');
      const result = get(url);
      const request = expectOne(url);
      expect(authorizationOf(request)).toBeNull();

      fail(request, 401);

      expect(result.error).toMatchObject({ status: 401 });
      expect(refreshSession).not.toHaveBeenCalled();
    });
  });

  describe('with the real session', () => {
    let storage: FakeRefreshTokenStore;
    let navigate: jest.SpyInstance;

    beforeEach(() => {
      storage = setupAuth();
      TestBed.configureTestingModule({ providers: [provideInterceptor()] });
      navigate = jest
        .spyOn(TestBed.inject(Router), 'navigateByUrl')
        .mockResolvedValue(true);
    });

    it('refreshes after a 401 and repeats the request', async () => {
      await logInAs('old');
      const body = { name: 'Push' };
      const result = send(TestBed.inject(HttpClient).post('/api/data', body));
      const request = expectOne();
      expect(authorizationOf(request)).toBe('Bearer old-access');
      fail(request, 401);
      await rotate();

      const retried = expectOne();
      expect(authorizationOf(retried)).toBe('Bearer rotated-access');
      expect(retried.request.method).toBe('POST');
      expect(retried.request.body).toEqual(body);
      retried.flush('data');

      expect(result).toEqual({ value: 'data' });
      expect(navigate).not.toHaveBeenCalled();
    });

    it('also refreshes for /auth/me', async () => {
      await logInAs('old');
      const result = get('/api/auth/me');
      fail(expectOne('/api/auth/me'), 401);
      await rotate();

      expectOne('/api/auth/me').flush('me');
      expect(result).toEqual({ value: 'me' });
    });

    it('shares one refresh between concurrent requests', async () => {
      await logInAs('old');
      const urls = ['/api/a', '/api/b', '/api/c'];
      const results = urls.map((url) => get(url));
      const [a, b, c] = urls.map((url) => expectOne(url));
      fail(a, 401);
      fail(b, 401);
      const request = await nextRequest('refresh');
      fail(c, 401);
      await settle();
      request.flush(rotatedTokens);
      await settle();

      for (const url of urls) {
        const retried = expectOne(url);
        expect(authorizationOf(retried)).toBe('Bearer rotated-access');
        retried.flush(url);
      }
      expect(results).toEqual(urls.map((value) => ({ value })));
    });

    it('does not refresh again for a 401 that arrives late', async () => {
      await logInAs('old');
      const result = get();
      const late = expectOne();
      const refreshed = refresh();
      await rotate();
      await refreshed;

      fail(late, 401);
      await settle();

      const retried = expectOne();
      expect(authorizationOf(retried)).toBe('Bearer rotated-access');
      retried.flush('data');
      expect(result).toEqual({ value: 'data' });
    });

    it('repeats a request only once', async () => {
      await logInAs('old');
      const result = get();
      fail(expectOne(), 401);
      await rotate();
      fail(expectOne(), 401);
      await settle();

      expect(result.error).toMatchObject({ status: 401, url: '/api/data' });
      expect(TestBed.inject(AUTH_STORE).accessToken).toBe('rotated-access');
    });

    it('keeps the context of the caller, which can be used again', async () => {
      await logInAs('old');
      const token = new HttpContextToken(() => 'default');
      const context = new HttpContext().set(token, 'custom');
      get('/api/data', { context });
      fail(expectOne(), 401);
      await rotate();

      const retried = expectOne();
      expect(retried.request.context.get(token)).toBe('custom');
      retried.flush(null);

      const result = get('/api/data', { context });
      fail(expectOne(), 401);
      await rotate();
      expectOne().flush('data');
      expect(result).toEqual({ value: 'data' });
    });

    it.each([403, 0, 500])('does not refresh on status %s', async (status) => {
      await logInAs('old');
      const result = get();
      fail(expectOne(), status);
      await settle();

      expect(result.error).toMatchObject({ status });
      expectAuthenticatedAs('old');
    });

    it('restores a stored session for a request sent without a token', async () => {
      storage.token = 'old-refresh';
      const result = get();
      fail(expectOne(), 401);
      await rotate();

      const retried = expectOne();
      expect(authorizationOf(retried)).toBe('Bearer rotated-access');
      retried.flush('data');
      expect(result).toEqual({ value: 'data' });
    });

    it('goes to /auth and returns the 401 when the session is invalid', async () => {
      await logInAs('old');
      const result = get();
      fail(expectOne(), 401);
      fail(await nextRequest('refresh'), 401);
      await settle();

      expect(result.error).toMatchObject({ status: 401, url: '/api/data' });
      expect(navigate).toHaveBeenCalledWith('/auth');
      expect(storage.token).toBeNull();
      expectNoSession();
    });

    it.each([0, 503])(
      'keeps the session when the refresh fails with %s',
      async (status) => {
        await logInAs('old');
        const result = get();
        fail(expectOne(), 401);
        fail(await nextRequest('refresh'), status);
        await settle();

        expect(result.error).toBeInstanceOf(RetryableRefreshError);
        expect(result.error).toMatchObject({ status });
        expect(navigate).not.toHaveBeenCalled();
        expect(storage.token).toBe('old-refresh');
        expectAuthenticatedAs('old');
      },
    );

    it('passes on a storage error', async () => {
      await logInAs('old');
      storage.getRefreshToken.mockRejectedValueOnce(new Error('locked'));
      const result = get();
      fail(expectOne(), 401);
      await settle();

      expect(result.error).toBeInstanceOf(SecureStorageError);
      expect(navigate).not.toHaveBeenCalled();
      expectAuthenticatedAs('old');
    });

    it('does not repeat a request after a logout during the refresh', async () => {
      await logInAs('old');
      const result = get();
      fail(expectOne(), 401);
      const request = await nextRequest('refresh');

      await logOut();

      expectRevoked('old-refresh');
      expect(request.cancelled).toBe(true);
      expect(result.error).toMatchObject({ status: 401, url: '/api/data' });
      expect(navigate).not.toHaveBeenCalled();
    });

    it('does not repeat a request after a login during the refresh', async () => {
      await logInAs('old');
      const result = get();
      fail(expectOne(), 401);
      await nextRequest('refresh');

      await logInAs('other');

      expect(result.error).toMatchObject({ status: 401, url: '/api/data' });
      expectAuthenticatedAs('other');
    });

    it('does not repeat a request of a previous user', async () => {
      await logInAs('old');
      const result = get();
      const late = expectOne();
      await logInAs('other');

      fail(late, 401);
      await settle();

      expect(result.error).toMatchObject({ status: 401, url: '/api/data' });
      expectAuthenticatedAs('other');
    });

    it('does not repeat a request when the refresh is for a user who is just logging in', async () => {
      await logInAs('old');
      const result = get();
      const late = expectOne();
      const write = storage.deferWrite();
      TestBed.inject(LoginService).login(credentials);
      expectRequest('login').flush(tokensOf('other'));

      // The store still has the old user.
      fail(late, 401);
      write.finish();
      (await nextRequest('refresh')).flush(tokensOf('other'));
      await settle();

      expect(result.error).toMatchObject({ status: 401, url: '/api/data' });
      expectAuthenticatedAs('other');
    });
  });
});
