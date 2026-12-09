import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import type { AdminRegionRecord } from './admin-geo-scope';
import {
  AdminScopePort,
  type AdminRegionRow,
  type AdminScopeAccountRow,
} from './admin-scope.port';

type PgRegionRow = {
  id: string;
  slug: string;
  label: string;
  country_codes: string[];
  created_at: string | null;
  updated_at: string | null;
};

type PgAdminRow = {
  id: string;
  username: string | null;
  email: string | null;
  session_version: string | null;
  session_version_stored_null: boolean | null;
  role: string | null;
  role_stored_null: boolean | null;
  scope_kind: string | null;
  scope_region_ids: string[] | null;
  scope_country_codes: string[] | null;
  extra: Record<string, unknown> | null;
  created_at: string | null;
  updated_at: string | null;
};

function decodeRegionRow(row: PgRegionRow): AdminRegionRow {
  const createdAt = fromUtcIso(row.created_at);
  const updatedAt = fromUtcIso(row.updated_at);
  return {
    _id: row.id,
    slug: row.slug,
    label: row.label,
    countryCodes: [...row.country_codes],
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

function decodeStoredAdmin(row: PgAdminRow): AdminScopeAccountRow {
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.username !== null) out.username = row.username;
  if (row.email !== null) out.email = row.email;
  if (row.role !== null) out.role = row.role;
  else if (row.role_stored_null === true) out.role = null;

  if (row.session_version !== null) {
    out.session_version = Number(row.session_version);
  } else if (row.session_version_stored_null === true) {
    out.session_version = null;
  }

  if (
    row.scope_kind !== null ||
    row.scope_region_ids !== null ||
    row.scope_country_codes !== null
  ) {
    const scope: Record<string, unknown> = {};
    if (row.scope_kind !== null) scope.kind = row.scope_kind;
    if (row.scope_region_ids !== null) {
      scope.regionIds = [...row.scope_region_ids];
    }
    if (row.scope_country_codes !== null) {
      scope.countryCodes = [...row.scope_country_codes];
    }
    out.scope = scope;
  }

  if (row.extra !== null) {
    Object.assign(out, row.extra);
  }

  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;

  return out as AdminScopeAccountRow;
}

/**
 * `AdminScopePort` on PostgreSQL (`admin_regions` migration `0044`,
 * `user_admins` migrations `0019` + `0043`).
 */
export class PostgresAdminScopeAdapter extends AdminScopePort {
  private readonly executor: PgQueryExecutor;
  private readonly regionsTable: ReturnType<typeof pgTable>;
  private readonly userAdminsTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.executor = toPgExecutor(connection);
    this.regionsTable = pgTable('admin_regions', schema);
    this.userAdminsTable = pgTable('user_admins', schema);
  }

  async seedRegion(region: AdminRegionRecord): Promise<void> {
    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date())!;
    const countryCodes = [...region.countryCodes];
    await this.executor.execute(pgSql`
      INSERT INTO ${this.regionsTable} (
        id, slug, label, country_codes, created_at, updated_at
      ) VALUES (
        ${id},
        ${region.slug},
        ${region.label},
        ${countryCodes}::text[],
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (slug) DO NOTHING
    `);
  }

  async listRegions(): Promise<AdminRegionRow[]> {
    const rows = await this.executor.query<PgRegionRow>(pgSql`
      SELECT
        id,
        slug,
        label,
        country_codes,
        ${utcCol('created_at')},
        ${utcCol('updated_at')}
      FROM ${this.regionsTable}
      ORDER BY slug ASC
    `);
    return rows.map(decodeRegionRow);
  }

  async findStoredAdmin(id: string): Promise<AdminScopeAccountRow | null> {
    const hex = requireObjectIdHex(id, 'UserAdmin._id');
    const row = await this.executor.queryOne<PgAdminRow>(pgSql`
      SELECT
        id,
        username,
        email,
        session_version,
        session_version_stored_null,
        role,
        role_stored_null,
        scope_kind,
        scope_region_ids,
        scope_country_codes,
        extra,
        ${utcCol('created_at')},
        ${utcCol('updated_at')}
      FROM ${this.userAdminsTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeStoredAdmin(row) : null;
  }
}
