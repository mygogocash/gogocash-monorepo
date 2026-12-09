import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  patchById,
  type ColumnSpec,
} from './repo-helpers';

/** Row shape of `user_admins` from `0019_user_admins.sql`. */
export interface PgUserAdminRow extends Record<string, unknown> {
  id: string;
  username: string | null;
  password: string | null;
  email: string | null;
  session_version: string | number | bigint | null;
  session_version_stored_null: boolean | null;
  role: string | null;
  role_stored_null: boolean | null;
  scope_kind: string | null;
  scope_region_ids: string[] | null;
  scope_country_codes: string[] | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgUserAdminInsert = Pick<PgUserAdminRow, 'id'> &
  Partial<Omit<PgUserAdminRow, 'id'>>;

export type PgUserAdminPatch = Partial<Omit<PgUserAdminRow, 'id'>>;

const USER_ADMIN_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'username', kind: 'scalar' },
  { column: 'password', kind: 'scalar' },
  { column: 'email', kind: 'scalar' },
  { column: 'session_version', kind: 'bigint' },
  { column: 'session_version_stored_null', kind: 'scalar' },
  { column: 'role', kind: 'scalar' },
  { column: 'role_stored_null', kind: 'scalar' },
  { column: 'scope_kind', kind: 'scalar' },
  { column: 'scope_region_ids', kind: 'text[]' },
  { column: 'scope_country_codes', kind: 'text[]' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_USER_ADMIN_COLS = pgRaw(
  USER_ADMIN_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `user_admins` (`0019_user_admins.sql`,
 * decision `2A`).
 */
export class PgUserAdminsRepo {
  private readonly adminsTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.adminsTable = pgTable('user_admins', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserAdminRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserAdminRow>(
      pgSql`SELECT ${SELECT_USER_ADMIN_COLS} FROM ${this.adminsTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgUserAdminRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgUserAdminRow>(
      pgSql`SELECT ${SELECT_USER_ADMIN_COLS} FROM ${this.adminsTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByEmail(
    email: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserAdminRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserAdminRow>(
      pgSql`SELECT ${SELECT_USER_ADMIN_COLS} FROM ${this.adminsTable} WHERE email = ${email}`,
    );
  }

  /** Case-insensitive ASCII lookup matching `user_admins_email_lower`. */
  async findByEmailCaseInsensitive(
    email: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserAdminRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserAdminRow>(
      pgSql`SELECT ${SELECT_USER_ADMIN_COLS} FROM ${this.adminsTable}
        WHERE lower(email) = lower(${email})`,
    );
  }

  async insert(
    row: PgUserAdminInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.adminsTable,
      USER_ADMIN_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgUserAdminPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.adminsTable,
      id,
      USER_ADMIN_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.adminsTable} WHERE id = ${id}`,
    );
    return count === 1;
  }

  /**
   * Increments `session_version` inside `tx` (`coalesce(session_version, 0) + 1`),
   * refusing accounts whose generation was explicitly stored as `null`
   * (`session_version_stored_null IS NULL`).
   */
  async incrementSessionVersion(
    id: string,
    tx: TransactionToken,
  ): Promise<{ sessionVersion: bigint } | null> {
    const row = await executorFor(this.db, tx).queryOne<{
      session_version: string | number | bigint;
    }>(
      pgSql`UPDATE ${this.adminsTable}
        SET session_version = coalesce(session_version, 0) + 1
        WHERE id = ${id} AND session_version_stored_null IS NULL
        RETURNING session_version`,
    );
    return row ? { sessionVersion: BigInt(row.session_version) } : null;
  }
}
