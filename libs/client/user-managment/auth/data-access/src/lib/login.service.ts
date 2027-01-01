import { inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  catchError,
  distinctUntilChanged,
  exhaustMap,
  Observable,
  of,
  shareReplay,
  startWith,
  Subject,
  switchMap,
  timeout,
} from 'rxjs';
import { AuthActionState, IDLE, PENDING, SUCCESS } from './auth-action-state';
import { AuthHttpService } from './auth-http.service';
import { AuthSessionService } from './auth-session.service';
import { LoginCredentials } from './auth.types';

/** Without it, a hanging request would block every later login. */
const LOGIN_TIMEOUT_MS = 15_000;

@Injectable({ providedIn: 'root' })
export class LoginService {
  private readonly _http = inject(AuthHttpService);
  private readonly _session = inject(AuthSessionService);

  private readonly _credentials$ = new Subject<LoginCredentials>();

  readonly login$: Observable<AuthActionState> = this._session.ended$.pipe(
    startWith(undefined),
    // A logout drops the running login and starts over.
    switchMap(() =>
      this._credentials$.pipe(
        exhaustMap((credentials) => this._process$(credentials)),
        startWith(IDLE),
      ),
    ),
    distinctUntilChanged(),
    takeUntilDestroyed(),
    shareReplay(1),
  );
  /** Keeps the stream running when no view listens. */
  private readonly _subscription = this.login$.subscribe();

  login(credentials: LoginCredentials): void {
    this._credentials$.next(credentials);
  }

  private _process$(
    credentials: LoginCredentials,
  ): Observable<AuthActionState> {
    return this._http.login$(credentials).pipe(
      timeout(LOGIN_TIMEOUT_MS),
      switchMap((tokens) => this._session.start$(tokens)),
      switchMap(() => of(SUCCESS, IDLE)),
      catchError((error: unknown) =>
        of<AuthActionState>({ status: 'error', error }),
      ),
      startWith(PENDING),
    );
  }
}
