import { Injectable } from '@nestjs/common';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import type { PartnerRereadPartner } from './partner-reread-health';
import {
  PartnerRereadHealthPort,
  type PartnerRereadHealthStoredRow,
  type PartnerRereadHealthWrite,
  type StoredFailedOrder,
} from './partner-reread-health.port';

type HealthSqlRow = {
  id: string;
  consecutive_failures: number;
  consecutive_zero_row_runs: number;
  first_zero_row_utc: string | null;
  last_outcome: string | null;
  last_reason: string | null;
  dropped_no_currency: number;
  failed_orders: unknown;
  extra: Record<string, unknown> | null;
};

const WRITTEN_KEYS = new Set<string>([
  'consecutive_failures',
  'consecutive_zero_row_runs',
  'first_zero_row_at',
  'last_outcome',
  'last_reason',
  'dropped_no_currency',
  'failed_orders',
]);

function hydrateFailedOrders(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const entry = { ...(item as Record<string, unknown>) };
    if (typeof entry.last_failed_at === 'string') {
      entry.last_failed_at = new Date(entry.last_failed_at);
    }
    return entry as StoredFailedOrder;
  });
}

function mapHealthRow(row: HealthSqlRow): PartnerRereadHealthStoredRow {
  const extra = row.extra ?? {};
  const rawOverrides =
    extra.__raw && typeof extra.__raw === 'object'
      ? (extra.__raw as Record<string, unknown>)
      : null;
  const absentKeys = Array.isArray(extra.__absent_keys)
    ? new Set(extra.__absent_keys.map(String))
    : new Set<string>();

  const out: Record<string, unknown> = {
    _id: row.id,
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw' || k === '__absent_keys') continue;
    out[k] = v;
  }

  if (!absentKeys.has('consecutive_failures')) {
    out.consecutive_failures =
      rawOverrides && 'consecutive_failures' in rawOverrides
        ? rawOverrides.consecutive_failures
        : Number(row.consecutive_failures);
  }
  if (!absentKeys.has('consecutive_zero_row_runs')) {
    out.consecutive_zero_row_runs = Number(row.consecutive_zero_row_runs);
  }
  if (!absentKeys.has('first_zero_row_at')) {
    out.first_zero_row_at =
      row.first_zero_row_utc !== null ? new Date(row.first_zero_row_utc) : null;
  }
  if (!absentKeys.has('last_outcome')) {
    if (rawOverrides && 'last_outcome' in rawOverrides) {
      out.last_outcome = rawOverrides.last_outcome;
    } else if (row.last_outcome !== null) {
      out.last_outcome = row.last_outcome;
    }
  }
  if (!absentKeys.has('last_reason')) {
    out.last_reason = row.last_reason;
  }
  if (!absentKeys.has('dropped_no_currency')) {
    out.dropped_no_currency = Number(row.dropped_no_currency);
  }
  if (!absentKeys.has('failed_orders') && row.failed_orders !== null) {
    out.failed_orders = hydrateFailedOrders(row.failed_orders);
  }

  if (rawOverrides) {
    for (const [k, v] of Object.entries(rawOverrides)) {
      out[k] = v;
    }
  }

  return out as PartnerRereadHealthStoredRow;
}

/**
 * `PartnerRereadHealthPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `partner_reread_health` (`0057_admin_point_withdraw_tables.sql`).
 */
@Injectable()
export class PostgresPartnerRereadHealthAdapter extends PartnerRereadHealthPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('partner_reread_health', schema);
  }

  async findHealth(
    partner: PartnerRereadPartner,
  ): Promise<PartnerRereadHealthStoredRow | null> {
    const row = await this.db.queryOne<HealthSqlRow>(
      pgSql`SELECT
              id,
              consecutive_failures,
              consecutive_zero_row_runs,
              to_char(first_zero_row_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first_zero_row_utc,
              last_outcome,
              last_reason,
              dropped_no_currency,
              failed_orders,
              extra
            FROM ${this.table}
            WHERE id = ${partner}`,
    );
    return row ? mapHealthRow(row) : null;
  }

  async writeHealth(
    partner: PartnerRereadPartner,
    fields: PartnerRereadHealthWrite,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const firstZeroIso = fields.first_zero_row_at
      ? fields.first_zero_row_at.toISOString()
      : null;
    const hasFailedOrders = fields.failed_orders !== undefined;
    const failedOrdersJson = hasFailedOrders
      ? JSON.stringify(fields.failed_orders)
      : null;

    const failedOrdersUpdate = hasFailedOrders
      ? pgSql`failed_orders = EXCLUDED.failed_orders,`
      : pgSql``;

    const writtenKeysArray = [...WRITTEN_KEYS];

    await this.db.execute(
      pgSql`INSERT INTO ${this.table} (
              id,
              consecutive_failures,
              consecutive_zero_row_runs,
              first_zero_row_at,
              last_outcome,
              last_reason,
              dropped_no_currency,
              failed_orders,
              created_at,
              updated_at
            ) VALUES (
              ${partner},
              ${fields.consecutive_failures},
              ${fields.consecutive_zero_row_runs},
              ${firstZeroIso}::timestamptz,
              ${fields.last_outcome},
              ${fields.last_reason},
              ${fields.dropped_no_currency},
              ${failedOrdersJson}::jsonb,
              ${nowIso}::timestamptz,
              ${nowIso}::timestamptz
            )
            ON CONFLICT (id) DO UPDATE SET
              consecutive_failures = EXCLUDED.consecutive_failures,
              consecutive_zero_row_runs = EXCLUDED.consecutive_zero_row_runs,
              first_zero_row_at = EXCLUDED.first_zero_row_at,
              last_outcome = EXCLUDED.last_outcome,
              last_reason = EXCLUDED.last_reason,
              dropped_no_currency = EXCLUDED.dropped_no_currency,
              ${failedOrdersUpdate}
              updated_at = EXCLUDED.updated_at,
              extra = CASE
                WHEN ${this.table}.extra IS NULL THEN NULL
                ELSE jsonb_strip_nulls(
                  ${this.table}.extra || jsonb_build_object(
                    '__absent_keys',
                    CASE
                      WHEN ${this.table}.extra ? '__absent_keys'
                        THEN to_jsonb(ARRAY(
                          SELECT v
                          FROM jsonb_array_elements_text(${this.table}.extra -> '__absent_keys') AS v
                          WHERE v <> ALL(${writtenKeysArray}::text[])
                            OR (v = 'failed_orders' AND ${hasFailedOrders} IS NOT TRUE)
                        ))
                      ELSE NULL
                    END,
                    '__raw',
                    NULL
                  )
                )
              END`,
    );
  }
}
