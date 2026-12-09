import {
  AdminLoginLockoutPort,
  type AdminLoginStreak,
  type AdminLoginStreakInsert,
  type AdminLoginStreakState,
} from './admin-login-lockout.port';
import {
  asIsoOrNull,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

const TABLE = 'admin_login_failures';

type FailureRow = {
  id: string;
  account: string | null;
  failures: number | string;
  locked_until: string | null;
  expires_at: string;
  extra: unknown;
};

function rowToStreak(row: FailureRow): AdminLoginStreak {
  const out: Record<string, unknown> = {
    _id: row.id,
    failures: Number(row.failures),
    lockedUntil: row.locked_until !== null ? new Date(row.locked_until) : null,
    expiresAt: new Date(row.expires_at),
  };
  if (row.account !== null) {
    out.account = row.account;
  }
  if (
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
  ) {
    Object.assign(out, row.extra);
  }
  return out as AdminLoginStreak;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminLoginLockoutPort}
 * backed by `admin_login_failures` (`0043_admin_adapter_order_and_missing_tables.sql`).
 */
export class PostgresAdminLoginLockoutAdapter extends AdminLoginLockoutPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.execute(
      pgSql`CREATE INDEX IF NOT EXISTS admin_login_failures_expires_at_idx ON ${this.table} (expires_at)`,
    );
    await this.db.execute(
      pgSql`CREATE INDEX IF NOT EXISTS admin_login_failures_account_idx ON ${this.table} (account)`,
    );
  }

  async findStreak(id: string): Promise<AdminLoginStreak | null> {
    const lockedUntilCol = pgRaw(utcCol('locked_until'));
    const expiresAtCol = pgRaw(utcCol('expires_at'));
    const row = await this.db.queryOne<FailureRow>(
      pgSql`SELECT id, account, failures, ${lockedUntilCol}, ${expiresAtCol}, extra
            FROM ${this.table}
            WHERE id = ${id}
            LIMIT 1`,
    );
    return row ? rowToStreak(row) : null;
  }

  async insertStreak(
    id: string,
    state: AdminLoginStreakState,
  ): Promise<AdminLoginStreakInsert> {
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`INSERT INTO ${this.table} (id, account, failures, locked_until, expires_at)
            VALUES (
              ${id},
              ${state.account ?? null},
              ${state.failures},
              ${asIsoOrNull(state.lockedUntil)}::timestamptz,
              ${asIsoOrNull(state.expiresAt)}::timestamptz
            )
            ON CONFLICT (id) DO NOTHING
            RETURNING id`,
    );
    return row ? 'created' : 'duplicate';
  }

  async swapStreak(
    id: string,
    expectedFailures: number,
    state: AdminLoginStreakState,
  ): Promise<boolean> {
    const sets: PgSqlFragment[] = [
      pgSql`failures = ${state.failures}`,
      pgSql`locked_until = ${asIsoOrNull(state.lockedUntil)}::timestamptz`,
      pgSql`expires_at = ${asIsoOrNull(state.expiresAt)}::timestamptz`,
    ];
    if (
      Object.prototype.hasOwnProperty.call(state, 'account') &&
      state.account !== undefined
    ) {
      sets.push(pgSql`account = ${state.account}`);
    }
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.table}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ${id} AND failures = ${expectedFailures}
            RETURNING id`,
    );
    return row !== null;
  }

  async deleteStreak(id: string): Promise<void> {
    await this.db.execute(pgSql`DELETE FROM ${this.table} WHERE id = ${id}`);
  }

  async deleteAccountStreaks(account: string): Promise<void> {
    await this.db.execute(
      pgSql`DELETE FROM ${this.table} WHERE account = ${account}`,
    );
  }
}
