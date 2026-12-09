import { Types } from 'mongoose';

import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AdminAccessRequestsPort,
  type AdminAccessRequestRow,
  type AdminAccessRequestStatus,
  type ApproveAccessRequestInput,
  type CreatePendingAccessRequestInput,
  type RejectAccessRequestInput,
} from './admin-access-requests.port';

const TABLE = 'admin_access_requests';

type AccessRequestSqlRow = {
  id: string;
  email: string;
  display_name: string | null;
  purpose: string;
  requested_role: string;
  requested_markets: string[] | null;
  status: AdminAccessRequestStatus;
  reviewed_by_id: string | null;
  reviewed_by_label: string | null;
  reviewed_at: string | Date | null;
  review_note: string | null;
  granted_role: string | null;
  granted_scope_kind: string | null;
  granted_scope_region_ids: string[] | null;
  granted_scope_country_codes: string[] | null;
  created_at: string | Date;
  updated_at: string | Date;
};

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

function toRow(row: AccessRequestSqlRow): AdminAccessRequestRow {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    purpose: row.purpose,
    requestedRole: row.requested_role,
    requestedMarkets: Array.isArray(row.requested_markets)
      ? row.requested_markets
      : [],
    status: row.status,
    reviewedById: row.reviewed_by_id,
    reviewedByLabel: row.reviewed_by_label,
    reviewedAt: row.reviewed_at ? toDate(row.reviewed_at) : null,
    reviewNote: row.review_note,
    grantedRole: row.granted_role,
    grantedScopeKind: row.granted_scope_kind,
    grantedScopeRegionIds: row.granted_scope_region_ids,
    grantedScopeCountryCodes: row.granted_scope_country_codes,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

export class PostgresAdminAccessRequestsAdapter extends AdminAccessRequestsPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async findLatestByEmail(
    email: string,
  ): Promise<AdminAccessRequestRow | null> {
    const normalized = String(email).trim().toLowerCase();
    if (!normalized) return null;
    const row = await this.db.queryOne<AccessRequestSqlRow>(
      pgSql`SELECT *
            FROM ${this.table}
            WHERE lower(email) = ${normalized}
            ORDER BY created_at DESC, id DESC
            LIMIT 1`,
    );
    return row ? toRow(row) : null;
  }

  async findById(id: string): Promise<AdminAccessRequestRow | null> {
    const normalizedId = String(id).trim();
    if (!normalizedId) return null;
    const row = await this.db.queryOne<AccessRequestSqlRow>(
      pgSql`SELECT *
            FROM ${this.table}
            WHERE id = ${normalizedId}
            LIMIT 1`,
    );
    return row ? toRow(row) : null;
  }

  async findByIdForUpdate(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow | null> {
    const normalizedId = String(id).trim();
    if (!normalizedId) return null;
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<AccessRequestSqlRow>(
      pgSql`SELECT *
            FROM ${this.table}
            WHERE id = ${normalizedId}
            FOR UPDATE`,
    );
    return row ? toRow(row) : null;
  }

  async upsertPending(
    input: CreatePendingAccessRequestInput,
    tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow> {
    const id = new Types.ObjectId().toHexString();
    const email = input.email.trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<AccessRequestSqlRow>(
      pgSql`INSERT INTO ${this.table} (
              id, email, display_name, purpose, requested_role,
              requested_markets, status, created_at, updated_at
            ) VALUES (
              ${id}, ${email}, ${input.displayName}, ${input.purpose},
              ${input.requestedRole}, ${input.requestedMarkets}::text[],
              'pending', ${nowIso}::timestamptz, ${nowIso}::timestamptz
            )
            ON CONFLICT (lower(email)) WHERE status = 'pending' DO UPDATE
            SET display_name = COALESCE(EXCLUDED.display_name, ${this.table}.display_name),
                purpose = EXCLUDED.purpose,
                requested_role = EXCLUDED.requested_role,
                requested_markets = EXCLUDED.requested_markets,
                updated_at = EXCLUDED.updated_at
            RETURNING *`,
    );
    return toRow(row!);
  }

  async listByStatus(
    status: AdminAccessRequestStatus | 'all',
    limit: number,
  ): Promise<AdminAccessRequestRow[]> {
    const boundedLimit = Math.min(Math.max(limit, 1), 100);
    const rows =
      status === 'all'
        ? await this.db.query<AccessRequestSqlRow>(
            pgSql`SELECT *
                  FROM ${this.table}
                  ORDER BY
                    CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
                    created_at DESC,
                    id DESC
                  LIMIT ${boundedLimit}`,
          )
        : await this.db.query<AccessRequestSqlRow>(
            pgSql`SELECT *
                  FROM ${this.table}
                  WHERE status = ${status}
                  ORDER BY created_at DESC, id DESC
                  LIMIT ${boundedLimit}`,
          );
    return rows.map(toRow);
  }

  async markApproved(
    input: ApproveAccessRequestInput,
    tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow | null> {
    const nowIso = new Date().toISOString();
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<AccessRequestSqlRow>(
      pgSql`UPDATE ${this.table}
            SET status = 'approved',
                reviewed_by_id = ${input.reviewedById},
                reviewed_by_label = ${input.reviewedByLabel},
                reviewed_at = ${nowIso}::timestamptz,
                review_note = ${input.reviewNote},
                granted_role = ${input.grantedRole},
                granted_scope_kind = ${input.grantedScope.kind},
                granted_scope_region_ids = ${input.grantedScope.regionIds ?? []}::text[],
                granted_scope_country_codes = ${input.grantedScope.countryCodes ?? []}::text[],
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${input.id} AND status = 'pending'
            RETURNING *`,
    );
    return row ? toRow(row) : null;
  }

  async markRejected(
    input: RejectAccessRequestInput,
    tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow | null> {
    const nowIso = new Date().toISOString();
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<AccessRequestSqlRow>(
      pgSql`UPDATE ${this.table}
            SET status = 'rejected',
                reviewed_by_id = ${input.reviewedById},
                reviewed_by_label = ${input.reviewedByLabel},
                reviewed_at = ${nowIso}::timestamptz,
                review_note = ${input.reviewNote},
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${input.id} AND status = 'pending'
            RETURNING *`,
    );
    return row ? toRow(row) : null;
  }
}
