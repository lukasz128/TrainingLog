import { inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  catchError,
  distinctUntilChanged,
  forkJoin,
  map,
  merge,
  mergeMap,
  Observable,
  of,
  shareReplay,
  startWith,
  Subject,
  switchMap,
  tap,
} from 'rxjs';
import { AuthActionState, IDLE, PENDING, SUCCESS } from './auth-action-state';
import { AuthSessionService } from './auth-session.service';

@Injectable({ providedIn: 'root' })
export class LogoutService {
  private readonly _session = inject(AuthSessionService);

  private readonly _logout$ = new Subject<void>();

  readonly logout$: Observable<AuthActionState> = merge(
    // Not `exhaustMap`: an ignored logout could let a login through that was
    // started while an earlier logout was still clearing the storage.
    this._logout$.pipe(mergeMap(() => this._process$())),
    // A new session makes the error of an old logout obsolete.
    this._session.started$.pipe(map(() => IDLE)),
  ).pipe(
    startWith(IDLE),
    distinctUntilChanged(),
    takeUntilDestroyed(),
    shareReplay(1),
  );
  /** Keeps the stream running when no view listens. */
  private readonly _subscription = this.logout$.subscribe();

  logout(): void {
    this._logout$.next();
  }

  private _process$(): Observable<AuthActionState> {
    this._session.end();

    const revoke$ = this._session.readStoredToken$().pipe(
      tap((token) => {
        if (token !== null) this._session.revoke(token);
      }),
      catchError(() => of(null)),
    );

    // Both start now, so that the clear comes before a next login's write.
    return forkJoin([revoke$, this._session.clearStoredToken$()]).pipe(
      switchMap(() => of(SUCCESS, IDLE)),
      catchError((error: unknown) =>
        of<AuthActionState>({ status: 'error', error }),
      ),
      startWith(PENDING),
    );
  }
}
