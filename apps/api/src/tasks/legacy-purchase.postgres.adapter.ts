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
import {
  parseIsoDateOrNull,
  utcCol,
} from 'src/involve/involve-deeplink.postgres';
import type { ReferralSweepPlan } from 'src/point/referral-bonus-sweep';

import {
  LEGACY_PURCHASE_RECONCILIATION_VERSION,
  LegacyPurchasePort,
  type LegacyPurchaseRow,
  type MemberCreditStateRow,
  type PurchaseAmountFreeze,
  type PurchaseCompletion,
  type PurchaseHold,
  type PurchaseReversalClaim,
} from './legacy-purchase.port';
import {
  CONVERSION_SELECT_COLUMNS,
  mapConversionSqlRow,
  normalizeObjectIdHex,
  toObjectId,
} from './tasks-conversion.postgres';

type MemberStateSqlRow = {
  id: string;
  wallet_frozen: boolean | null;
  anonymized_at: string | null;
  anonymized_at_raw: unknown;
  deletion_scheduled_for: string | null;
  deletion_scheduled_for_kind: string | null;
  deletion_scheduled_for_text: string | null;
  deletion_scheduled_for_raw: unknown;
  disabled: boolean | null;
  disabled_kind: string | null;
  disabled_text: string | null;
  stored_null_keys: string[] | null;
};

/**
 * `LegacyPurchasePort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6403 Parts 15a and 15b).
 */
export class PostgresLegacyPurchaseAdapter extends LegacyPurchasePort {
  private readonly db: PgPoolExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly usersTable: PgRawSql;

  constructor(pool: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.conversionsTable = pgTable('conversions', schema);
    this.usersTable = pgTable('users', schema);
  }

  async memberCreditState(
    userId: string,
  ): Promise<MemberCreditStateRow | null> {
    const idHex = normalizeObjectIdHex(userId);
    if (!idHex) return null;

    const anonymizedAtCol = pgRaw(utcCol('anonymized_at'));
    const deletionAtCol = pgRaw(utcCol('deletion_scheduled_for'));

    const row = await this.db.queryOne<MemberStateSqlRow>(
      pgSql`SELECT id,
                   wallet_frozen,
                   ${anonymizedAtCol},
                   anonymized_at_raw,
                   ${deletionAtCol},
                   deletion_scheduled_for_kind,
                   deletion_scheduled_for_text,
                   deletion_scheduled_for_raw,
                   disabled,
                   disabled_kind,
                   disabled_text,
                   stored_null_keys
            FROM ${this.usersTable}
            WHERE id = ${idHex}`,
    );
    if (!row) return null;

    const nullKeys = new Set(row.stored_null_keys ?? []);
    const out: MemberCreditStateRow = {
      _id: toObjectId(row.id),
    };

    if (nullKeys.has('wallet_frozen')) {
      out.wallet_frozen = null;
    } else if (row.wallet_frozen !== null) {
      out.wallet_frozen = row.wallet_frozen;
    }

    if (nullKeys.has('anonymized_at')) {
      out.anonymized_at = null;
    } else if (
      row.anonymized_at_raw !== null &&
      row.anonymized_at_raw !== undefined
    ) {
      out.anonymized_at = row.anonymized_at_raw;
    } else if (row.anonymized_at !== null) {
      const parsed = parseIsoDateOrNull(row.anonymized_at);
      if (parsed !== null) out.anonymized_at = parsed;
    }

    if (
      nullKeys.has('deletion_scheduled_for') ||
      row.deletion_scheduled_for_kind === 'null'
    ) {
      out.deletion_scheduled_for = null;
    } else if (
      row.deletion_scheduled_for_kind === 'text' &&
      row.deletion_scheduled_for_text !== null
    ) {
      out.deletion_scheduled_for = row.deletion_scheduled_for_text;
    } else if (
      row.deletion_scheduled_for_raw !== null &&
      row.deletion_scheduled_for_raw !== undefined
    ) {
      out.deletion_scheduled_for = row.deletion_scheduled_for_raw;
    } else if (row.deletion_scheduled_for !== null) {
      const parsed = parseIsoDateOrNull(row.deletion_scheduled_for);
      if (parsed !== null) out.deletion_scheduled_for = parsed;
    }

    if (nullKeys.has('disabled') || row.disabled_kind === 'null') {
      out.disabled = null;
    } else if (row.disabled_kind === 'text' && row.disabled_text !== null) {
      out.disabled = row.disabled_text;
    } else if (row.disabled !== null) {
      out.disabled = row.disabled;
    }

    return out;
  }

  async recordPurchaseHold(hold: PurchaseHold): Promise<void> {
    const idHex = normalizeObjectIdHex(hold.id);
    if (!idHex) return;
    const heldAtIso = hold.heldAt.toISOString();

    await this.db.queryOne(
      pgSql`UPDATE ${this.conversionsTable}
            SET purchase_points_held_at = CASE
                  WHEN purchase_points_held_at IS NULL THEN ${heldAtIso}::timestamptz
                  ELSE LEAST(purchase_points_held_at, ${heldAtIso}::timestamptz)
                END,
                purchase_points_hold_reason = ${hold.reason},
                stored_absent_keys = NULLIF(
                  ARRAY(
                    SELECT k FROM unnest(COALESCE(stored_absent_keys, ARRAY[]::text[])) AS k
                    WHERE k NOT IN ('purchase_points_held_at', 'purchase_points_hold_reason', 'updatedAt')
                  ),
                  ARRAY[]::text[]
                ),
                stored_null_keys = NULLIF(
                  ARRAY(
                    SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k
                    WHERE k NOT IN ('purchase_points_held_at', 'purchase_points_hold_reason', 'updatedAt')
                  ),
                  ARRAY[]::text[]
                ),
                updated_at = NOW(),
                updated_at_kind = NULL,
                updated_at_raw = NULL
            WHERE id = ${idHex}
              AND add_point IS NOT TRUE
              AND add_point_raw IS NULL
              AND legacy_point_reconciliation_status = 'ready'
              AND NOT ('legacy_point_reconciliation_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND legacy_point_payout_key = ${hold.payoutKey}
              AND NOT ('legacy_point_payout_key' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_payout_key')`,
    );
  }

  async freezePurchaseAmount(
    freeze: PurchaseAmountFreeze,
  ): Promise<'frozen' | 'lost'> {
    const idHex = normalizeObjectIdHex(freeze.id);
    if (!idHex) return 'lost';

    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.conversionsTable}
            SET legacy_point_amount = ${String(freeze.amount)}::numeric,
                legacy_point_amount_is_null = NULL,
                stored_absent_keys = NULLIF(
                  ARRAY(
                    SELECT k FROM unnest(COALESCE(stored_absent_keys, ARRAY[]::text[])) AS k
                    WHERE k NOT IN ('legacy_point_amount', 'updatedAt')
                  ),
                  ARRAY[]::text[]
                ),
                stored_null_keys = NULLIF(
                  ARRAY(
                    SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k
                    WHERE k NOT IN ('legacy_point_amount', 'updatedAt')
                  ),
                  ARRAY[]::text[]
                ),
                updated_at = NOW(),
                updated_at_kind = NULL,
                updated_at_raw = NULL
            WHERE id = ${idHex}
              AND legacy_point_reconciliation_status = 'ready'
              AND NOT ('legacy_point_reconciliation_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND legacy_point_reconciliation_version = ${LEGACY_PURCHASE_RECONCILIATION_VERSION}
              AND legacy_point_payout_key = ${freeze.payoutKey}
              AND NOT ('legacy_point_payout_key' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_payout_key')
              AND legacy_point_amount IS NULL
              AND legacy_point_amount_is_null IS NOT TRUE
              AND NOT ('legacy_point_amount' = ANY(COALESCE(stored_null_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_amount')
            RETURNING id`,
    );
    return row ? 'frozen' : 'lost';
  }

  async purchaseRow(id: unknown): Promise<LegacyPurchaseRow | null> {
    const idHex = normalizeObjectIdHex(id);
    if (!idHex) return null;

    const selectCols = pgRaw(CONVERSION_SELECT_COLUMNS);
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${selectCols}
            FROM ${this.conversionsTable}
            WHERE id = ${idHex}`,
    );
    return row ? mapConversionSqlRow(row) : null;
  }

  async completePurchase(
    completion: PurchaseCompletion,
  ): Promise<'completed' | 'lost'> {
    const idHex = normalizeObjectIdHex(completion.id);
    if (!idHex) return 'lost';

    const bonus = completion.referralBonus;
    const completedIso = completion.completedAt.toISOString();
    const sets: PgSqlFragment[] = [
      pgSql`add_point = true`,
      pgSql`add_point_raw = NULL`,
      pgSql`legacy_point_reconciliation_status = 'completed'`,
      pgSql`legacy_point_completed_at = ${completedIso}::timestamptz`,
      pgSql`updated_at = NOW()`,
      pgSql`updated_at_kind = NULL`,
      pgSql`updated_at_raw = NULL`,
    ];
    const clearedKeys = [
      'add_point',
      'legacy_point_reconciliation_status',
      'legacy_point_completed_at',
      'updatedAt',
    ];
    if (bonus) {
      sets.push(
        pgSql`referral_bonus_dispatch_status = 'pending'`,
        pgSql`referral_bonus_dispatch_status_kind = NULL`,
        pgSql`referral_bonus_dispatch_status_raw = NULL`,
        pgSql`referral_bonus_dispatch_attempts = 0`,
      );
      clearedKeys.push(
        'referral_bonus_dispatch_status',
        'referral_bonus_dispatch_attempts',
      );
      if (bonus.pinnedPercent !== undefined) {
        sets.push(
          pgSql`referral_bonus_dispatch_percent = ${String(bonus.pinnedPercent)}::numeric`,
        );
        clearedKeys.push('referral_bonus_dispatch_percent');
      }
    }
    sets.push(
      pgSql`stored_absent_keys = NULLIF(
        ARRAY(SELECT k FROM unnest(COALESCE(stored_absent_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
        ARRAY[]::text[]
      )`,
      pgSql`stored_null_keys = NULLIF(
        ARRAY(SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
        ARRAY[]::text[]
      )`,
    );

    const setSql = pgJoin(sets, ', ');
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.conversionsTable}
            SET ${setSql}
            WHERE id = ${idHex}
              AND legacy_point_reconciliation_status = 'ready'
              AND NOT ('legacy_point_reconciliation_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND legacy_point_reconciliation_version = ${LEGACY_PURCHASE_RECONCILIATION_VERSION}
              AND legacy_point_payout_key = ${completion.payoutKey}
              AND NOT ('legacy_point_payout_key' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_payout_key')
              AND legacy_point_amount = ${String(completion.amount)}::numeric
              AND legacy_point_amount_is_null IS NOT TRUE
              AND NOT ('legacy_point_amount' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_amount')
            RETURNING id`,
    );
    return row ? 'completed' : 'lost';
  }

  async recordReferralBonusDispatch(
    id: unknown,
    plan: ReferralSweepPlan,
  ): Promise<void> {
    const idHex = normalizeObjectIdHex(id);
    if (!idHex) return;

    const sets: PgSqlFragment[] = [
      pgSql`updated_at = NOW()`,
      pgSql`updated_at_kind = NULL`,
      pgSql`updated_at_raw = NULL`,
    ];
    const clearedKeys: string[] = ['updatedAt'];

    const setObj = (plan.$set ?? {}) as Record<string, unknown>;
    if ('referral_bonus_dispatch_status' in setObj) {
      const v = setObj.referral_bonus_dispatch_status;
      if (v === null) {
        sets.push(pgSql`referral_bonus_dispatch_status = NULL`);
      } else {
        sets.push(
          pgSql`referral_bonus_dispatch_status = ${String(v)}`,
          pgSql`referral_bonus_dispatch_status_kind = NULL`,
          pgSql`referral_bonus_dispatch_status_raw = NULL`,
        );
      }
      clearedKeys.push('referral_bonus_dispatch_status');
    }
    if ('referral_bonus_dispatch_outcome' in setObj) {
      const v = setObj.referral_bonus_dispatch_outcome;
      sets.push(
        v === null
          ? pgSql`referral_bonus_dispatch_outcome = NULL`
          : pgSql`referral_bonus_dispatch_outcome = ${String(v)}`,
      );
      clearedKeys.push('referral_bonus_dispatch_outcome');
    }
    if ('referral_bonus_dispatch_settled_at' in setObj) {
      const v = setObj.referral_bonus_dispatch_settled_at;
      sets.push(
        v instanceof Date
          ? pgSql`referral_bonus_dispatch_settled_at = ${v.toISOString()}::timestamptz`
          : pgSql`referral_bonus_dispatch_settled_at = NULL`,
      );
      clearedKeys.push('referral_bonus_dispatch_settled_at');
    }
    if ('referral_bonus_dispatch_last_error' in setObj) {
      const v = setObj.referral_bonus_dispatch_last_error;
      sets.push(
        v === null
          ? pgSql`referral_bonus_dispatch_last_error = NULL`
          : pgSql`referral_bonus_dispatch_last_error = ${String(v)}`,
      );
      clearedKeys.push('referral_bonus_dispatch_last_error');
    }
    if ('referral_bonus_dispatch_next_attempt_at' in setObj) {
      const v = setObj.referral_bonus_dispatch_next_attempt_at;
      sets.push(
        v instanceof Date
          ? pgSql`referral_bonus_dispatch_next_attempt_at = ${v.toISOString()}::timestamptz`
          : pgSql`referral_bonus_dispatch_next_attempt_at = NULL`,
      );
      clearedKeys.push('referral_bonus_dispatch_next_attempt_at');
    }
    if ('referral_bonus_dispatch_percent' in setObj) {
      const v = setObj.referral_bonus_dispatch_percent;
      sets.push(
        typeof v === 'number'
          ? pgSql`referral_bonus_dispatch_percent = ${String(v)}::numeric`
          : pgSql`referral_bonus_dispatch_percent = NULL`,
      );
      clearedKeys.push('referral_bonus_dispatch_percent');
    }

    const incObj = (plan.$inc ?? {}) as Record<string, unknown>;
    if (
      'referral_bonus_dispatch_attempts' in incObj &&
      typeof incObj.referral_bonus_dispatch_attempts === 'number'
    ) {
      sets.push(
        pgSql`referral_bonus_dispatch_attempts = COALESCE(referral_bonus_dispatch_attempts, 0) + ${incObj.referral_bonus_dispatch_attempts}`,
      );
      clearedKeys.push('referral_bonus_dispatch_attempts');
    }

    sets.push(
      pgSql`stored_absent_keys = NULLIF(
        ARRAY(SELECT k FROM unnest(COALESCE(stored_absent_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
        ARRAY[]::text[]
      )`,
      pgSql`stored_null_keys = NULLIF(
        ARRAY(SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
        ARRAY[]::text[]
      )`,
    );

    const setSql = pgJoin(sets, ', ');
    await this.db.queryOne(
      pgSql`UPDATE ${this.conversionsTable}
            SET ${setSql}
            WHERE id = ${idHex}`,
    );
  }

  async claimReversal(
    claim: PurchaseReversalClaim,
  ): Promise<'claimed' | 'lost'> {
    const idHex = normalizeObjectIdHex(claim.id);
    if (!idHex) return 'lost';

    const reversedIso = claim.reversedAt.toISOString();
    const clearedKeys = [
      'legacy_point_reconciliation_status',
      'legacy_point_reversal_key',
      'legacy_point_reversed_at',
      'updatedAt',
    ];
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.conversionsTable}
            SET legacy_point_reconciliation_status = 'quarantined',
                legacy_point_reversal_key = ${claim.reversalKey},
                legacy_point_reversed_at = ${reversedIso}::timestamptz,
                stored_absent_keys = NULLIF(
                  ARRAY(SELECT k FROM unnest(COALESCE(stored_absent_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
                  ARRAY[]::text[]
                ),
                stored_null_keys = NULLIF(
                  ARRAY(SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
                  ARRAY[]::text[]
                ),
                updated_at = NOW(),
                updated_at_kind = NULL,
                updated_at_raw = NULL
            WHERE id = ${idHex}
              AND legacy_point_reconciliation_status = 'completed'
              AND NOT ('legacy_point_reconciliation_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND add_point IS TRUE
              AND add_point_raw IS NULL
              AND conversion_status = ${claim.conversionStatus}
              AND conversion_status_raw IS NULL
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND legacy_point_amount = ${String(claim.amount)}::numeric
              AND legacy_point_amount_is_null IS NOT TRUE
              AND NOT ('legacy_point_amount' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_amount')
              AND legacy_point_payout_key = ${claim.payoutKey}
              AND NOT ('legacy_point_payout_key' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_payout_key')
            RETURNING id`,
    );
    return row ? 'claimed' : 'lost';
  }
}
