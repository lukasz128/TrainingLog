import { PlatformLocation } from '@angular/common';
import {
  HttpContext,
  HttpContextToken,
  HttpErrorResponse,
  HttpEvent,
  HttpHandlerFn,
  HttpRequest,
} from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { ENVIRONMENT_CONFIG } from 'common';
import {
  catchError,
  defer,
  first,
  Observable,
  switchMap,
  throwError,
} from 'rxjs';
import { AUTH_STORE } from './auth-store';
import { usesAccessToken } from './auth-url';
import { InvalidSessionError } from './auth.errors';

/** Marks the second attempt, which must not lead to another refresh. */
const RETRIED = new HttpContextToken(() => false);

/**
 * Adds the access token to API requests. After a `401` it refreshes the session
 * and sends the request once more.
 */
export function authInterceptor(
  req: HttpRequest<unknown>,
  next: HttpHandlerFn,
): Observable<HttpEvent<unknown>> {
  const store = inject(AUTH_STORE);
  const router = inject(Router);

  if (
    !usesAccessToken(req.url, inject(ENVIRONMENT_CONFIG).apiUrl, documentUrl())
  ) {
    return next(req);
  }

  const sentToken = store.accessToken;
  const sentUserId = store.user()?.id;
  // A request sent without a user can be repeated for whoever is logged in now.
  const isOtherUser = () =>
    sentUserId !== undefined && store.user()?.id !== sentUserId;
  const retry$ = defer(() =>
    next(withToken(markRetried(req), store.accessToken)),
  );

  return next(withToken(req, sentToken)).pipe(
    catchError((error: unknown) => {
      const fail$ = throwError(() => error);

      if (!isUnauthorized(error) || req.context.get(RETRIED)) return fail$;
      if (isOtherUser()) return fail$;
      // Another request has refreshed the session in the meantime.
      if (store.accessToken !== sentToken) return retry$;

      store.refresh();
      return store.refresh$.pipe(
        first(({ status }) => status !== 'pending'),
        switchMap((state) => {
          // Checked again: a login that is still storing its token can make this
          // a refresh of the new user's session.
          if (state.status === 'success' && !isOtherUser()) return retry$;
          // `idle`: dropped by a logout or a new login.
          if (state.status !== 'error') return fail$;
          if (!(state.error instanceof InvalidSessionError)) {
            return throwError(() => state.error);
          }

          // The store has already cleared the session.
          void router.navigateByUrl('/auth');
          return fail$;
        }),
      );
    }),
  );
}

/** Not `document.baseURI`: reading it throws on the server. */
function documentUrl(): URL {
  const location = inject(PlatformLocation);
  return new URL(location.getBaseHrefFromDOM() ?? '', location.href);
}

function withToken(
  req: HttpRequest<unknown>,
  token: string | null,
): HttpRequest<unknown> {
  return token === null
    ? req
    : req.clone({ setHeaders: { Authorization: `Bearer ${token}` } });
}

/** Copies the context: clones share it, and the caller may send it again. */
function markRetried(req: HttpRequest<unknown>): HttpRequest<unknown> {
  const context = [...req.context.keys()].reduce(
    (copy, token) => copy.set(token, req.context.get(token)),
    new HttpContext(),
  );
  return req.clone({ context: context.set(RETRIED, true) });
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.status === 401;
}
