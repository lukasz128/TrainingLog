import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { ENVIRONMENT_CONFIG } from 'common';
import { Observable } from 'rxjs';
import {
  AuthTokens,
  LoginCredentials,
  RegisterCredentials,
  UserProfile,
} from './auth.types';

/**
 * Bodies are built field by field because the API answers `400` to unknown
 * properties, and callers may pass a whole form value.
 */
@Injectable({ providedIn: 'root' })
export class AuthHttpService {
  private readonly _http = inject(HttpClient);
  private readonly _authUrl = `${inject(ENVIRONMENT_CONFIG).apiUrl}/auth`;

  login$({ email, password }: LoginCredentials): Observable<AuthTokens> {
    return this._http.post<AuthTokens>(`${this._authUrl}/login`, {
      email,
      password,
    });
  }

  register$({ email, password }: RegisterCredentials): Observable<void> {
    return this._http.post<void>(`${this._authUrl}/register`, {
      email,
      password,
    });
  }

  /** The refresh token works once: store the returned one before using it. */
  refresh$(refreshToken: string): Observable<AuthTokens> {
    return this._http.post<AuthTokens>(`${this._authUrl}/refresh`, {
      refreshToken,
    });
  }

  /** Succeeds also for unknown, expired or already revoked tokens. */
  logout$(refreshToken: string): Observable<void> {
    return this._http.post<void>(`${this._authUrl}/logout`, { refreshToken });
  }

  /** Needs a valid access token. */
  me$(): Observable<UserProfile> {
    return this._http.get<UserProfile>(`${this._authUrl}/me`);
  }
}
