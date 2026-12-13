import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtVerifyOptions } from '@nestjs/jwt';
import { Request } from 'express';
import {
  accessTokenVerifyOptions,
  readAccessTokenSettings,
} from './access-token';
import { AuthEnvironmentVariables } from './auth.config';
import { AuthenticatedRequest, isAccessTokenPayload } from './auth.types';

/**
 * Requires a valid `Authorization: Bearer <access token>` header.
 *
 * The token must have a valid signature, the pinned algorithm, the configured
 * `iss` and `aud`, an unexpired `exp`, and non-empty string `sub` and `sid`
 * claims. Every failure is the same bare `401`, so callers learn nothing about
 * why a token was rejected.
 *
 * Depends only on global providers (`JwtService`, `ConfigService`), so other
 * modules can use it with `@UseGuards(AuthGuard)` without importing AuthModule.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly verifyOptions: JwtVerifyOptions;

  constructor(
    private readonly jwtService: JwtService,
    config: ConfigService<AuthEnvironmentVariables, true>,
  ) {
    // Passed explicitly (not only via JwtModule defaults) so the claim checks
    // can't be lost if the module options change.
    this.verifyOptions = accessTokenVerifyOptions(
      readAccessTokenSettings(config),
    );
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request);
    if (!token) {
      throw new UnauthorizedException();
    }

    let payload: unknown;
    try {
      payload = await this.jwtService.verifyAsync<object>(
        token,
        this.verifyOptions,
      );
    } catch {
      throw new UnauthorizedException();
    }

    if (!isAccessTokenPayload(payload)) {
      throw new UnauthorizedException();
    }

    // Only the verified claims the app relies on; never the raw token.
    request.user = { sub: payload.sub, sid: payload.sid };
    return true;
  }
}

function extractBearerToken(request: Request): string | undefined {
  const parts = request.headers.authorization?.split(' ') ?? [];
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) {
    return undefined;
  }
  return parts[1];
}
