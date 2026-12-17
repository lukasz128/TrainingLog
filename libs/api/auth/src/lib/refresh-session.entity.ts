import { randomUUID } from 'node:crypto';
import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { User } from './auth.entity';

export const REFRESH_SESSION_TOKEN_HASH_UNIQUE_INDEX =
  'uq_refresh_session_token_hash';

/**
 * One refresh token. Every login starts a new family (`familyId`); each
 * rotation consumes the current row and inserts its replacement in the same
 * family, with the same `absoluteExpiresAt`.
 *
 * Only the SHA-256 hash of the token is stored, never the token itself.
 */
@Entity('refresh_session')
export class RefreshSession {
  @PrimaryColumn()
  id!: string;

  @Index()
  @Column()
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user?: User;

  /** Shared by every rotation of one login; the access token's `sid`. */
  @Index()
  @Column()
  familyId!: string;

  /** SHA-256 hex (64 chars) of the raw refresh token. */
  @Index(REFRESH_SESSION_TOKEN_HASH_UNIQUE_INDEX, { unique: true })
  @Column({ type: 'varchar', length: 64 })
  tokenHash!: string;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  /** Sliding expiry (`REFRESH_TTL`), never later than `absoluteExpiresAt`. */
  @Column({ type: 'timestamp' })
  expiresAt!: Date;

  /** Hard end of the family (`REFRESH_ABSOLUTE_TTL` from login). */
  @Column({ type: 'timestamp' })
  absoluteExpiresAt!: Date;

  /** Set when the token is rotated; a second use means reuse. */
  @Column({ type: 'timestamp', nullable: true })
  consumedAt!: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  revokedAt!: Date | null;

  /** Id of the session that replaced this one on rotation. */
  @Column({ type: 'varchar', nullable: true })
  replacedById!: string | null;

  @BeforeInsert()
  generateUuid(): void {
    if (!this.id) {
      this.id = randomUUID();
    }
  }
}
