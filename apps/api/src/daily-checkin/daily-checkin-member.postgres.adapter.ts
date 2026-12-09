import type { Types } from 'mongoose';
import type { Pool } from 'pg';

import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';

import { DailyCheckinMemberPort } from './daily-checkin-member.port';

/**
 * Direct-`pg` implementation of {@link DailyCheckinMemberPort} backed by
 * `users` (`0005_core_users.sql`). Checks existence by primary key regardless of
 * `disabled`, `anonymized_at`, or `deletion_scheduled_for`.
 */
export class PostgresDailyCheckinMemberAdapter extends DailyCheckinMemberPort {
  private readonly usersTable;

  constructor(
    private readonly pool: Pool,
    schema?: string,
  ) {
    super();
    this.usersTable = pgTable('users', schema);
  }

  async memberExists(userId: Types.ObjectId): Promise<boolean> {
    const exec = toPgExecutor(this.pool);
    const hex = userId.toHexString().toLowerCase();
    const row = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.usersTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row !== null;
  }
}
