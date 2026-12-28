import { ExecutionContext, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

const AUTH_RATE_LIMITED = 'auth:rate-limited';

/**
 * Marks a route that accepts credentials or tokens, so the app applies its
 * stricter rate limit (`THROTTLE_AUTH_*`) instead of the default one.
 * The limits and the throttler itself live in the app (`ThrottlingModule`).
 */
export const AuthRateLimited = () => SetMetadata(AUTH_RATE_LIMITED, true);

export function isAuthRateLimited(
  reflector: Reflector,
  context: ExecutionContext,
): boolean {
  return (
    reflector.getAllAndOverride<boolean | undefined>(AUTH_RATE_LIMITED, [
      context.getHandler(),
      context.getClass(),
    ]) ?? false
  );
}
