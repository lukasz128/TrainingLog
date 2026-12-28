import {
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';

import { AuthEnvironmentVariables, durationToSeconds } from './auth.config';
import { User } from './auth.entity';
import {
  AuthTokens,
  JwtPayload,
  LoginCredentials,
  normalizeEmail,
  RegisterCredentials,
  UserProfile,
} from './auth.types';
import { PasswordHasher } from './password-hasher';
import { RefreshSessionService } from './refresh-session.service';

const PG_UNIQUE_VIOLATION = '23505';

export const INVALID_CREDENTIALS_MESSAGE = 'Invalid credentials';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly accessTokenTtlSeconds: number;

  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly jwtService: JwtService,
    private readonly passwordHasher: PasswordHasher,
    private readonly refreshSessions: RefreshSessionService,
    config: ConfigService<AuthEnvironmentVariables, true>,
  ) {
    this.accessTokenTtlSeconds = durationToSeconds(
      config.getOrThrow('JWT_ACCESS_TTL', { infer: true }),
    );
  }

  /** Verifies credentials and starts a new refresh-session family. */
  async login({ email, password }: LoginCredentials): Promise<AuthTokens> {
    const user = await this.usersRepository.findOne({
      where: { email: normalizeEmail(email) },
      select: { id: true, email: true, password: true, isActive: true },
    });

    if (!user) {
      await this.passwordHasher.burnVerification(password);
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    const valid = await this.passwordHasher.verify(user.password, password);
    if (!valid || !user.isActive) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    const { session, refreshToken } = await this.refreshSessions.create({
      userId: user.id,
    });
    await this.refreshSessions.cleanUpIfDue();
    return this.issueTokens(user, session.familyId, refreshToken);
  }

  /**
   * Rotates a refresh token (see `RefreshSessionService.rotate`) and returns
   * a new pair. Every failure is the same bare `401`, including reuse, so the
   * caller can't tell why a token was refused.
   */
  async refresh(refreshToken: string): Promise<AuthTokens> {
    const result = await this.refreshSessions.rotate(refreshToken);

    if (result.status === 'reused') {
      // Ids only: never the token or its hash.
      this.logger.warn(
        `Refresh token reuse detected; revoked session family ${result.familyId} of user ${result.userId}`,
      );
    }
    if (result.status !== 'rotated') {
      throw new UnauthorizedException();
    }

    const { session } = result;
    const user = await this.usersRepository.findOne({
      where: { id: session.userId },
      select: { id: true, email: true, isActive: true },
    });
    if (!user || !user.isActive) {
      await this.refreshSessions.revokeFamily(session.familyId);
      throw new UnauthorizedException();
    }

    return this.issueTokens(user, session.familyId, result.refreshToken);
  }

  /**
   * Revokes the token's session family. Unknown, expired and already revoked
   * tokens succeed too, so the response says nothing about the token.
   */
  async logout(refreshToken: string): Promise<void> {
    await this.refreshSessions.revokeForLogout(refreshToken);
  }

  async register({ email, password }: RegisterCredentials): Promise<void> {
    const user = this.usersRepository.create({
      email: normalizeEmail(email),
      password: await this.passwordHasher.hash(password),
    });

    try {
      await this.usersRepository.save(user);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  private async issueTokens(
    user: Pick<User, 'id' | 'email'>,
    familyId: string,
    refreshToken: string,
  ): Promise<AuthTokens> {
    const payload: JwtPayload = { sub: user.id, sid: familyId };
    return {
      accessToken: await this.jwtService.signAsync(payload),
      accessTokenExpiresIn: this.accessTokenTtlSeconds,
      refreshToken,
      user: { id: user.id, email: user.email },
    };
  }

  async getProfile(userId: string): Promise<UserProfile> {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
      select: { id: true, email: true, isActive: true },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException();
    }

    return { id: user.id, email: user.email };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code ===
      PG_UNIQUE_VIOLATION
  );
}
