import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import { ClosedBetaInvitePort } from './closed-beta-invite.port';

/**
 * #6402 Part 8: PostgreSQL adapter for `ClosedBetaInvitePort` (`0005_core_users.sql`).
 * Matches the whole stored email address case-insensitively (`lower(email) = lower($1)`
 * with `COLLATE "C"` so regex metacharacters never act as patterns).
 */
export class PostgresClosedBetaInviteAdapter extends ClosedBetaInvitePort {
  private readonly executor: ReturnType<typeof toPgPoolExecutor>;
  private readonly usersTable: ReturnType<typeof pgTable>;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.usersTable = pgTable('users', schema);
  }

  async findMemberIdByEmail(email: string): Promise<string | null> {
    const row = await this.executor.queryOne<{ id: string }>(
      pgSql`
        SELECT id
        FROM ${this.usersTable}
        WHERE lower(email) = lower(${email})
        LIMIT 1
      `,
    );
    return row?.id ?? null;
  }
}
