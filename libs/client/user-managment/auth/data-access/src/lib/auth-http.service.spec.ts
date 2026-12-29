import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ENVIRONMENT_CONFIG } from 'common';
import { firstValueFrom } from 'rxjs';
import { AuthHttpService } from './auth-http.service';
import { AuthTokens } from './auth.types';

const tokens: AuthTokens = {
  accessToken: 'access-token',
  accessTokenExpiresIn: 900,
  refreshToken: 'new-refresh-token',
  user: { id: 'user-1', email: 'user@example.com' },
};
const credentials = { email: 'user@example.com', password: 'secret-password' };

describe('AuthHttpService', () => {
  let service: AuthHttpService;
  let http: HttpTestingController;

  function setup(apiUrl: string): void {
    TestBed.configureTestingModule({
      providers: [
        AuthHttpService,
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: ENVIRONMENT_CONFIG,
          useValue: { production: false, backendMock: false, apiUrl },
        },
      ],
    });
    service = TestBed.inject(AuthHttpService);
    http = TestBed.inject(HttpTestingController);
  }

  afterEach(() => http.verify());

  describe.each(['/api', 'https://api.example.com/api'])(
    'with the API at %s',
    (apiUrl) => {
      beforeEach(() => setup(apiUrl));

      it('logs in', async () => {
        const result = firstValueFrom(service.login$(credentials));

        const { request, flush } = expectOne('POST', `${apiUrl}/auth/login`);
        expect(request.body).toEqual(credentials);
        flush(tokens);
        await expect(result).resolves.toEqual(tokens);
      });

      it('registers', async () => {
        const result = firstValueFrom(service.register$(credentials));

        const { request, flush } = expectOne('POST', `${apiUrl}/auth/register`);
        expect(request.body).toEqual(credentials);
        flush(null);
        await expect(result).resolves.toBeNull();
      });

      it('refreshes the token pair', async () => {
        const result = firstValueFrom(service.refresh$('old-refresh-token'));

        const { request, flush } = expectOne('POST', `${apiUrl}/auth/refresh`);
        expect(request.body).toEqual({ refreshToken: 'old-refresh-token' });
        flush(tokens);
        await expect(result).resolves.toEqual(tokens);
      });

      it('logs out', async () => {
        const result = firstValueFrom(service.logout$('old-refresh-token'));

        const { request, flush } = expectOne('POST', `${apiUrl}/auth/logout`);
        expect(request.body).toEqual({ refreshToken: 'old-refresh-token' });
        flush(null);
        await expect(result).resolves.toBeNull();
      });

      it('loads the current user', async () => {
        const result = firstValueFrom(service.me$());

        const { request, flush } = expectOne('GET', `${apiUrl}/auth/me`);
        expect(request.body).toBeNull();
        flush(tokens.user);
        await expect(result).resolves.toEqual(tokens.user);
      });
    },
  );

  it('sends only the fields the API accepts', () => {
    setup('/api');
    const formValue = { ...credentials, repeatPassword: 'secret-password' };

    service.login$(formValue).subscribe();
    service.register$(formValue).subscribe();

    expect(expectOne('POST', '/api/auth/login').request.body).toEqual(
      credentials,
    );
    expect(expectOne('POST', '/api/auth/register').request.body).toEqual(
      credentials,
    );
  });

  it('passes HTTP errors on to the caller', async () => {
    setup('/api');
    const result = firstValueFrom(service.refresh$('old-refresh-token'));

    http
      .expectOne('/api/auth/refresh')
      .flush(null, { status: 401, statusText: 'Unauthorized' });

    const error = await result.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect(error).toMatchObject({ status: 401 });
  });

  function expectOne(method: string, url: string) {
    const testRequest = http.expectOne({ method, url });
    return {
      request: testRequest.request,
      flush: (body: object | null) => testRequest.flush(body),
    };
  }
});
