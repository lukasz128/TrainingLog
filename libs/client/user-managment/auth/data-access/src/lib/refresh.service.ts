import { HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  catchError,
  defer,
  distinctUntilChanged,
  exhaustMap,
  Observable,
  of,
  shareReplay,
  startWith,
  Subject,
  switchMap,
  throwError,
} from 'rxjs';
import { AuthActionState, IDLE, PENDING, SUCCESS } from './auth-action-state';
import { AuthHttpService } from './auth-http.service';
import { AuthSessionService } from './auth-session.service';
import { InvalidSessionError, RetryableRefreshError } from './auth.errors';
import { AuthTokens } from './auth.types';

@Injectable({ providedIn: 'root' })
export class RefreshService {
  private readonly _http = inject(AuthHttpService);
  private readonly _session = inject(AuthSessionService);

  private readonly _refresh$ = new Subject<void>();

  readonly refresh$: Observable<AuthActionState> = this._session.replaced$.pipe(
    startWith(undefined),
    // A logout or an accepted login drops the running refresh and starts over.
    switchMap(() =>
      this._refresh$.pipe(
        // The API revokes the session when a refresh token is used twice.
        exhaustMap(() => this._process$()),
        startWith(IDLE),
      ),
    ),
    distinctUntilChanged(),
    takeUntilDestroyed(),
    shareReplay(1),
  );
  /**
   * Keeps the stream running when no view listens: stopping a refresh halfway
   * could lose a token that the API has already replaced.
   */
  private readonly _subscription = this.refresh$.subscribe();

  refresh(): void {
    this._refresh$.next();
  }

  private _process$(): Observable<AuthActionState> {
    return this._readToken$().pipe(
      switchMap((token) => this._requestTokens$(token)),
      switchMap((tokens) => this._session.update$(tokens)),
      switchMap(() => of(SUCCESS, IDLE)),
      catchError((error: unknown) =>
        of<AuthActionState>({ status: 'error', error }),
      ),
      startWith(PENDING),
    );
  }

  private _readToken$(): Observable<string> {
    return defer(() =>
      // Don't touch the storage without a session: it can hold a token that a
      // logout failed to clear, or one that a login is storing just now.
      this._session.status() === 'unauthenticated'
        ? throwError(() => new InvalidSessionError())
        : this._session.readStoredToken$(),
    ).pipe(
      switchMap((token) =>
        token === null
          ? this._session.fail$(new InvalidSessionError())
          : of(token),
      ),
    );
  }

  private _requestTokens$(refreshToken: string): Observable<AuthTokens> {
    return this._http.refresh$(refreshToken).pipe(
      catchError((error: unknown) => {
        const status =
          error instanceof HttpErrorResponse ? error.status : undefined;
        if (status === 401) {
          return this._session.fail$(new InvalidSessionError());
        }

        this._session.markUnchecked();
        return throwError(() => new RetryableRefreshError(status));
      }),
    );
  }
}
