import {
  HttpClient,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AUTH_STORE } from './auth-store';
import { authInterceptor } from './auth.interceptor';

describe('authInterceptor', () => {
  it.each([
    [null, null],
    ['access-token', 'Bearer access-token'],
  ])('with the access token %s sends %s', (accessToken, header) => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: AUTH_STORE, useValue: { accessToken } },
      ],
    });

    TestBed.inject(HttpClient).get('/api/data').subscribe();

    const { request } = TestBed.inject(HttpTestingController).expectOne(
      '/api/data',
    );
    expect(request.headers.get('authorization')).toBe(header);
  });
});
