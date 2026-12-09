import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  POSTBACK_TRUST_QUARANTINE_REASONS,
  QUARANTINE_STATUS,
} from 'src/involve/postback-attribution';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';

import {
  OPEN_CLAIM_STATUSES,
  REJECTED_REREAD_DAYS,
  rereadWindowStart,
} from './involve-reconciliation-cohorts';
import {
  WithdrawCronjobPort,
  type StoredInvolveConversionRow,
} from './withdraw-cronjob.port';

const AWAITING_PAYMENT_PURCHASE_FLOOR = new Date(Date.UTC(2026, 9, 1));

type CohortSqlRow = {
  cohort: string;
};

type ClaimSqlRow = {
  purchase_month_utc: string | null;
  purchase_date_legacy: string | null;
};

type StoredInvolveSqlRow = {
  id: string;
  id_kind: string | null;
  conversion_id: string;
  conversion_status: string;
  updated_at_utc: string | null;
  source: string | null;
  source_kind: string | null;
  datetime_conversion_utc: string | null;
  datetime_conversion_kind: string | null;
  partner_approved_at_utc: string | null;
  partner_paid_at_utc: string | null;
  partner_status: string | null;
  offer_name: string;
  quest_synthetic_reward: boolean | null;
  partner_reversal_open_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_NO_ZONE_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;

function parsePurchaseDateLegacyUtc(raw: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let normalized = trimmed;
  if (DATE_ONLY_RE.test(trimmed)) {
    normalized = `${trimmed}T00:00:00.000Z`;
  } else if (ISO_NO_ZONE_RE.test(trimmed)) {
    normalized = `${trimmed}Z`;
  }

  const parsed = new Date(normalized);
  if (!Number.isFinite(parsed.getTime())) return null;
  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function mapStoredInvolveRow(
  row: StoredInvolveSqlRow,
): StoredInvolveConversionRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);

  const out: StoredInvolveConversionRow = {
    _id: row.id_kind === 'text' ? row.id : new Types.ObjectId(row.id),
  };

  if (!absent.has('conversion_id')) {
    out.conversion_id = Number(row.conversion_id);
  }
  if (!absent.has('conversion_status')) {
    if (nulls.has('conversion_status')) {
      out.conversion_status = null;
    } else {
      out.conversion_status = row.conversion_status;
    }
  }
  if (!absent.has('updatedAt')) {
    if (row.updated_at_utc !== null) {
      out.updatedAt = new Date(row.updated_at_utc);
    } else if (nulls.has('updatedAt')) {
      out.updatedAt = null;
    }
  }
  if (!absent.has('source')) {
    if (row.source_kind === 'null' || nulls.has('source')) {
      out.source = null;
    } else if (row.source !== null) {
      out.source = row.source;
    }
  }
  if (!absent.has('datetime_conversion')) {
    if (
      row.datetime_conversion_kind === null &&
      row.datetime_conversion_utc !== null
    ) {
      out.datetime_conversion = new Date(row.datetime_conversion_utc);
    } else if (nulls.has('datetime_conversion')) {
      out.datetime_conversion = null;
    }
  }
  if (!absent.has('partner_approved_at')) {
    if (row.partner_approved_at_utc !== null) {
      out.partner_approved_at = new Date(row.partner_approved_at_utc);
    } else if (nulls.has('partner_approved_at')) {
      out.partner_approved_at = null;
    }
  }
  if (!absent.has('partner_paid_at')) {
    if (row.partner_paid_at_utc !== null) {
      out.partner_paid_at = new Date(row.partner_paid_at_utc);
    } else if (nulls.has('partner_paid_at')) {
      out.partner_paid_at = null;
    }
  }
  if (!absent.has('partner_status')) {
    if (row.partner_status !== null) {
      out.partner_status = row.partner_status;
    } else if (nulls.has('partner_status')) {
      out.partner_status = null;
    }
  }
  if (!absent.has('offer_name')) {
    if (nulls.has('offer_name')) {
      out.offer_name = null;
    } else {
      out.offer_name = row.offer_name;
    }
  }
  if (!absent.has('quest_synthetic_reward')) {
    if (row.quest_synthetic_reward !== null) {
      out.quest_synthetic_reward = row.quest_synthetic_reward;
    } else if (nulls.has('quest_synthetic_reward')) {
      out.quest_synthetic_reward = null;
    }
  }
  if (!absent.has('partner_reversal_open_at')) {
    if (row.partner_reversal_open_at_utc !== null) {
      out.partner_reversal_open_at = new Date(row.partner_reversal_open_at_utc);
    } else if (nulls.has('partner_reversal_open_at')) {
      out.partner_reversal_open_at = null;
    }
  }

  return out;
}

/** PostgreSQL adapter for {@link WithdrawCronjobPort} via direct `pg` SQL. */
export class PostgresWithdrawCronjobAdapter extends WithdrawCronjobPort {
  private readonly db: PgQueryExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly missionOrdersTable: PgRawSql;

  constructor(
    connection: PgConnection,
    private readonly withMissionOrders = true,
    schemaName?: string,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.conversionsTable = pgTable('conversions', schemaName);
    this.missionOrdersTable = pgTable('mission_orders', schemaName);
  }

  async pendingInvolveCohorts(): Promise<string[]> {
    const rows = await this.db.query<CohortSqlRow>(
      pgSql`SELECT DISTINCT to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM') AS cohort
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'pending'
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
              AND NOT ('conversion_status' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
              AND (source = 'involve' OR source IS NULL)
              AND conversion_id > 0
              AND datetime_conversion_kind IS NULL
            ORDER BY cohort ASC`,
    );
    return rows.map((r) => r.cohort);
  }

  async recentFinalInvolveCohorts(
    statuses: readonly string[],
    changedSince: Date,
  ): Promise<string[]> {
    const rows = await this.db.query<CohortSqlRow>(
      pgSql`SELECT DISTINCT to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM') AS cohort
            FROM ${this.conversionsTable}
            WHERE conversion_status = ANY(${[...statuses]}::text[])
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
              AND NOT ('conversion_status' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
              AND (source = 'involve' OR source IS NULL)
              AND conversion_id > 0
              AND datetime_conversion_kind IS NULL
              AND updated_at >= ${changedSince.toISOString()}::timestamptz
            ORDER BY cohort ASC`,
    );
    return rows.map((r) => r.cohort);
  }

  async openNotPendingInvolveCohorts(): Promise<string[]> {
    const rows = await this.db.query<CohortSqlRow>(
      pgSql`SELECT DISTINCT to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM') AS cohort
            FROM ${this.conversionsTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND conversion_id > 0
              AND datetime_conversion_kind IS NULL
              AND (
                (
                  NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
                  AND NOT ('conversion_status' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
                  AND conversion_status IN ('processing', '')
                )
                OR 'conversion_status' = ANY(COALESCE(stored_absent_keys, '{}'::text[]))
                OR 'conversion_status' = ANY(COALESCE(stored_null_keys, '{}'::text[]))
                OR (
                  conversion_status = ${QUARANTINE_STATUS}
                  AND flag_reason = ANY(${[...POSTBACK_TRUST_QUARANTINE_REASONS]}::text[])
                )
              )
            ORDER BY cohort ASC`,
    );
    return rows.map((r) => r.cohort);
  }

  async awaitingPaymentInvolveCohorts(now: Date): Promise<string[]> {
    const takeBackCutoff = rereadWindowStart(now, REJECTED_REREAD_DAYS);
    const rows = await this.db.query<CohortSqlRow>(
      pgSql`SELECT DISTINCT to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM') AS cohort
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'approved'
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
              AND NOT ('conversion_status' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
              AND (source = 'involve' OR source IS NULL)
              AND conversion_id > 0
              AND partner_paid_at IS NULL
              AND (partner_status IS NULL OR partner_status <> 'paid')
              AND datetime_conversion_kind IS NULL
              AND (
                partner_reversal_open_at IS NULL
                OR partner_reversal_open_at >= ${takeBackCutoff.toISOString()}::timestamptz
              )
              AND COALESCE(quest_synthetic_reward, false) IS NOT TRUE
              AND (
                'offer_name' = ANY(COALESCE(stored_absent_keys, '{}'::text[]))
                OR 'offer_name' = ANY(COALESCE(stored_null_keys, '{}'::text[]))
                OR offer_name <> ALL(${[...SYNTHETIC_PAYOUT_OFFER_NAMES]}::text[])
              )
              AND (
                partner_approved_at IS NOT NULL
                OR datetime_conversion >= ${AWAITING_PAYMENT_PURCHASE_FLOOR.toISOString()}::timestamptz
              )
            ORDER BY cohort ASC`,
    );
    return rows.map((r) => r.cohort);
  }

  async openClaimCohorts(): Promise<string[]> {
    if (!this.withMissionOrders) return [];
    const rows = await this.db.query<ClaimSqlRow>(
      pgSql`SELECT
              CASE
                WHEN purchase_date_kind = 'date' AND purchase_date IS NOT NULL
                  THEN to_char(purchase_date AT TIME ZONE 'UTC', 'YYYY-MM')
                ELSE NULL
              END AS purchase_month_utc,
              purchase_date_legacy
            FROM ${this.missionOrdersTable}
            WHERE status = ANY(${[...OPEN_CLAIM_STATUSES]}::text[])`,
    );
    const months = new Set<string>();
    for (const row of rows) {
      const month =
        row.purchase_month_utc ??
        parsePurchaseDateLegacyUtc(row.purchase_date_legacy);
      if (month) months.add(month);
    }
    return [...months].sort();
  }

  async storedInvolveRows(
    ids: readonly number[],
  ): Promise<StoredInvolveConversionRow[]> {
    const finiteIds = ids.filter((id) => Number.isFinite(id));
    const rows = await this.db.query<StoredInvolveSqlRow>(
      pgSql`SELECT
              id,
              id_kind,
              conversion_id::text,
              conversion_status,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              source,
              source_kind,
              to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_utc,
              datetime_conversion_kind,
              to_char(partner_approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_approved_at_utc,
              to_char(partner_paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_paid_at_utc,
              partner_status,
              offer_name,
              quest_synthetic_reward,
              to_char(partner_reversal_open_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_reversal_open_at_utc,
              stored_absent_keys,
              stored_null_keys
            FROM ${this.conversionsTable}
            WHERE conversion_id = ANY(${finiteIds}::numeric[])
              AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
              AND (source = 'involve' OR source IS NULL)`,
    );
    return rows.map(mapStoredInvolveRow);
  }
}
