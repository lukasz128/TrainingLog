import { BeforeInsert, Column, Entity, PrimaryColumn } from 'typeorm';
import { randomUUID } from 'node:crypto';

@Entity()
export class User {
  @PrimaryColumn()
  id!: string;

  @Column({ unique: true })
  email!: string;

  /**
   * Argon2id hash (PHC string). Never selected by default, so it can't leak
   * through a response; load it explicitly with `select` when verifying.
   */
  @Column({ select: false })
  password!: string;

  @Column({ default: true })
  isActive!: boolean;

  @BeforeInsert()
  generateUuid() {
    if (!this.id) {
      this.id = randomUUID();
    }
  }
}
