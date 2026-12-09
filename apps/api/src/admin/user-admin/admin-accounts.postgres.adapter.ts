import { Types } from 'mongoose';

import {
  isValidObjectIdHex,
  normalizeObjectIdHex,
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
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  adminRosterScopeFilter,
  SEA_ADMIN_REGION,
} from '../scope/admin-geo-scope';
import {
  AdminAccountsPort,
  type AdminAccountDelete,
  type AdminAccountId,
  type AdminAccountRow,
  type AdminAccountWithPasswordRow,
  type AdminLabelRow,
  type AdminPasswordChange,
  type AdminRosterPage,
  type AdminRosterPatch,
  type AdminRosterQuery,
  type AdminRosterRow,
  type AdminRosterTarget,
} from './admin-accounts.port';

const TABLE = 'user_admins';
const LOCKS_TABLE = 'admin_security_locks';
const ADMIN_ROSTER_LOCK_ID = 'superadmin-roster';

const VALID_SCOPE_KINDS = new Set(['hq', 'region', 'country']);
const RESERVED_EXTRA_KEYS = new Set([
  'email_stored_null',
  'username_stored_null',
  'password_stored_null',
  'scope_stored_null',
  'scope_extra',
]);

type UserAdminSqlRow = {
  id: string;
  username: string | null;
  password: string | null;
  email: string | null;
  session_version: string | number | null;
  session_version_stored_null: boolean | null;
  session_version_text: string | null;
  role: string | null;
  role_stored_null: boolean | null;
  scope_kind: string | null;
  scope_region_ids: string[] | null;
  scope_country_codes: string[] | null;
  created_at: string | null;
  updated_at: string | null;
  extra: unknown;
};

type LabelSqlRow = {
  id: string;
  email: string | null;
  username: string | null;
  extra: unknown;
};

function escapeSqlLike(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
}

function extraObjectOf(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function requireAdminId(id: AdminAccountId): string {
  if (!isValidObjectIdHex(id)) {
    throw new Error(`Invalid admin ObjectId: ${String(id)}`);
  }
  return normalizeObjectIdHex(id);
}

function rowToSchemaAdmin(
  row: UserAdminSqlRow,
  options: { includePassword: boolean },
): Record<string, unknown> {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };

  if (row.username !== null) {
    out.username = row.username;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'username')) {
    out.username = String(extra.username);
  }

  if (row.email !== null) {
    out.email = row.email;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'email')) {
    out.email = extra.email === null ? null : String(extra.email);
  }

  if (options.includePassword) {
    if (row.password !== null) {
      out.password = row.password;
    } else if (Object.prototype.hasOwnProperty.call(extra, 'password')) {
      out.password = String(extra.password);
    }
  }

  if (row.role !== null) {
    out.role = row.role;
  } else if (row.role_stored_null === true) {
    out.role = null;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'role')) {
    out.role = extra.role;
  } else {
    out.role = 'viewer';
  }

  if (row.session_version !== null) {
    out.session_version = Number(row.session_version);
  } else if (row.session_version_stored_null === true) {
    out.session_version = null;
  } else if (row.session_version_text !== null) {
    const parsed = Number(row.session_version_text);
    out.session_version = Number.isFinite(parsed)
      ? parsed
      : row.session_version_text;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'session_version')) {
    out.session_version = extra.session_version;
  } else {
    out.session_version = 0;
  }

  if (extra.scope_stored_null === true) {
    out.scope = null;
  } else if (
    row.scope_kind !== null ||
    row.scope_region_ids !== null ||
    row.scope_country_codes !== null
  ) {
    out.scope = {
      regionIds: row.scope_region_ids ?? [],
      countryCodes: row.scope_country_codes ?? [],
      ...(row.scope_kind !== null ? { kind: row.scope_kind } : {}),
    };
  }

  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);

  for (const [k, v] of Object.entries(extra)) {
    if (
      RESERVED_EXTRA_KEYS.has(k) ||
      k === 'username' ||
      k === 'email' ||
      k === 'password' ||
      k === 'role' ||
      k === 'session_version'
    ) {
      continue;
    }
    out[k] = v;
  }

  return out;
}

function rowToLeanAdmin(row: UserAdminSqlRow): AdminRosterRow {
  const extra = extraObjectOf(row.extra);
  const out: Record<string, unknown> = {
    _id: row.id,
  };

  if (row.username !== null) {
    out.username = row.username;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'username')) {
    out.username = extra.username;
  }

  if (row.email !== null) {
    out.email = row.email;
  } else if (Object.prototype.hasOwnProperty.call(extra, 'email')) {
    out.email = extra.email;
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

  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);

  for (const [k, v] of Object.entries(extra)) {
    if (
      RESERVED_EXTRA_KEYS.has(k) ||
      k === 'username' ||
      k === 'email' ||
      k === 'password' ||
      k === 'role' ||
      k === 'session_version'
    ) {
      continue;
    }
    out[k] = v;
  }

  return out as AdminRosterRow;
}

function rowToLabel(row: LabelSqlRow): AdminLabelRow {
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
  return out as AdminLabelRow;
}

function selectCols(includePassword: boolean): PgRawSql {
  const createdCol = utcCol('created_at');
  const updatedCol = utcCol('updated_at');
  return pgRaw(
    `id, username, ${includePassword ? 'password' : 'NULL::text AS password'}, email, ` +
      `session_version, session_version_stored_null, session_version_text, ` +
      `role, role_stored_null, scope_kind, scope_region_ids, scope_country_codes, ` +
      `${createdCol}, ${updatedCol}, extra`,
  );
}

function normalizeScopeInput(scope: unknown): {
  kind: string | null;
  regionIds: string[];
  countryCodes: string[];
} {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    throw new Error('Invalid admin geo scope');
  }
  const obj = scope as Record<string, unknown>;
  const kind = typeof obj.kind === 'string' ? obj.kind : null;
  if (!kind || !VALID_SCOPE_KINDS.has(kind)) {
    throw new Error(`Invalid scope.kind: ${String(obj.kind)}`);
  }
  const regionIds = Array.isArray(obj.regionIds)
    ? obj.regionIds.map((v) => String(v))
    : [];
  const countryCodes = Array.isArray(obj.countryCodes)
    ? obj.countryCodes.map((v) => String(v))
    : [];
  return { kind, regionIds, countryCodes };
}

function buildRosterWhere(query: AdminRosterQuery): PgSqlFragment | 'empty' {
  const roster = adminRosterScopeFilter(query.countrySet, [SEA_ADMIN_REGION]);
  if (roster.kind === 'empty') return 'empty';

  const clauses: PgSqlFragment[] = [];
  if (roster.kind === 'filter') {
    const codes = [...query.countrySet];
    const matchingRegions = [SEA_ADMIN_REGION]
      .filter((region) =>
        region.countryCodes.some((code) => codes.includes(code)),
      )
      .map((region) => region.slug);

    const scopeOr: PgSqlFragment[] = [
      pgSql`scope_kind IS NULL`,
      pgSql`scope_kind NOT IN ('region', 'country')`,
      pgSql`(scope_kind = 'country' AND scope_country_codes && ${codes}::text[])`,
    ];
    if (matchingRegions.length > 0) {
      scopeOr.push(
        pgSql`(scope_kind = 'region' AND scope_region_ids && ${matchingRegions}::text[])`,
      );
    }
    clauses.push(pgSql`(${pgJoin(scopeOr, ' OR ')})`);
  }

  if (query.search) {
    const pattern = `%${escapeSqlLike(query.search)}%`;
    clauses.push(
      pgSql`(username ILIKE ${pattern} ESCAPE '\\' OR email ILIKE ${pattern} ESCAPE '\\')`,
    );
  }

  return clauses.length === 0 ? pgSql`TRUE` : pgJoin(clauses, ' AND ');
}

function rosterIdentityWhere(target: AdminRosterTarget): PgSqlFragment {
  const id = requireAdminId(target.id);
  if (target.role) {
    return pgSql`id = ${id} AND role = ${target.role}`;
  }
  return pgSql`id = ${id} AND (role IS NULL OR role = '')`;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminAccountsPort}
 * backed by `user_admins` (`0019_user_admins.sql` + `0043`) and
 * `admin_security_locks` (`0043`).
 */
export class PostgresAdminAccountsAdapter extends AdminAccountsPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;
  private readonly locksTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable(TABLE, schema);
    this.locksTable = pgTable(LOCKS_TABLE, schema);
  }

  async findAdminForSignIn(
    email: string,
  ): Promise<AdminAccountWithPasswordRow | null> {
    const row = await this.db.queryOne<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(true)}
            FROM ${this.table}
            WHERE email = ${email}
            LIMIT 1`,
    );
    return row
      ? (rowToSchemaAdmin(row, {
          includePassword: true,
        }) as AdminAccountWithPasswordRow)
      : null;
  }

  async findAdminByEmail(email: string): Promise<AdminAccountRow | null> {
    const row = await this.db.queryOne<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(false)}
            FROM ${this.table}
            WHERE email = ${email}
            LIMIT 1`,
    );
    return row
      ? (rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow)
      : null;
  }

  async findAdminsByEmailIgnoreCase(
    email: string,
    tx?: TransactionToken | null,
  ): Promise<AdminAccountRow[]> {
    const normalized = String(email).trim().toLowerCase();
    if (!normalized) return [];
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const rows = await exec.query<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(false)}
            FROM ${this.table}
            WHERE lower(email) = ${normalized}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT 2`,
    );
    return rows.map(
      (row) =>
        rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow,
    );
  }

  async findAdminById(id: AdminAccountId): Promise<AdminAccountRow | null> {
    const normalized = requireAdminId(id);
    const row = await this.db.queryOne<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(false)}
            FROM ${this.table}
            WHERE id = ${normalized}
            LIMIT 1`,
    );
    return row
      ? (rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow)
      : null;
  }

  async findAdminWithPasswordById(
    id: string,
  ): Promise<AdminAccountWithPasswordRow | null> {
    const normalized = requireAdminId(id);
    const row = await this.db.queryOne<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(true)}
            FROM ${this.table}
            WHERE id = ${normalized}
            LIMIT 1`,
    );
    return row
      ? (rowToSchemaAdmin(row, {
          includePassword: true,
        }) as AdminAccountWithPasswordRow)
      : null;
  }

  async listAdmins(): Promise<AdminAccountRow[]> {
    const rows = await this.db.query<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(false)}
            FROM ${this.table}
            ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map(
      (row) =>
        rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow,
    );
  }

  async createAdmin(
    fields: object,
    tx?: TransactionToken | null,
  ): Promise<AdminAccountRow> {
    const input = fields as Record<string, unknown>;
    const username =
      typeof input.username === 'string' && input.username.length > 0
        ? input.username
        : null;
    const email =
      typeof input.email === 'string' && input.email.length > 0
        ? input.email
        : null;
    const password =
      typeof input.password === 'string' && input.password.length > 0
        ? input.password
        : null;
    if (!username || !email || !password) {
      throw new Error(
        'UserAdmin validation failed: username, email, and password are required',
      );
    }

    const role =
      typeof input.role === 'string'
        ? input.role
        : input.role === null
          ? null
          : 'viewer';
    const roleStoredNull = role === null ? true : null;

    let sessionVersion: number | null = 0;
    let sessionVersionStoredNull: boolean | null = null;
    if (Object.prototype.hasOwnProperty.call(input, 'session_version')) {
      if (input.session_version === null) {
        sessionVersion = null;
        sessionVersionStoredNull = true;
      } else {
        const parsed = Number(input.session_version);
        if (!Number.isInteger(parsed) || parsed < 0) {
          throw new Error(
            'UserAdmin validation failed: invalid session_version',
          );
        }
        sessionVersion = parsed;
      }
    }

    let scopeKind: string | null = null;
    let scopeRegionIds: string[] | null = null;
    let scopeCountryCodes: string[] | null = null;
    if (input.scope !== undefined && input.scope !== null) {
      const normalized = normalizeScopeInput(input.scope);
      scopeKind = normalized.kind;
      scopeRegionIds = normalized.regionIds;
      scopeCountryCodes = normalized.countryCodes;
    }

    const id = new Types.ObjectId().toHexString();
    const now = new Date();
    const nowIso = now.toISOString();
    const extraJson = JSON.stringify({ __v: 0 });

    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<UserAdminSqlRow>(
      pgSql`INSERT INTO ${this.table} (
              id, username, password, email,
              session_version, session_version_stored_null,
              role, role_stored_null,
              scope_kind, scope_region_ids, scope_country_codes,
              extra, created_at, updated_at
            ) VALUES (
              ${id}, ${username}, ${password}, ${email},
              ${sessionVersion}, ${sessionVersionStoredNull},
              ${role}, ${roleStoredNull},
              ${scopeKind}, ${scopeRegionIds}, ${scopeCountryCodes},
              ${extraJson}::jsonb, ${nowIso}::timestamptz, ${nowIso}::timestamptz
            )
            RETURNING ${selectCols(false)}`,
    );
    return rowToSchemaAdmin(row!, {
      includePassword: false,
    }) as AdminAccountRow;
  }

  async updateAdmin(
    id: AdminAccountId,
    patch: object,
  ): Promise<AdminAccountRow | null> {
    const normalized = requireAdminId(id);
    const rawPatch = patch as Record<string, unknown>;
    const body =
      rawPatch.$set !== undefined &&
      rawPatch.$set !== null &&
      typeof rawPatch.$set === 'object'
        ? (rawPatch.$set as Record<string, unknown>)
        : rawPatch;

    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [pgSql`updated_at = ${nowIso}::timestamptz`];

    if (
      Object.prototype.hasOwnProperty.call(body, 'username') &&
      body.username !== undefined
    ) {
      if (typeof body.username !== 'string' || body.username.length === 0) {
        throw new Error(
          'UserAdmin validation failed: username cannot be empty',
        );
      }
      sets.push(pgSql`username = ${body.username}`);
    }
    if (
      Object.prototype.hasOwnProperty.call(body, 'email') &&
      body.email !== undefined
    ) {
      if (typeof body.email !== 'string' || body.email.length === 0) {
        throw new Error('UserAdmin validation failed: email cannot be empty');
      }
      sets.push(pgSql`email = ${body.email}`);
    }
    if (
      Object.prototype.hasOwnProperty.call(body, 'password') &&
      body.password !== undefined
    ) {
      if (typeof body.password !== 'string' || body.password.length === 0) {
        throw new Error(
          'UserAdmin validation failed: password cannot be empty',
        );
      }
      sets.push(pgSql`password = ${body.password}`);
    }
    if (
      Object.prototype.hasOwnProperty.call(body, 'role') &&
      body.role !== undefined
    ) {
      if (body.role === null) {
        sets.push(pgSql`role = NULL, role_stored_null = true`);
      } else {
        sets.push(pgSql`role = ${String(body.role)}, role_stored_null = NULL`);
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(body, 'session_version') &&
      body.session_version !== undefined
    ) {
      if (body.session_version === null) {
        sets.push(
          pgSql`session_version = NULL, session_version_stored_null = true, session_version_text = NULL`,
        );
      } else {
        const parsed = Number(body.session_version);
        if (!Number.isInteger(parsed) || parsed < 0) {
          throw new Error(
            'UserAdmin validation failed: invalid session_version',
          );
        }
        sets.push(
          pgSql`session_version = ${parsed}, session_version_stored_null = NULL, session_version_text = NULL`,
        );
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'scope')) {
      if (body.scope === null || body.scope === undefined) {
        sets.push(
          pgSql`scope_kind = NULL, scope_region_ids = NULL, scope_country_codes = NULL`,
        );
      } else {
        const normalizedScope = normalizeScopeInput(body.scope);
        sets.push(
          pgSql`scope_kind = ${normalizedScope.kind}, scope_region_ids = ${normalizedScope.regionIds}, scope_country_codes = ${normalizedScope.countryCodes}`,
        );
      }
      sets.push(
        pgSql`extra = CASE WHEN extra IS NULL THEN NULL ELSE NULLIF(extra - 'scope_stored_null' - 'scope_extra', '{}'::jsonb) END`,
      );
    }

    const row = await this.db.queryOne<UserAdminSqlRow>(
      pgSql`UPDATE ${this.table}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ${normalized}
            RETURNING ${selectCols(false)}`,
    );
    return row
      ? (rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow)
      : null;
  }

  async renameAdmin(
    id: string,
    username: string,
  ): Promise<AdminAccountRow | null> {
    const normalized = requireAdminId(id);
    const nowIso = new Date().toISOString();
    const row = await this.db.queryOne<UserAdminSqlRow>(
      pgSql`UPDATE ${this.table}
            SET username = ${username}, updated_at = ${nowIso}::timestamptz
            WHERE id = ${normalized}
            RETURNING ${selectCols(false)}`,
    );
    return row
      ? (rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow)
      : null;
  }

  async deleteAdmin(id: AdminAccountId): Promise<AdminAccountDelete> {
    const normalized = requireAdminId(id);
    const deletedCount = await this.db.execute(
      pgSql`DELETE FROM ${this.table} WHERE id = ${normalized}`,
    );
    return {
      acknowledged: true,
      deletedCount,
    };
  }

  async changeAdminPassword(
    change: AdminPasswordChange,
    tx: TransactionToken,
  ): Promise<Readonly<{ matchedCount: number }>> {
    const executor = postgresExecutorOf(tx);
    const normalized = requireAdminId(change.id);
    const nowIso = new Date().toISOString();

    const versionWhere =
      change.sessionVersion === 0
        ? pgSql`((session_version = 0) OR (
            session_version IS NULL
            AND COALESCE(session_version_stored_null, false) = false
            AND session_version_text IS NULL
            AND (extra IS NULL OR NOT (extra ? 'session_version'))
          ))`
        : pgSql`session_version = ${change.sessionVersion}`;

    const matchedCount = await executor.execute(
      pgSql`UPDATE ${this.table}
            SET password = ${change.passwordHash},
                session_version = COALESCE(session_version, 0) + 1,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${normalized} AND ${versionWhere}`,
    );
    return { matchedCount };
  }

  async findAdminLabels(texts: readonly string[]): Promise<AdminLabelRow[]> {
    const unique = [...texts];
    if (unique.length === 0) return [];
    const objectIds = unique
      .filter((item) => isValidObjectIdHex(item))
      .map((item) => normalizeObjectIdHex(item));

    const matchWhere =
      objectIds.length > 0
        ? pgSql`(id = ANY(${objectIds}::text[]) OR email = ANY(${unique}::text[]) OR username = ANY(${unique}::text[]))`
        : pgSql`(email = ANY(${unique}::text[]) OR username = ANY(${unique}::text[]))`;

    const rows = await this.db.query<LabelSqlRow>(
      pgSql`SELECT id, email, username, extra
            FROM ${this.table}
            WHERE ${matchWhere}`,
    );
    return rows.map(rowToLabel);
  }

  async findRosterPage(
    query: AdminRosterQuery,
    page: AdminRosterPage,
  ): Promise<AdminRosterRow[]> {
    const whereClause = buildRosterWhere(query);
    if (whereClause === 'empty') return [];

    const rows = await this.db.query<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(false)}
            FROM ${this.table}
            WHERE ${whereClause}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT ${page.limit} OFFSET ${page.skip}`,
    );
    return rows.map(rowToLeanAdmin);
  }

  async countRoster(query: AdminRosterQuery): Promise<number> {
    const whereClause = buildRosterWhere(query);
    if (whereClause === 'empty') return 0;

    const row = await this.db.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
            FROM ${this.table}
            WHERE ${whereClause}`,
    );
    return row ? Number(row.count) : 0;
  }

  async takeRosterLock(tx: TransactionToken): Promise<void> {
    const executor = postgresExecutorOf(tx);
    await executor.execute(
      pgSql`INSERT INTO ${this.locksTable} (id, sequence)
            VALUES (${ADMIN_ROSTER_LOCK_ID}, 1)
            ON CONFLICT (id) DO UPDATE
            SET sequence = ${this.locksTable}.sequence + 1`,
    );
  }

  async findRosterAccount(
    id: string,
    tx: TransactionToken,
  ): Promise<AdminRosterRow | null> {
    const executor = postgresExecutorOf(tx);
    const normalized = requireAdminId(id);
    const row = await executor.queryOne<UserAdminSqlRow>(
      pgSql`SELECT ${selectCols(false)}
            FROM ${this.table}
            WHERE id = ${normalized}
            LIMIT 1`,
    );
    return row ? rowToLeanAdmin(row) : null;
  }

  async countAdminsWithRole(
    roles: readonly string[],
    tx: TransactionToken,
  ): Promise<number> {
    const executor = postgresExecutorOf(tx);
    if (roles.length === 0) return 0;
    const roleList = [...roles];
    const row = await executor.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
            FROM ${this.table}
            WHERE role = ANY(${roleList}::text[])`,
    );
    return row ? Number(row.count) : 0;
  }

  async updateRosterAccount(
    target: AdminRosterTarget,
    patch: AdminRosterPatch,
    tx: TransactionToken,
  ): Promise<AdminAccountRow | null> {
    const executor = postgresExecutorOf(tx);
    const identityWhere = rosterIdentityWhere(target);
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [pgSql`updated_at = ${nowIso}::timestamptz`];

    if (patch.role !== undefined) {
      sets.push(pgSql`role = ${patch.role}, role_stored_null = NULL`);
    }
    if (patch.scope !== undefined) {
      const normalizedScope = normalizeScopeInput(patch.scope);
      sets.push(
        pgSql`scope_kind = ${normalizedScope.kind}, scope_region_ids = ${normalizedScope.regionIds}, scope_country_codes = ${normalizedScope.countryCodes}`,
      );
      sets.push(
        pgSql`extra = CASE WHEN extra IS NULL THEN NULL ELSE NULLIF(extra - 'scope_stored_null' - 'scope_extra', '{}'::jsonb) END`,
      );
    }

    const row = await executor.queryOne<UserAdminSqlRow>(
      pgSql`UPDATE ${this.table}
            SET ${pgJoin(sets, ', ')}
            WHERE ${identityWhere}
            RETURNING ${selectCols(false)}`,
    );
    return row
      ? (rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow)
      : null;
  }

  async deleteRosterAccount(
    target: AdminRosterTarget,
    tx: TransactionToken,
  ): Promise<AdminAccountRow | null> {
    const executor = postgresExecutorOf(tx);
    const identityWhere = rosterIdentityWhere(target);
    const row = await executor.queryOne<UserAdminSqlRow>(
      pgSql`DELETE FROM ${this.table}
            WHERE ${identityWhere}
            RETURNING ${selectCols(false)}`,
    );
    return row
      ? (rowToSchemaAdmin(row, { includePassword: false }) as AdminAccountRow)
      : null;
  }
}
