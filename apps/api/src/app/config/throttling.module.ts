import { ExecutionContext, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { durationToSeconds, isAuthRateLimited } from 'api-auth';
import { EnvironmentVariables } from './env.validation';

/**
 * Global rate limiting, counted per client IP and per route, in memory.
 *
 * Every route gets `THROTTLE_*`; routes marked `@AuthRateLimited()` (login,
 * register, refresh) get the stricter `THROTTLE_AUTH_*`. The guard is global,
 * so it runs before `AuthGuard` and before any password hashing.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, Reflector],
      useFactory: (
        config: ConfigService<EnvironmentVariables, true>,
        reflector: Reflector,
      ) => {
        const standard = {
          limit: config.get('THROTTLE_LIMIT', { infer: true }),
          ttl: toMilliseconds(config.get('THROTTLE_TTL', { infer: true })),
        };
        const auth = {
          limit: config.get('THROTTLE_AUTH_LIMIT', { infer: true }),
          ttl: toMilliseconds(config.get('THROTTLE_AUTH_TTL', { infer: true })),
        };
        const rule = (context: ExecutionContext) =>
          isAuthRateLimited(reflector, context) ? auth : standard;

        return {
          // Same `{ statusCode, message }` body as the other bare errors.
          errorMessage: 'Too Many Requests',
          throttlers: [
            {
              limit: (context) => rule(context).limit,
              ttl: (context) => rule(context).ttl,
            },
          ],
        };
      },
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class ThrottlingModule {}

function toMilliseconds(duration: string): number {
  return durationToSeconds(duration) * 1000;
}
