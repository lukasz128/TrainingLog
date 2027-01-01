import { HttpEvent, HttpHandlerFn, HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { Observable } from 'rxjs';
import { AUTH_STORE } from './auth-store';

export function authInterceptor(
  req: HttpRequest<unknown>,
  next: HttpHandlerFn,
): Observable<HttpEvent<unknown>> {
  const token = inject(AUTH_STORE).accessToken;

  if (token === null) return next(req);

  const newReq = req.clone({
    headers: req.headers.append('authorization', `Bearer ${token}`),
  });

  return next(newReq);
}
