import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  patchById,
  patchWhere,
  type ColumnSpec,
} from './repo-helpers';

/** Row shape of `conversions` from `0006_core_conversions.sql`. */
export interface PgConversionRow extends Record<string, unknown> {
  id: string;
  conversion_id: string | number | bigint;
  provider_conversion_id: string | null;
  provider_account: string | null;
  offer_id: string | number | bigint;
  catalog_offer_id: string | number | bigint | null;
  catalog_offer_source: string | null;
  catalog_max_cap: string | null;
  catalog_currency: string | null;
  catalog_policy_version: number | null;
  offer_name: string;
  market: string | null;
  merchant_id: string | number | bigint;
  source: string | null;
  network_account: string | null;
  aff_sub1: string | null;
  aff_sub2: string | null;
  aff_sub3: string | null;
  aff_sub4: string | null;
  aff_sub5: string | null;
  tap_id: string | null;
  tap_occurred_at: Date | null;
  tap_partner: string | null;
  tap_flow: string | null;
  tap_client_platform: string | null;
  tap_client_version: string | null;
  user_id: string | null;
  merged_from_user_id: string | null;
  attribution_source: string | null;
  activation_event_id: string | null;
  adv_sub1: string | null;
  adv_sub2: string | null;
  adv_sub3: string | null;
  adv_sub4: string | null;
  adv_sub5: string | null;
  order_number_keys: string[] | null;
  provider_shop_id: string | null;
  provider_shop_type: string | null;
  provider_same_shop: boolean | null;
  conversion_status: string;
  partner_status: string | null;
  partner_paid_at: Date | null;
  partner_approved_at: Date | null;
  partner_reversal_open_at: Date | null;
  partner_reversal_count: number | null;
  datetime_conversion: Date;
  upsize_window_matched: boolean | null;
  upsize_max_cap_snapshot: string | null;
  upsize_snapshot_at: Date | null;
  terms_fee_percent: string | null;
  terms_max_cap: string | null;
  terms_member_rate: string | null;
  terms_snapshot_at: Date | null;
  locked_cashback: string | null;
  locked_payout: string | null;
  locked_at: Date | null;
  affiliate_remarks: string | null;
  rejection_reason_type: string | null;
  currency: string;
  sale_amount: string;
  payout: string;
  base_payout: string | null;
  bonus_payout: string | null;
  original_currency: string | null;
  original_sale_amount: string | null;
  original_payout: string | null;
  original_base_payout: string | null;
  original_bonus_payout: string | null;
  ingest_fx_rate: string | null;
  ingest_fx_at: Date | null;
  ingest_fx_pending: boolean | null;
  ingest_fx_source: string | null;
  ingest_fx_bot_day: string | null;
  ingest_fx_last_good: boolean | null;
  raw: unknown;
  add_point: boolean | null;
  flagged: boolean | null;
  flag_reason: string | null;
  admin_flag_reason: string | null;
  flag_source: string | null;
  admin_flag_reason_flagged: boolean | null;
  hold_release: unknown;
  hold_keep: unknown;
  programme_cashback_held_at: Date | null;
  cap_currency_held_at: Date | null;
  lifecycle_transition_version: string | number | bigint | null;
  lifecycle_transition_id: string | null;
  lifecycle_occurred_at: Date | null;
  lifecycle_ordering_key: string | null;
  lifecycle_payload_hash: string | null;
  quest_synthetic_reward: boolean | null;
  reward_idempotency_key: string | null;
  reward_idempotency_effect_hash: string | null;
  reward_idempotency_actor_id: string | null;
  admin_manual_effect_hash: string | null;
  quest_payout_key: string | null;
  referral_bonus_payout_key: string | null;
  referral_bonus_source_conversion_id: string | number | bigint | null;
  referral_bonus_settled_at: Date | null;
  referral_bonus_void_reason: string | null;
  referral_bonus_slot_freed_at: Date | null;
  referral_bonus_reversal_open_at: Date | null;
  referral_bonus_reversal_count: number | null;
  referral_bonus_reversal_final_at: Date | null;
  referral_bonus_dispatch_status: string | null;
  referral_bonus_dispatch_outcome: string | null;
  referral_bonus_dispatch_settled_at: Date | null;
  referral_bonus_dispatch_attempts: number | null;
  referral_bonus_dispatch_last_error: string | null;
  referral_bonus_dispatch_next_attempt_at: Date | null;
  referral_bonus_dispatch_percent: string | null;
  legacy_point_reconciliation_status: string | null;
  legacy_point_reconciliation_version: number | null;
  legacy_point_payout_key: string | null;
  legacy_point_amount: string | null;
  legacy_point_reconciled_at: Date | null;
  legacy_point_completed_at: Date | null;
  legacy_point_reversal_key: string | null;
  legacy_point_reversed_at: Date | null;
  legacy_point_balance_only: boolean | null;
  purchase_points_held_at: Date | null;
  purchase_points_hold_reason: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgConversionInsert = Pick<
  PgConversionRow,
  | 'id'
  | 'conversion_id'
  | 'offer_id'
  | 'offer_name'
  | 'merchant_id'
  | 'conversion_status'
  | 'datetime_conversion'
  | 'currency'
  | 'sale_amount'
  | 'payout'
> &
  Partial<
    Omit<
      PgConversionRow,
      | 'id'
      | 'conversion_id'
      | 'offer_id'
      | 'offer_name'
      | 'merchant_id'
      | 'conversion_status'
      | 'datetime_conversion'
      | 'currency'
      | 'sale_amount'
      | 'payout'
    >
  >;

export type PgConversionPatch = Partial<Omit<PgConversionRow, 'id'>>;

const CONVERSION_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'conversion_id', kind: 'bigint' },
  { column: 'provider_conversion_id', kind: 'scalar' },
  { column: 'provider_account', kind: 'scalar' },
  { column: 'offer_id', kind: 'bigint' },
  { column: 'catalog_offer_id', kind: 'bigint' },
  { column: 'catalog_offer_source', kind: 'scalar' },
  { column: 'catalog_max_cap', kind: 'decimal' },
  { column: 'catalog_currency', kind: 'scalar' },
  { column: 'catalog_policy_version', kind: 'scalar' },
  { column: 'offer_name', kind: 'scalar' },
  { column: 'market', kind: 'scalar' },
  { column: 'merchant_id', kind: 'bigint' },
  { column: 'source', kind: 'scalar' },
  { column: 'network_account', kind: 'scalar' },
  { column: 'aff_sub1', kind: 'scalar' },
  { column: 'aff_sub2', kind: 'scalar' },
  { column: 'aff_sub3', kind: 'scalar' },
  { column: 'aff_sub4', kind: 'scalar' },
  { column: 'aff_sub5', kind: 'scalar' },
  { column: 'tap_id', kind: 'scalar' },
  { column: 'tap_occurred_at', kind: 'timestamptz' },
  { column: 'tap_partner', kind: 'scalar' },
  { column: 'tap_flow', kind: 'scalar' },
  { column: 'tap_client_platform', kind: 'scalar' },
  { column: 'tap_client_version', kind: 'scalar' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'merged_from_user_id', kind: 'scalar' },
  { column: 'attribution_source', kind: 'scalar' },
  { column: 'activation_event_id', kind: 'scalar' },
  { column: 'adv_sub1', kind: 'scalar' },
  { column: 'adv_sub2', kind: 'scalar' },
  { column: 'adv_sub3', kind: 'scalar' },
  { column: 'adv_sub4', kind: 'scalar' },
  { column: 'adv_sub5', kind: 'scalar' },
  { column: 'order_number_keys', kind: 'text[]' },
  { column: 'provider_shop_id', kind: 'scalar' },
  { column: 'provider_shop_type', kind: 'scalar' },
  { column: 'provider_same_shop', kind: 'scalar' },
  { column: 'conversion_status', kind: 'scalar' },
  { column: 'partner_status', kind: 'scalar' },
  { column: 'partner_paid_at', kind: 'timestamptz' },
  { column: 'partner_approved_at', kind: 'timestamptz' },
  { column: 'partner_reversal_open_at', kind: 'timestamptz' },
  { column: 'partner_reversal_count', kind: 'scalar' },
  { column: 'datetime_conversion', kind: 'timestamptz' },
  { column: 'upsize_window_matched', kind: 'scalar' },
  { column: 'upsize_max_cap_snapshot', kind: 'decimal' },
  { column: 'upsize_snapshot_at', kind: 'timestamptz' },
  { column: 'terms_fee_percent', kind: 'decimal' },
  { column: 'terms_max_cap', kind: 'decimal' },
  { column: 'terms_member_rate', kind: 'decimal' },
  { column: 'terms_snapshot_at', kind: 'timestamptz' },
  { column: 'locked_cashback', kind: 'decimal' },
  { column: 'locked_payout', kind: 'decimal' },
  { column: 'locked_at', kind: 'timestamptz' },
  { column: 'affiliate_remarks', kind: 'scalar' },
  { column: 'rejection_reason_type', kind: 'scalar' },
  { column: 'currency', kind: 'scalar' },
  { column: 'sale_amount', kind: 'decimal' },
  { column: 'payout', kind: 'decimal' },
  { column: 'base_payout', kind: 'decimal' },
  { column: 'bonus_payout', kind: 'decimal' },
  { column: 'original_currency', kind: 'scalar' },
  { column: 'original_sale_amount', kind: 'decimal' },
  { column: 'original_payout', kind: 'decimal' },
  { column: 'original_base_payout', kind: 'decimal' },
  { column: 'original_bonus_payout', kind: 'decimal' },
  { column: 'ingest_fx_rate', kind: 'decimal' },
  { column: 'ingest_fx_at', kind: 'timestamptz' },
  { column: 'ingest_fx_pending', kind: 'scalar' },
  { column: 'ingest_fx_source', kind: 'scalar' },
  { column: 'ingest_fx_bot_day', kind: 'scalar' },
  { column: 'ingest_fx_last_good', kind: 'scalar' },
  { column: 'raw', kind: 'jsonb' },
  { column: 'add_point', kind: 'scalar' },
  { column: 'flagged', kind: 'scalar' },
  { column: 'flag_reason', kind: 'scalar' },
  { column: 'admin_flag_reason', kind: 'scalar' },
  { column: 'flag_source', kind: 'scalar' },
  { column: 'admin_flag_reason_flagged', kind: 'scalar' },
  { column: 'hold_release', kind: 'jsonb' },
  { column: 'hold_keep', kind: 'jsonb' },
  { column: 'programme_cashback_held_at', kind: 'timestamptz' },
  { column: 'cap_currency_held_at', kind: 'timestamptz' },
  { column: 'lifecycle_transition_version', kind: 'bigint' },
  { column: 'lifecycle_transition_id', kind: 'scalar' },
  { column: 'lifecycle_occurred_at', kind: 'timestamptz' },
  { column: 'lifecycle_ordering_key', kind: 'scalar' },
  { column: 'lifecycle_payload_hash', kind: 'scalar' },
  { column: 'quest_synthetic_reward', kind: 'scalar' },
  { column: 'reward_idempotency_key', kind: 'scalar' },
  { column: 'reward_idempotency_effect_hash', kind: 'scalar' },
  { column: 'reward_idempotency_actor_id', kind: 'scalar' },
  { column: 'admin_manual_effect_hash', kind: 'scalar' },
  { column: 'quest_payout_key', kind: 'scalar' },
  { column: 'referral_bonus_payout_key', kind: 'scalar' },
  { column: 'referral_bonus_source_conversion_id', kind: 'bigint' },
  { column: 'referral_bonus_settled_at', kind: 'timestamptz' },
  { column: 'referral_bonus_void_reason', kind: 'scalar' },
  { column: 'referral_bonus_slot_freed_at', kind: 'timestamptz' },
  { column: 'referral_bonus_reversal_open_at', kind: 'timestamptz' },
  { column: 'referral_bonus_reversal_count', kind: 'scalar' },
  { column: 'referral_bonus_reversal_final_at', kind: 'timestamptz' },
  { column: 'referral_bonus_dispatch_status', kind: 'scalar' },
  { column: 'referral_bonus_dispatch_outcome', kind: 'scalar' },
  { column: 'referral_bonus_dispatch_settled_at', kind: 'timestamptz' },
  { column: 'referral_bonus_dispatch_attempts', kind: 'scalar' },
  { column: 'referral_bonus_dispatch_last_error', kind: 'scalar' },
  { column: 'referral_bonus_dispatch_next_attempt_at', kind: 'timestamptz' },
  { column: 'referral_bonus_dispatch_percent', kind: 'decimal' },
  { column: 'legacy_point_reconciliation_status', kind: 'scalar' },
  { column: 'legacy_point_reconciliation_version', kind: 'scalar' },
  { column: 'legacy_point_payout_key', kind: 'scalar' },
  { column: 'legacy_point_amount', kind: 'decimal' },
  { column: 'legacy_point_reconciled_at', kind: 'timestamptz' },
  { column: 'legacy_point_completed_at', kind: 'timestamptz' },
  { column: 'legacy_point_reversal_key', kind: 'scalar' },
  { column: 'legacy_point_reversed_at', kind: 'timestamptz' },
  { column: 'legacy_point_balance_only', kind: 'scalar' },
  { column: 'purchase_points_held_at', kind: 'timestamptz' },
  { column: 'purchase_points_hold_reason', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_CONVERSION_COLS = pgRaw(
  CONVERSION_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

function bindBigintParam(value: number | string | bigint): string | number {
  return typeof value === 'bigint' ? value.toString() : value;
}

/**
 * Canonical shared Postgres repository for `conversions`
 * (`0006_core_conversions.sql`). Module ports delegate to this repository
 * instead of duplicating `conversions` SQL across 27 module folders (`2A`).
 */
export class PgConversionsRepo {
  private readonly conversionsTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.conversionsTable = pgTable('conversions', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow | null> {
    return executorFor(this.db, tx).queryOne<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByConversionId(
    conversionId: number | string | bigint,
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow | null> {
    return executorFor(this.db, tx).queryOne<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable}
        WHERE conversion_id = ${bindBigintParam(conversionId)}::bigint`,
    );
  }

  async findByConversionIds(
    conversionIds: readonly (number | string | bigint)[],
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow[]> {
    if (conversionIds.length === 0) return [];
    const bound = conversionIds.map((v) => String(v));
    return executorFor(this.db, tx).query<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable}
        WHERE conversion_id = ANY(${bound}::bigint[])`,
    );
  }

  /**
   * Matches `uniq_conversion_provider_identity` (`NULLS NOT DISTINCT`) so
   * `source = null` matches rows with NULL `source`.
   */
  async findByProviderIdentity(
    source: string | null,
    providerAccount: string,
    providerConversionId: string,
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow | null> {
    return executorFor(this.db, tx).queryOne<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable}
        WHERE source IS NOT DISTINCT FROM ${source}::text
          AND provider_account = ${providerAccount}
          AND provider_conversion_id = ${providerConversionId}`,
    );
  }

  async findByQuestPayoutKey(
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow | null> {
    return executorFor(this.db, tx).queryOne<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable}
        WHERE quest_payout_key = ${key} AND quest_payout_key > ''`,
    );
  }

  async findByReferralBonusPayoutKey(
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow | null> {
    return executorFor(this.db, tx).queryOne<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable}
        WHERE referral_bonus_payout_key = ${key}
          AND referral_bonus_payout_key IS NOT NULL`,
    );
  }

  async findByRewardIdempotencyKey(
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow | null> {
    return executorFor(this.db, tx).queryOne<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable}
        WHERE reward_idempotency_key = ${key} AND reward_idempotency_key > ''`,
    );
  }

  async findByUserId(
    userId: string,
    options?: {
      statuses?: readonly string[];
      limit?: number;
      offset?: number;
    },
    tx?: TransactionToken | null,
  ): Promise<PgConversionRow[]> {
    const statuses = options?.statuses;
    if (statuses && statuses.length === 0) return [];
    const statusClause = statuses
      ? pgSql` AND conversion_status = ANY(${[...statuses]}::text[])`
      : pgSql``;
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgConversionRow>(
      pgSql`SELECT ${SELECT_CONVERSION_COLS} FROM ${this.conversionsTable}
        WHERE user_id = ${userId}${statusClause}
        ORDER BY datetime_conversion DESC, id DESC${limitClause}${offsetClause}`,
    );
  }

  async insert(
    row: PgConversionInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.conversionsTable,
      CONVERSION_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgConversionPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.conversionsTable,
      id,
      CONVERSION_COLUMNS,
      patch,
      tx,
    );
  }

  /**
   * Atomically transitions `conversion_status` when the current status is in
   * `expectedStatuses`, applying any additional `extraPatch` columns.
   */
  async updateStatusCompareAndSet(
    id: string,
    expectedStatuses: readonly string[],
    nextStatus: string,
    extraPatch?: PgConversionPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    if (expectedStatuses.length === 0) return false;
    const patch: PgConversionPatch = {
      ...extraPatch,
      conversion_status: nextStatus,
    };
    return patchWhere(
      this.db,
      this.conversionsTable,
      pgSql`id = ${id} AND conversion_status = ANY(${[...expectedStatuses]}::text[])`,
      CONVERSION_COLUMNS,
      patch,
      tx,
    );
  }
}
