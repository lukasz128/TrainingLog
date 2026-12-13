import { Injectable, Logger } from '@nestjs/common';
import * as argon2 from 'argon2';

/**
 * Argon2id hashing with the library's recommended defaults.
 * Kept behind a small service so tests can swap it out.
 */
@Injectable()
export class PasswordHasher {
  private readonly logger = new Logger(PasswordHasher.name);
  private dummyHash?: Promise<string>;

  hash(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id });
  }

  /**
   * `false` for a wrong password and for a stored value that isn't a valid
   * Argon2 hash (e.g. a leftover plain-text password). Never throws.
   */
  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      // No hash, password or error details in logs.
      this.logger.warn('Stored password is not a valid Argon2 hash');
      return false;
    }
  }

  /**
   * Runs one verification against a throwaway hash, so a login for an
   * unknown email takes about as long as one with a wrong password.
   */
  async burnVerification(password: string): Promise<void> {
    this.dummyHash ??= this.hash('timing-equalization-only');
    await argon2.verify(await this.dummyHash, password).catch(() => false);
  }
}
