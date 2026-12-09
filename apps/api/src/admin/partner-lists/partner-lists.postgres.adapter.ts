import { Injectable } from '@nestjs/common';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  PartnerListsPort,
  type PartnerFeedBaselineRow,
  type PartnerListAcceptance,
} from './partner-lists.port';

const BASELINE_SELECT_COLS = pgRaw(
  `id,
   last_good_count,
   to_char(last_good_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_good_at,
   last_refused_count,
   to_char(last_refused_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_refused_at,
   last_refused_why,
   accepted_count,
   accepted_previous_count,
   to_char(accepted_refused_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS accepted_refused_at,
   to_char(accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS accepted_at,
   accepted_by_id,
   accepted_by_label,
   accepted_reason,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
   version,
   raw_fields`,
);

const OVERWRITTEN_RAW_KEYS = [
  'last_good_count',
  'last_good_at',
  'accepted_count',
  'accepted_previous_count',
  'accepted_refused_at',
  'accepted_at',
  'accepted_by_id',
  'accepted_by_label',
  'accepted_reason',
  'updatedAt',
];

type BaselineSqlRow = {
  id: string;
  last_good_count: number | null;
  last_good_at: string | null;
  last_refused_count: number | null;
  last_refused_at: string | null;
  last_refused_why: string | null;
  accepted_count: number | null;
  accepted_previous_count: number | null;
  accepted_refused_at: string | null;
  accepted_at: string | null;
  accepted_by_id: string | null;
  accepted_by_label: string | null;
  accepted_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
  raw_fields: unknown;
};

function rowToBaseline(row: BaselineSqlRow): PartnerFeedBaselineRow {
  const out: Record<string, unknown> = { _id: row.id };
  if (row.last_good_count !== null) {
    out.last_good_count = Number(row.last_good_count);
  }
  if (row.last_good_at !== null) {
    out.last_good_at = new Date(row.last_good_at);
  }
  if (row.last_refused_count !== null) {
    out.last_refused_count = Number(row.last_refused_count);
  }
  if (row.last_refused_at !== null) {
    out.last_refused_at = new Date(row.last_refused_at);
  }
  if (row.last_refused_why !== null) {
    out.last_refused_why = row.last_refused_why;
  }
  if (row.accepted_count !== null) {
    out.accepted_count = Number(row.accepted_count);
  }
  if (row.accepted_previous_count !== null) {
    out.accepted_previous_count = Number(row.accepted_previous_count);
  }
  if (row.accepted_refused_at !== null) {
    out.accepted_refused_at = new Date(row.accepted_refused_at);
  }
  if (row.accepted_at !== null) {
    out.accepted_at = new Date(row.accepted_at);
  }
  if (row.accepted_by_id !== null) {
    out.accepted_by_id = row.accepted_by_id;
  }
  if (row.accepted_by_label !== null) {
    out.accepted_by_label = row.accepted_by_label;
  }
  if (row.accepted_reason !== null) {
    out.accepted_reason = row.accepted_reason;
  }
  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  }
  if (row.version !== null) {
    out.__v = Number(row.version);
  }
  if (
    row.raw_fields &&
    typeof row.raw_fields === 'object' &&
    !Array.isArray(row.raw_fields)
  ) {
    Object.assign(out, row.raw_fields);
  }
  return out as PartnerFeedBaselineRow;
}

/**
 * `PartnerListsPort` on PostgreSQL (`0036_partner_feed_baselines.sql`).
 */
@Injectable()
export class PostgresPartnerListsAdapter extends PartnerListsPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('partner_feed_baselines', schema);
  }

  async listBaselines(
    sources: readonly string[],
  ): Promise<PartnerFeedBaselineRow[]> {
    const rows = await this.db.query<BaselineSqlRow>(
      pgSql`SELECT ${BASELINE_SELECT_COLS}
            FROM ${this.table}
            WHERE id = ANY(${[...sources]}::text[])`,
    );
    return rows.map(rowToBaseline);
  }

  async readBaseline(
    source: string,
    tx: TransactionToken | null,
  ): Promise<PartnerFeedBaselineRow | null> {
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<BaselineSqlRow>(
      pgSql`SELECT ${BASELINE_SELECT_COLS}
            FROM ${this.table}
            WHERE id = ${source}`,
    );
    return row ? rowToBaseline(row) : null;
  }

  async acceptRefusedList(
    source: string,
    acceptance: PartnerListAcceptance,
    tx: TransactionToken,
  ): Promise<'accepted' | 'stale'> {
    const exec = postgresExecutorOf(tx);
    const refusedAtIso = acceptance.refusedAt.toISOString();
    const acceptedAtIso = acceptance.acceptedAt.toISOString();
    const updatedAtIso = new Date().toISOString();
    const prevNullPatch =
      acceptance.previousCount === null
        ? JSON.stringify({ accepted_previous_count: null })
        : '{}';

    const updated = await exec.execute(
      pgSql`UPDATE ${this.table}
            SET last_good_count = ${acceptance.refusedCount}::double precision,
                last_good_at = ${refusedAtIso}::timestamptz,
                accepted_count = ${acceptance.refusedCount}::double precision,
                accepted_previous_count = ${acceptance.previousCount}::double precision,
                accepted_refused_at = ${refusedAtIso}::timestamptz,
                accepted_at = ${acceptedAtIso}::timestamptz,
                accepted_by_id = ${acceptance.acceptedById.slice(0, 128)},
                accepted_by_label = ${acceptance.acceptedByLabel.slice(0, 320)},
                accepted_reason = ${acceptance.reason},
                updated_at = ${updatedAtIso}::timestamptz,
                raw_fields = NULLIF(
                  COALESCE(raw_fields - ${OVERWRITTEN_RAW_KEYS}::text[], '{}'::jsonb)
                  || ${prevNullPatch}::jsonb,
                  '{}'::jsonb
                )
            WHERE id = ${source}
              AND last_refused_at = ${refusedAtIso}::timestamptz
              AND last_refused_count = ${acceptance.refusedCount}::double precision
              AND last_refused_why = 'short_list'
              AND (
                last_good_at < ${refusedAtIso}::timestamptz
                OR (
                  last_good_at IS NULL
                  AND (
                    raw_fields IS NULL
                    OR NOT (raw_fields ? 'last_good_at')
                    OR jsonb_typeof(raw_fields -> 'last_good_at') = 'null'
                  )
                )
              )`,
    );
    return updated === 1 ? 'accepted' : 'stale';
  }
}
