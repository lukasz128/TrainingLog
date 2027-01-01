import { inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, Observable, of, Subject, switchMap, take } from 'rxjs';
import { AuthSessionService } from './auth-session.service';
import { RefreshService } from './refresh.service';

@Injectable({ providedIn: 'root' })
export class RestoreSessionService {
  private readonly _refreshService = inject(RefreshService);
  private readonly _session = inject(AuthSessionService);

  private readonly _restore$ = new Subject<void>();
  private readonly _initialized = signal(false);

  readonly initialized = this._initialized.asReadonly();

  private readonly _subscription = this._restore$
    .pipe(
      take(1),
      switchMap(() => this._process$()),
      takeUntilDestroyed(),
    )
    .subscribe(() => {
      // A refresh has set the status, unless it was dropped or the storage was
      // unreadable.
      if (this._session.status() === 'unknown') this._session.reset();
      this._initialized.set(true);
    });

  restoreSession(): void {
    this._restore$.next();
  }

  /** Emits once, when the session has been checked. */
  private _process$(): Observable<unknown> {
    if (this._session.status() !== 'unknown') return of(undefined);

    this._refreshService.refresh();
    return this._refreshService.refresh$.pipe(
      filter(({ status }) => status !== 'pending'),
      take(1),
    );
  }
}
