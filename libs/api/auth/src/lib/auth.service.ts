import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { QueryFailedError, Repository } from 'typeorm';

import { User } from './auth.entity';
import {
  JwtPayload,
  LoginCredentials,
  normalizeEmail,
  RegisterCredentials,
  UserProfile,
} from './auth.types';
import { PasswordHasher } from './password-hasher';

const PG_UNIQUE_VIOLATION = '23505';

export const INVALID_CREDENTIALS_MESSAGE = 'Invalid credentials';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly jwtService: JwtService,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  async login({ email, password }: LoginCredentials) {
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

    // `sid` is a per-login placeholder; Step 5 creates a RefreshSession here,
    // makes `sid` its family id and returns an access + refresh pair.
    const payload: JwtPayload = { sub: user.id, sid: randomUUID() };
    return {
      access_token: await this.jwtService.signAsync(payload),
    };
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
