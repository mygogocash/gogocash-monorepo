import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  parseIsoDateOrNull,
  utcCol,
} from 'src/involve/involve-deeplink.postgres';
import { MULTI_LINK_PARTNER_SOURCES } from 'src/affiliate/multi-link-brands';
import { MISSING_ORDER_PARTNER_ANSWER_DAYS } from 'src/offer/missing-order-claim-window';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';

import {
  DailyReportPort,
  type ClaimDueGroup,
  type ClaimGroup,
  type ClaimGroupNames,
  type ClaimNoAnswerGroup,
  type OrderConfirmationRow,
  type PartnerRefreshOffer,
} from './daily-report.port';

const DAY_MS = 24 * 60 * 60 * 1000;
const MEMBER_TAG_PATTERN = '^user_id:[0-9a-fA-F]{24}$';

type ClaimAggregateSqlRow = {
  count: number | string;
  group_date: string | null;
  snapshot_obj: { name?: unknown; source?: unknown } | null;
  offer_name: string | null;
  offer_name_display: string | null;
  offer_source: string | null;
};

function groupNamesFromSqlRow(row: ClaimAggregateSqlRow): ClaimGroupNames {
  const snap =
    row.snapshot_obj && typeof row.snapshot_obj === 'object'
      ? row.snapshot_obj
      : null;
  return {
    snapshotName: typeof snap?.name === 'string' ? snap.name : null,
    snapshotSource: typeof snap?.source === 'string' ? snap.source : null,
    offerName: row.offer_name_display ?? row.offer_name ?? null,
    offerSource: row.offer_source ?? null,
  };
}

/**
 * `DailyReportPort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6401 Part 8).
 * Read-only queries over `mission_orders`, `offers`, and `conversions`.
 */
export class PostgresDailyReportAdapter extends DailyReportPort {
  private readonly db: PgPoolExecutor;
  private readonly claimsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;

  constructor(pool: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.claimsTable = pgTable('mission_orders', schema);
    this.offersTable = pgTable('offers', schema);
    this.conversionsTable = pgTable('conversions', schema);
  }

  private async runClaimGroupQuery(
    whereSql: PgSqlFragment,
    dateCol: 'created_at' | 'purchase_date' | 'partner_submitted_at',
    orderSql: PgSqlFragment,
  ): Promise<ClaimAggregateSqlRow[]> {
    const colRef = pgRaw(`m.${dateCol}`);
    const groupDateCol = pgRaw(utcCol('g.group_date', 'group_date'));
    return this.db.query<ClaimAggregateSqlRow>(
      pgSql`WITH grouped AS (
              SELECT m.offer_id,
                     COUNT(*)::int AS count,
                     MIN(${colRef}) AS group_date,
                     (ARRAY_AGG(m.offer_snapshot ORDER BY m.id ASC))[1] AS snapshot_obj
              FROM ${this.claimsTable} m
              WHERE ${whereSql}
              GROUP BY m.offer_id
            )
            SELECT g.count,
                   ${groupDateCol},
                   g.snapshot_obj,
                   o.offer_name,
                   o.offer_name_display,
                   o.source AS offer_source
            FROM grouped g
            LEFT JOIN ${this.offersTable} o ON o.id = g.offer_id
            ORDER BY ${orderSql}`,
    );
  }

  async unsentClaimGroups(): Promise<ClaimGroup[]> {
    const rows = await this.runClaimGroupQuery(
      pgSql`m.status = 'pending'`,
      'created_at',
      pgSql`g.count DESC, g.group_date ASC NULLS FIRST`,
    );
    return rows.map((row) => ({
      count: Number(row.count),
      oldest: parseIsoDateOrNull(row.group_date),
      ...groupNamesFromSqlRow(row),
    }));
  }

  async dueClaimGroups(
    purchasedFrom: Date,
    purchasedBefore: Date,
  ): Promise<ClaimDueGroup[]> {
    const fromIso = purchasedFrom.toISOString();
    const beforeIso = purchasedBefore.toISOString();
    const rows = await this.runClaimGroupQuery(
      pgSql`m.status = 'pending'
            AND m.purchase_date IS NOT NULL
            AND m.purchase_date >= ${fromIso}::timestamptz
            AND m.purchase_date < ${beforeIso}::timestamptz
            AND m.partner_record_status IS NULL`,
      'purchase_date',
      pgSql`g.group_date ASC NULLS FIRST, g.count DESC`,
    );
    return rows.map((row) => ({
      count: Number(row.count),
      firstPurchase: parseIsoDateOrNull(row.group_date),
      ...groupNamesFromSqlRow(row),
    }));
  }

  async unansweredClaimGroups(now: Date): Promise<ClaimNoAnswerGroup[]> {
    const cutoffIso = new Date(
      now.getTime() - MISSING_ORDER_PARTNER_ANSWER_DAYS * DAY_MS,
    ).toISOString();
    const rows = await this.runClaimGroupQuery(
      pgSql`m.status IN ('under_review', 'investigating')
            AND m.partner_submitted_at IS NOT NULL
            AND m.partner_submitted_at <= ${cutoffIso}::timestamptz
            AND m.partner_record_status IS NULL`,
      'partner_submitted_at',
      pgSql`g.group_date ASC NULLS FIRST, g.count DESC`,
    );
    return rows.map((row) => ({
      count: Number(row.count),
      oldestSent: parseIsoDateOrNull(row.group_date),
      ...groupNamesFromSqlRow(row),
    }));
  }

  async partnerRefreshOffers(): Promise<PartnerRefreshOffer[]> {
    const sources = [...MULTI_LINK_PARTNER_SOURCES];
    const syncedAtCol = pgRaw(utcCol('partner_last_synced_at'));
    const updatedAtCol = pgRaw(utcCol('updated_at'));

    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT id, brand_id, brand_id_kind, source, source_kind, offer_id, offer_name, offer_name_display,
                   countries, countries_iso, is_global, disabled, disabled_text, status,
                   partner_availability, cashback_allowed, ${syncedAtCol},
                   partner_last_sync_state, partner_last_sync_error,
                   ${updatedAtCol}, stored_null_keys
            FROM ${this.offersTable}
            WHERE disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
              AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
              AND (cashback_allowed IS NULL OR cashback_allowed <> false)
              AND source = ANY(${sources}::text[])
              AND (source_kind IS NULL OR source_kind = 'string')
              AND brand_id IS NOT NULL
              AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')`,
    );

    return rows.map((row) => {
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = {
        _id: String(row.id),
        brand_id: String(row.brand_id),
      };
      const copy = (
        dbKey: string,
        kind: 'raw' | 'number' | 'date' = 'raw',
        outKey = dbKey,
      ) => {
        const val = row[dbKey];
        if (val !== null && val !== undefined) {
          if (kind === 'number') out[outKey] = Number(val);
          else if (kind === 'date') {
            const parsed = parseIsoDateOrNull(val);
            if (parsed !== null) out[outKey] = parsed;
          } else {
            out[outKey] = val;
          }
        } else if (nullKeys.has(outKey) || nullKeys.has(dbKey)) {
          out[outKey] = null;
        }
      };

      copy('source');
      copy('offer_id', 'number');
      copy('offer_name');
      copy('offer_name_display');
      copy('countries');
      copy('countries_iso');
      copy('is_global');
      if (row.disabled !== null && row.disabled !== undefined) {
        out.disabled = row.disabled;
      } else if (nullKeys.has('disabled')) {
        out.disabled = null;
      } else if (typeof row.disabled_text === 'string') {
        out.disabled = row.disabled_text;
      }
      copy('status');
      copy('partner_availability');
      copy('cashback_allowed');
      copy('partner_last_synced_at', 'date');
      copy('partner_last_sync_state');
      copy('partner_last_sync_error');
      copy('updated_at', 'date', 'updatedAt');
      return out as PartnerRefreshOffer;
    });
  }

  async countOwedPurchasesOutsideWindow(
    now: Date,
    windowDays: number,
  ): Promise<number> {
    const days = Math.max(1, Math.floor(windowDays));
    const cutoffIso = new Date(now.getTime() - days * DAY_MS).toISOString();
    const nowIso = now.toISOString();
    const syntheticNames = [...SYNTHETIC_PAYOUT_OFFER_NAMES];

    const row = await this.db.queryOne<{ total: number | string }>(
      pgSql`SELECT COUNT(*)::int AS total
            FROM ${this.conversionsTable}
            WHERE conversion_status IN ('approved', 'paid')
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND add_point IS NOT TRUE
              AND payout > 0
              AND NOT ('payout' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND quest_synthetic_reward IS NOT TRUE
              AND (
                    'offer_name' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
                    OR offer_name <> ALL(${syntheticNames}::text[])
                  )
              AND (legacy_point_reconciliation_status IS NULL OR legacy_point_reconciliation_status <> 'quarantined')
              AND (user_id IS NOT NULL OR aff_sub1 ~ ${MEMBER_TAG_PATTERN})
              AND NOT (
                    (
                      lifecycle_occurred_at IS NOT NULL
                      AND lifecycle_occurred_at >= ${cutoffIso}::timestamptz
                      AND lifecycle_occurred_at < ${nowIso}::timestamptz
                    )
                    OR (
                      lifecycle_occurred_at IS NULL
                      AND datetime_conversion IS NOT NULL
                      AND NOT ('datetime_conversion' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
                      AND datetime_conversion >= ${cutoffIso}::timestamptz
                      AND datetime_conversion < ${nowIso}::timestamptz
                    )
                  )`,
    );
    return Number(row?.total ?? 0);
  }

  async orderConfirmationRows(
    conversionIds: readonly number[],
  ): Promise<OrderConfirmationRow[]> {
    if (conversionIds.length === 0) return [];
    const ids = conversionIds.map((id) => String(id));
    const paidAtCol = pgRaw(utcCol('partner_paid_at'));
    const approvedAtCol = pgRaw(utcCol('partner_approved_at'));

    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT conversion_id, source, conversion_status, partner_status,
                   ${paidAtCol}, ${approvedAtCol},
                   stored_absent_keys, stored_null_keys
            FROM ${this.conversionsTable}
            WHERE conversion_id = ANY(${ids}::bigint[])
              AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND (source = 'involve' OR source IS NULL)`,
    );
    return rows.map((row) => {
      const absent = new Set((row.stored_absent_keys as string[] | null) ?? []);
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = {};
      const copy = (key: string, fn: (v: unknown) => unknown = (v) => v) => {
        if (absent.has(key)) return;
        const val = row[key];
        if (val !== null && val !== undefined) out[key] = fn(val);
        else if (nullKeys.has(key)) out[key] = null;
      };
      copy('conversion_id', Number);
      copy('source');
      copy('conversion_status');
      copy('partner_status');
      copy('partner_paid_at', parseIsoDateOrNull);
      copy('partner_approved_at', parseIsoDateOrNull);
      return out as OrderConfirmationRow;
    });
  }
}
