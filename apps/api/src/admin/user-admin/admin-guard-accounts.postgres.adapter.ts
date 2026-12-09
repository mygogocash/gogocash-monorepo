import {
  isValidObjectIdHex,
  normalizeObjectIdHex,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  AdminGuardAccountsPort,
  type AdminGuardAccountRow,
} from './admin-guard-accounts.port';

const TABLE = 'user_admins';

type GuardAccountSqlRow = {
  id: string;
  email: string | null;
  username: string | null;
  role: string | null;
  role_stored_null: boolean | null;
  session_version: string | number | null;
  session_version_stored_null: boolean | null;
  session_version_text: string | null;
  scope_kind: string | null;
  scope_region_ids: string[] | null;
  scope_country_codes: string[] | null;
  extra: unknown;
};

function extraObjectOf(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function mapGuardAccount(row: GuardAccountSqlRow): AdminGuardAccountRow {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };

  if (row.email !== null) {
    out.email = row.email;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'email')) {
    out.email = extra.email;
  }

  if (row.username !== null) {
    out.username = row.username;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'username')) {
    out.username = extra.username;
  }

  if (row.role !== null) {
    out.role = row.role;
  } else if (row.role_stored_null === true) {
    out.role = null;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'role')) {
    out.role = extra.role;
  }

  if (row.session_version !== null) {
    out.session_version = Number(row.session_version);
  } else if (row.session_version_stored_null === true) {
    out.session_version = null;
  } else if (row.session_version_text !== null) {
    out.session_version = row.session_version_text;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'session_version')) {
    out.session_version = extra.session_version;
  }

  if (extra.scope_stored_null === true) {
    out.scope = null;
  } else if (
    row.scope_kind !== null ||
    row.scope_region_ids !== null ||
    row.scope_country_codes !== null ||
    (extra.scope_extra !== undefined &&
      extra.scope_extra !== null &&
      typeof extra.scope_extra === 'object')
  ) {
    const scope: Record<string, unknown> = {};
    if (row.scope_kind !== null) scope.kind = row.scope_kind;
    if (row.scope_region_ids !== null) scope.regionIds = row.scope_region_ids;
    if (row.scope_country_codes !== null) {
      scope.countryCodes = row.scope_country_codes;
    }
    if (
      extra.scope_extra !== undefined &&
      extra.scope_extra !== null &&
      typeof extra.scope_extra === 'object' &&
      !Array.isArray(extra.scope_extra)
    ) {
      Object.assign(scope, extra.scope_extra);
    }
    out.scope = scope;
  }

  return out as AdminGuardAccountRow;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminGuardAccountsPort}
 * backed by `user_admins` (`0019_user_admins.sql` + `0043`).
 */
export class PostgresAdminGuardAccountsAdapter extends AdminGuardAccountsPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async findAdminForRequest(id: string): Promise<AdminGuardAccountRow | null> {
    if (!isValidObjectIdHex(id)) {
      throw new Error(`Invalid admin ObjectId: ${id}`);
    }
    const normalized = normalizeObjectIdHex(id);
    const row = await this.db.queryOne<GuardAccountSqlRow>(
      pgSql`SELECT id, email, username, role, role_stored_null,
                   session_version, session_version_stored_null, session_version_text,
                   scope_kind, scope_region_ids, scope_country_codes, extra
            FROM ${this.table}
            WHERE id = ${normalized}
            LIMIT 1`,
    );
    return row ? mapGuardAccount(row) : null;
  }
}
