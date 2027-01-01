import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { credentials } from '../mocks/auth.mocks';
import { AuthSessionService } from './auth-session.service';
import { AUTH_STORE, AuthStore } from './auth-store';
import { LoginService } from './login.service';
import { LogoutService } from './logout.service';
import { RefreshService } from './refresh.service';
import { RestoreSessionService } from './restore-session.service';

describe('AUTH_STORE', () => {
  const session = {
    user: signal(null),
    status: signal('unknown'),
    accessToken: 'token',
  };
  const loginService = { login: jest.fn(), login$: of() };
  const logoutService = { logout: jest.fn(), logout$: of() };
  const refreshService = { refresh: jest.fn(), refresh$: of() };
  const restoreService = {
    initialized: signal(false),
    restoreSession: jest.fn(),
  };
  let store: AuthStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthSessionService, useValue: session },
        { provide: LoginService, useValue: loginService },
        { provide: LogoutService, useValue: logoutService },
        { provide: RefreshService, useValue: refreshService },
        { provide: RestoreSessionService, useValue: restoreService },
      ],
    });
    store = TestBed.inject(AUTH_STORE);
  });

  it('exposes the state of the internal services', () => {
    expect(store.user).toBe(session.user);
    expect(store.status).toBe(session.status);
    expect(store.accessToken).toBe('token');
    expect(store.initialized).toBe(restoreService.initialized);
    expect(store.login$).toBe(loginService.login$);
    expect(store.logout$).toBe(logoutService.logout$);
    expect(store.refresh$).toBe(refreshService.refresh$);
  });

  it('passes calls on to the internal services', () => {
    store.login(credentials);
    store.logout();
    store.refresh();
    store.restoreSession();

    expect(loginService.login).toHaveBeenCalledWith(credentials);
    expect(logoutService.logout).toHaveBeenCalledTimes(1);
    expect(refreshService.refresh).toHaveBeenCalledTimes(1);
    expect(restoreService.restoreSession).toHaveBeenCalledTimes(1);
  });
});
