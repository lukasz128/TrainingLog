import { inject, Injectable } from '@angular/core';
import { AuthSessionService } from './auth-session.service';
import type { AuthStore } from './auth-store';
import { LoginCredentials } from './auth.types';
import { LoginService } from './login.service';
import { LogoutService } from './logout.service';
import { RefreshService } from './refresh.service';
import { RestoreSessionService } from './restore-session.service';

/** Facade over the internal auth services. Keep it free of logic. */
@Injectable({ providedIn: 'root' })
export class AuthStoreService implements AuthStore {
  private readonly _session = inject(AuthSessionService);
  private readonly _login = inject(LoginService);
  private readonly _logout = inject(LogoutService);
  private readonly _refresh = inject(RefreshService);
  private readonly _restore = inject(RestoreSessionService);

  readonly user = this._session.user;
  readonly status = this._session.status;
  readonly initialized = this._restore.initialized;
  readonly login$ = this._login.login$;
  readonly logout$ = this._logout.logout$;
  readonly refresh$ = this._refresh.refresh$;

  get accessToken(): string | null {
    return this._session.accessToken;
  }

  login(credentials: LoginCredentials): void {
    this._login.login(credentials);
  }

  logout(): void {
    this._logout.logout();
  }

  refresh(): void {
    this._refresh.refresh();
  }

  restoreSession(): void {
    this._restore.restoreSession();
  }
}
