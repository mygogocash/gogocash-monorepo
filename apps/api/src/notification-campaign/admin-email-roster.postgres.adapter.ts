import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  AdminEmailRosterPort,
  type AdminEmailRosterRow,
} from './admin-email-roster.port';

const TABLE = 'user_admins';
const COLUMNS = pgRaw('email, role');

type RosterSqlRow = {
  email: string | null;
  role: string | null;
};

/**
 * `AdminEmailRosterPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * against `0019_user_admins.sql`. Reads only `email` and `role` for admins
 * matching `roles` and omits `NULL` columns to match the Mongo lean shape.
 */
export class PostgresAdminEmailRosterAdapter extends AdminEmailRosterPort {
  private readonly db: PgQueryExecutor;
  private readonly table: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async listOpsRoutingAdmins(
    roles: readonly string[],
  ): Promise<AdminEmailRosterRow[]> {
    const rows = await this.db.query<RosterSqlRow>(pgSql`
      SELECT ${COLUMNS}
      FROM ${this.table}
      WHERE role = ANY(${[...roles]}::text[])
    `);
    return rows.map((row) => ({
      ...(row.email !== null ? { email: row.email } : {}),
      ...(row.role !== null ? { role: row.role } : {}),
    }));
  }
}
