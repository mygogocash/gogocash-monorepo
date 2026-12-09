import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  assertObjectIdHex,
  parseIsoDateOrNull,
  utcCol,
} from 'src/involve/involve-deeplink.postgres';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

import {
  AlertDigestsPort,
  type AdminRecipient,
  type CompanionWithdrawal,
  type OfferTrackingWindow,
  type OnHoldConversion,
  type PaymentOverdueConversion,
  type PendingBankWithdrawal,
  type PendingConversion,
} from './alert-digests.port';

const UNMATCHED_ATTRIBUTION = 'unmatched_attribution';

function readStoredField<T>(
  row: Record<string, unknown>,
  key: string,
  absentKeys: ReadonlySet<string>,
  nullKeys: ReadonlySet<string>,
  transform: (value: unknown) => T,
): T | null | undefined {
  if (absentKeys.has(key)) return undefined;
  const val = row[key];
  if (val !== null && val !== undefined) return transform(val);
  if (nullKeys.has(key)) return null;
  return undefined;
}

/**
 * `AlertDigestsPort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6401 Part 9).
 * Mirrors `MongoAlertDigestsAdapter` across `conversions`, `offers`, `withdraws`,
 * and `user_admins`, preserving `stored_absent_keys` / `stored_null_keys` semantics.
 */
export class PostgresAlertDigestsAdapter extends AlertDigestsPort {
  private readonly db: PgPoolExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly adminsTable: PgRawSql;

  constructor(pool: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.conversionsTable = pgTable('conversions', schema);
    this.offersTable = pgTable('offers', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.adminsTable = pgTable('user_admins', schema);
  }

  async onHoldConversions(limit: number): Promise<OnHoldConversion[]> {
    if (limit <= 0) return [];
    const dtCol = pgRaw(utcCol('datetime_conversion'));
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT conversion_id, offer_name, source, ${dtCol}, user_id,
                   stored_absent_keys, stored_null_keys
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'quarantined'
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND flag_reason = ${UNMATCHED_ATTRIBUTION}
            ORDER BY
              CASE WHEN 'datetime_conversion' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
                     OR 'datetime_conversion' = ANY(COALESCE(stored_null_keys, ARRAY[]::text[]))
                   THEN NULL ELSE datetime_conversion END DESC NULLS LAST
            LIMIT ${limit}`,
    );
    return rows.map((row) => {
      const absent = new Set((row.stored_absent_keys as string[] | null) ?? []);
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = {};
      const assign = (key: string, fn: (v: unknown) => unknown = (v) => v) => {
        const res = readStoredField(row, key, absent, nullKeys, fn);
        if (res !== undefined) out[key] = res;
      };
      assign('conversion_id', Number);
      assign('offer_name');
      assign('source');
      assign('datetime_conversion', parseIsoDateOrNull);
      if (
        row.user_id !== null &&
        row.user_id !== undefined &&
        !absent.has('user_id')
      ) {
        out.user_id = String(row.user_id);
      }
      return out as OnHoldConversion;
    });
  }

  async countOnHoldConversions(): Promise<number> {
    const row = await this.db.queryOne<{ total: number | string }>(
      pgSql`SELECT COUNT(*)::int AS total
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'quarantined'
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND flag_reason = ${UNMATCHED_ATTRIBUTION}`,
    );
    return Number(row?.total ?? 0);
  }

  async overdueCandidateConversions(
    cutoff: Date,
  ): Promise<PendingConversion[]> {
    const dtCol = pgRaw(utcCol('datetime_conversion'));
    const cutoffIso = cutoff.toISOString();
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT conversion_id, offer_id, offer_name, source, ${dtCol},
                   stored_absent_keys, stored_null_keys
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'pending'
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND (
                    'offer_name' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
                    OR offer_name <> ${REFERRAL_BONUS_OFFER_NAME}
                  )
              AND NOT ('datetime_conversion' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT ('datetime_conversion' = ANY(COALESCE(stored_null_keys, ARRAY[]::text[])))
              AND datetime_conversion <= ${cutoffIso}::timestamptz`,
    );
    return rows.map((row) => {
      const absent = new Set((row.stored_absent_keys as string[] | null) ?? []);
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = {};
      const assign = (key: string, fn: (v: unknown) => unknown = (v) => v) => {
        const res = readStoredField(row, key, absent, nullKeys, fn);
        if (res !== undefined) out[key] = res;
      };
      assign('conversion_id', Number);
      assign('offer_id', Number);
      assign('offer_name');
      assign('source');
      assign('datetime_conversion', parseIsoDateOrNull);
      return out as PendingConversion;
    });
  }

  async offerTrackingWindows(
    offerIds: readonly number[],
  ): Promise<OfferTrackingWindow[]> {
    if (offerIds.length === 0) return [];
    const ids = offerIds.map((id) => String(id));
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT offer_id, offer_name, offer_name_display,
                   tracking_period_mode, tracking_mode, confirm_mode,
                   tracking_days, confirm_days, validation_terms,
                   payment_terms, flow_type, stored_null_keys
            FROM ${this.offersTable}
            WHERE offer_id = ANY(${ids}::bigint[])`,
    );
    return rows.map((row) => {
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = {};
      const copy = (key: string, numeric = false) => {
        const v = row[key];
        if (v !== null && v !== undefined) {
          out[key] = numeric ? Number(v) : v;
        } else if (nullKeys.has(key)) {
          out[key] = null;
        }
      };
      copy('offer_id', true);
      copy('offer_name');
      copy('offer_name_display');
      copy('tracking_period_mode');
      copy('tracking_mode');
      copy('confirm_mode');
      copy('tracking_days', true);
      copy('confirm_days', true);
      copy('validation_terms', true);
      copy('payment_terms', true);
      copy('flow_type');
      return out as OfferTrackingWindow;
    });
  }

  async countPaymentOverdueConversions(approvedBy: Date): Promise<number> {
    const approvedIso = approvedBy.toISOString();
    const row = await this.db.queryOne<{ total: number | string }>(
      pgSql`SELECT COUNT(*)::int AS total
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'approved'
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND (source = 'involve' OR source IS NULL)
              AND conversion_id > 0
              AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND partner_paid_at IS NULL
              AND (partner_status IS NULL OR partner_status <> 'paid')
              AND partner_reversal_open_at IS NULL
              AND quest_synthetic_reward IS NOT TRUE
              AND (
                    'offer_name' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
                    OR offer_name NOT IN (${QUEST_REWARD_OFFER_NAME}, ${REFERRAL_BONUS_OFFER_NAME})
                  )
              AND partner_approved_at IS NOT NULL
              AND partner_approved_at <= ${approvedIso}::timestamptz`,
    );
    return Number(row?.total ?? 0);
  }

  async paymentOverdueConversions(
    approvedBy: Date,
    limit: number,
  ): Promise<PaymentOverdueConversion[]> {
    if (limit <= 0) return [];
    const approvedIso = approvedBy.toISOString();
    const approvedCol = pgRaw(utcCol('partner_approved_at'));
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT conversion_id, offer_id, offer_name, ${approvedCol},
                   stored_absent_keys, stored_null_keys
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'approved'
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND (source = 'involve' OR source IS NULL)
              AND conversion_id > 0
              AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND partner_paid_at IS NULL
              AND (partner_status IS NULL OR partner_status <> 'paid')
              AND partner_reversal_open_at IS NULL
              AND quest_synthetic_reward IS NOT TRUE
              AND (
                    'offer_name' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
                    OR offer_name NOT IN (${QUEST_REWARD_OFFER_NAME}, ${REFERRAL_BONUS_OFFER_NAME})
                  )
              AND partner_approved_at IS NOT NULL
              AND partner_approved_at <= ${approvedIso}::timestamptz
            ORDER BY partner_approved_at ASC
            LIMIT ${limit}`,
    );
    return rows.map((row) => {
      const absent = new Set((row.stored_absent_keys as string[] | null) ?? []);
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = {};
      const assign = (key: string, fn: (v: unknown) => unknown = (v) => v) => {
        const res = readStoredField(row, key, absent, nullKeys, fn);
        if (res !== undefined) out[key] = res;
      };
      assign('conversion_id', Number);
      assign('offer_id', Number);
      assign('offer_name');
      assign('partner_approved_at', parseIsoDateOrNull);
      return out as PaymentOverdueConversion;
    });
  }

  async pendingBankWithdrawals(
    limit: number,
  ): Promise<PendingBankWithdrawal[]> {
    if (limit <= 0) return [];
    const createdCol = pgRaw(utcCol('created_at'));
    const reqCol = pgRaw(utcCol('payout_correction_requested_at'));
    const corrCol = pgRaw(utcCol('payout_correction_corrected_at'));
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT id, user_id, method, currency, amount_total, withdraw_fee_final,
                   ${createdCol}, status, sla_paused_bank_days,
                   ${reqCol}, ${corrCol}, stored_absent_keys, stored_null_keys
            FROM ${this.withdrawsTable}
            WHERE status = 'pending'
              AND NOT ('status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND method = 'bank_transfer'
              AND NOT ('method' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND parent_withdraw_id IS NULL
              AND mycashback_voided_at IS NULL
            ORDER BY
              CASE WHEN 'created_at' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
                   THEN NULL ELSE created_at END ASC NULLS LAST
            LIMIT ${limit}`,
    );
    return rows.map((row) => {
      const absent = new Set((row.stored_absent_keys as string[] | null) ?? []);
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = { _id: String(row.id) };
      if (
        row.user_id !== null &&
        row.user_id !== undefined &&
        !absent.has('user_id') &&
        !nullKeys.has('user_id')
      ) {
        out.user_id = String(row.user_id);
      }
      const assign = (
        dbKey: string,
        outKey: string,
        fn: (v: unknown) => unknown = (v) => v,
      ) => {
        const res = readStoredField(
          { ...row, [outKey]: row[dbKey] },
          outKey,
          absent,
          nullKeys,
          fn,
        );
        if (res !== undefined) out[outKey] = res;
      };
      assign('method', 'method');
      assign('currency', 'currency');
      assign('amount_total', 'amount_total', Number);
      assign('withdraw_fee_final', 'withdraw_fee_final', Number);
      assign('created_at', 'createdAt', parseIsoDateOrNull);
      assign('status', 'status');
      assign('sla_paused_bank_days', 'sla_paused_bank_days', Number);
      assign(
        'payout_correction_requested_at',
        'payout_correction_requested_at',
        parseIsoDateOrNull,
      );
      assign(
        'payout_correction_corrected_at',
        'payout_correction_corrected_at',
        parseIsoDateOrNull,
      );
      return out as PendingBankWithdrawal;
    });
  }

  async liveCompanionWithdrawals(
    parentIds: readonly string[],
  ): Promise<CompanionWithdrawal[]> {
    const normalized = parentIds.map((id) => assertObjectIdHex(id, 'parentId'));
    if (normalized.length === 0) return [];
    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT parent_withdraw_id, amount_total, status,
                   stored_absent_keys, stored_null_keys
            FROM ${this.withdrawsTable}
            WHERE parent_withdraw_id = ANY(${normalized}::text[])
              AND mycashback_voided_at IS NULL`,
    );
    return rows.map((row) => {
      const absent = new Set((row.stored_absent_keys as string[] | null) ?? []);
      const nullKeys = new Set((row.stored_null_keys as string[] | null) ?? []);
      const out: Record<string, unknown> = {
        parent_withdraw_id: String(row.parent_withdraw_id),
      };
      const amount = readStoredField(
        row,
        'amount_total',
        absent,
        nullKeys,
        Number,
      );
      if (amount !== undefined) out.amount_total = amount;
      const status = readStoredField(row, 'status', absent, nullKeys, String);
      if (status !== undefined) out.status = status;
      return out as CompanionWithdrawal;
    });
  }

  async adminsWithRoles(roles: readonly string[]): Promise<AdminRecipient[]> {
    if (roles.length === 0) return [];
    const rows = await this.db.query<{
      email: string | null;
      role: string | null;
    }>(
      pgSql`SELECT email, role
            FROM ${this.adminsTable}
            WHERE role = ANY(${[...roles]}::text[])
              AND role_stored_null IS NOT TRUE`,
    );
    return rows.map((row) => ({
      ...(row.email !== null ? { email: row.email } : {}),
      ...(row.role !== null ? { role: row.role } : {}),
    }));
  }
}
