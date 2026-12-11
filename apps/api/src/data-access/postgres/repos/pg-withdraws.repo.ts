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

/** Row shape of `withdraws` from `0007_core_withdraws_and_balances.sql`. */
export interface PgWithdrawRow extends Record<string, unknown> {
  id: string;
  address: string | null;
  account_number: string | null;
  account_name: string | null;
  bank_name: string | null;
  amount_total: string;
  amount_net: string;
  percent_fee: string;
  status: string;
  method: string;
  tx_hash: string | null;
  tx_hash_record: string | null;
  user_id: string;
  conversion_id: Array<string | number | bigint>;
  currency: string;
  slip_file: string | null;
  market: string | null;
  mycashback_id: string[] | null;
  mycashback_voided_at: Date | null;
  mycashback_void_reason: string | null;
  parent_withdraw_id: string | null;
  mycashback_companion_amount: string | null;
  rate: string | null;
  idempotency_key: string | null;
  idempotency_effect_hash: string | null;
  chain_record_state: string | null;
  chain_record_chain_id: string | number | bigint | null;
  chain_record_lease_until: Date | null;
  chain_record_lease_owner: string | null;
  chain_record_confirmed_at: Date | null;
  chain_record_broadcast_hash: string | null;
  chain_record_broadcast_at: Date | null;
  chain_record_attempts: number | null;
  flagged: boolean | null;
  flag_reason: string | null;
  admin_flag_reason: string | null;
  flag_source: string | null;
  admin_flag_reason_flagged: boolean | null;
  rejection_reason: string | null;
  payout_correction_fields: string[] | null;
  payout_correction_note: string | null;
  payout_correction_requested_at: Date | null;
  payout_correction_requested_by: string | null;
  payout_correction_expires_at: Date | null;
  payout_correction_noticed_at: Date | null;
  payout_correction_reminded_at: Date | null;
  rejection_code: string | null;
  payout_correction_corrected_at: Date | null;
  payout_correction_previous_account_number: string | null;
  payout_correction_previous_account_name: string | null;
  payout_correction_previous_bank_name: string | null;
  withdraw_mode: string | null;
  chain: string | null;
  authorization_expires_at: Date | null;
  authorization_state: string | null;
  authorization_request_hash: string | null;
  authorization_signature: string | null;
  authorization_amount_atomic: string | null;
  authorization_conversion_hash: string | null;
  authorization_chain_id: string | number | bigint | null;
  authorization_contract: string | null;
  authorization_slot_active: boolean | null;
  paid_by: string | null;
  paid_at: Date | null;
  approved_by: string | null;
  approved_at: Date | null;
  withdraw_fee_base: string | null;
  withdraw_fee_discount: string | null;
  withdraw_fee_final: string | null;
  gogopass_fee_waiver: string | null;
  gogopass_benefit_period_start: Date | null;
  gogopass_benefit_period_end: Date | null;
  gogopass_benefit_slot: number | null;
  coupon_id: string | null;
  coupon_code: string | null;
  account_closure_payout: boolean | null;
  returned_at: Date | null;
  returned_by: string | null;
  return_reason: string | null;
  return_evidence_file: string | null;
  return_fixed_at: Date | null;
  sla_paused_at: Date | null;
  sla_paused_bank_days: number | null;
  payout_address_differs_from_signin_wallet: boolean | null;
  payout_wallet_step_up_method: string | null;
  payout_wallet_cooldown_ends_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgWithdrawInsert = Pick<
  PgWithdrawRow,
  | 'id'
  | 'amount_total'
  | 'amount_net'
  | 'percent_fee'
  | 'status'
  | 'method'
  | 'user_id'
  | 'conversion_id'
  | 'currency'
> &
  Partial<
    Omit<
      PgWithdrawRow,
      | 'id'
      | 'amount_total'
      | 'amount_net'
      | 'percent_fee'
      | 'status'
      | 'method'
      | 'user_id'
      | 'conversion_id'
      | 'currency'
    >
  >;

export type PgWithdrawPatch = Partial<Omit<PgWithdrawRow, 'id'>>;

const WITHDRAW_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'address', kind: 'scalar' },
  { column: 'account_number', kind: 'scalar' },
  { column: 'account_name', kind: 'scalar' },
  { column: 'bank_name', kind: 'scalar' },
  { column: 'amount_total', kind: 'decimal' },
  { column: 'amount_net', kind: 'decimal' },
  { column: 'percent_fee', kind: 'decimal' },
  { column: 'status', kind: 'scalar' },
  { column: 'method', kind: 'scalar' },
  { column: 'tx_hash', kind: 'scalar' },
  { column: 'tx_hash_record', kind: 'scalar' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'conversion_id', kind: 'bigint[]' },
  { column: 'currency', kind: 'scalar' },
  { column: 'slip_file', kind: 'scalar' },
  { column: 'market', kind: 'scalar' },
  { column: 'mycashback_id', kind: 'text[]' },
  { column: 'mycashback_voided_at', kind: 'timestamptz' },
  { column: 'mycashback_void_reason', kind: 'scalar' },
  { column: 'parent_withdraw_id', kind: 'scalar' },
  { column: 'mycashback_companion_amount', kind: 'decimal' },
  { column: 'rate', kind: 'decimal' },
  { column: 'idempotency_key', kind: 'scalar' },
  { column: 'idempotency_effect_hash', kind: 'scalar' },
  { column: 'chain_record_state', kind: 'scalar' },
  { column: 'chain_record_chain_id', kind: 'bigint' },
  { column: 'chain_record_lease_until', kind: 'timestamptz' },
  { column: 'chain_record_lease_owner', kind: 'scalar' },
  { column: 'chain_record_confirmed_at', kind: 'timestamptz' },
  { column: 'chain_record_broadcast_hash', kind: 'scalar' },
  { column: 'chain_record_broadcast_at', kind: 'timestamptz' },
  { column: 'chain_record_attempts', kind: 'scalar' },
  { column: 'flagged', kind: 'scalar' },
  { column: 'flag_reason', kind: 'scalar' },
  { column: 'admin_flag_reason', kind: 'scalar' },
  { column: 'flag_source', kind: 'scalar' },
  { column: 'admin_flag_reason_flagged', kind: 'scalar' },
  { column: 'rejection_reason', kind: 'scalar' },
  { column: 'payout_correction_fields', kind: 'text[]' },
  { column: 'payout_correction_note', kind: 'scalar' },
  { column: 'payout_correction_requested_at', kind: 'timestamptz' },
  { column: 'payout_correction_requested_by', kind: 'scalar' },
  { column: 'payout_correction_expires_at', kind: 'timestamptz' },
  { column: 'payout_correction_noticed_at', kind: 'timestamptz' },
  { column: 'payout_correction_reminded_at', kind: 'timestamptz' },
  { column: 'rejection_code', kind: 'scalar' },
  { column: 'payout_correction_corrected_at', kind: 'timestamptz' },
  { column: 'payout_correction_previous_account_number', kind: 'scalar' },
  { column: 'payout_correction_previous_account_name', kind: 'scalar' },
  { column: 'payout_correction_previous_bank_name', kind: 'scalar' },
  { column: 'withdraw_mode', kind: 'scalar' },
  { column: 'chain', kind: 'scalar' },
  { column: 'authorization_expires_at', kind: 'timestamptz' },
  { column: 'authorization_state', kind: 'scalar' },
  { column: 'authorization_request_hash', kind: 'scalar' },
  { column: 'authorization_signature', kind: 'scalar' },
  { column: 'authorization_amount_atomic', kind: 'scalar' },
  { column: 'authorization_conversion_hash', kind: 'scalar' },
  { column: 'authorization_chain_id', kind: 'bigint' },
  { column: 'authorization_contract', kind: 'scalar' },
  { column: 'authorization_slot_active', kind: 'scalar' },
  { column: 'paid_by', kind: 'scalar' },
  { column: 'paid_at', kind: 'timestamptz' },
  { column: 'approved_by', kind: 'scalar' },
  { column: 'approved_at', kind: 'timestamptz' },
  { column: 'withdraw_fee_base', kind: 'decimal' },
  { column: 'withdraw_fee_discount', kind: 'decimal' },
  { column: 'withdraw_fee_final', kind: 'decimal' },
  { column: 'gogopass_fee_waiver', kind: 'decimal' },
  { column: 'gogopass_benefit_period_start', kind: 'timestamptz' },
  { column: 'gogopass_benefit_period_end', kind: 'timestamptz' },
  { column: 'gogopass_benefit_slot', kind: 'scalar' },
  { column: 'coupon_id', kind: 'scalar' },
  { column: 'coupon_code', kind: 'scalar' },
  { column: 'account_closure_payout', kind: 'scalar' },
  { column: 'returned_at', kind: 'timestamptz' },
  { column: 'returned_by', kind: 'scalar' },
  { column: 'return_reason', kind: 'scalar' },
  { column: 'return_evidence_file', kind: 'scalar' },
  { column: 'return_fixed_at', kind: 'timestamptz' },
  { column: 'sla_paused_at', kind: 'timestamptz' },
  { column: 'sla_paused_bank_days', kind: 'scalar' },
  { column: 'payout_address_differs_from_signin_wallet', kind: 'scalar' },
  { column: 'payout_wallet_step_up_method', kind: 'scalar' },
  { column: 'payout_wallet_cooldown_ends_at', kind: 'timestamptz' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_WITHDRAW_COLS = pgRaw(
  WITHDRAW_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `withdraws`
 * (`0007_core_withdraws_and_balances.sql`, decision `2A`).
 */
export class PgWithdrawsRepo {
  private readonly withdrawsTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.withdrawsTable = pgTable('withdraws', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgWithdrawRow | null> {
    return executorFor(this.db, tx).queryOne<PgWithdrawRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_COLS} FROM ${this.withdrawsTable} WHERE id = ${id}`,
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
  ): Promise<PgWithdrawRow[]> {
    const statuses = options?.statuses;
    if (statuses && statuses.length === 0) return [];
    const statusClause = statuses
      ? pgSql` AND status = ANY(${[...statuses]}::text[])`
      : pgSql``;
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgWithdrawRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_COLS} FROM ${this.withdrawsTable}
        WHERE user_id = ${userId}${statusClause}
        ORDER BY created_at DESC NULLS LAST, id DESC${limitClause}${offsetClause}`,
    );
  }

  async findByUserIdAndIdempotencyKey(
    userId: string,
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgWithdrawRow | null> {
    return executorFor(this.db, tx).queryOne<PgWithdrawRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_COLS} FROM ${this.withdrawsTable}
        WHERE user_id = ${userId}
          AND idempotency_key = ${key}
          AND idempotency_key > ''`,
    );
  }

  /**
   * Case-insensitive lookup matching `uniq_withdraw_tx_hash_ci`.
   */
  async findByTxHashCaseInsensitive(
    txHash: string,
    tx?: TransactionToken | null,
  ): Promise<PgWithdrawRow | null> {
    return executorFor(this.db, tx).queryOne<PgWithdrawRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_COLS} FROM ${this.withdrawsTable}
        WHERE lower(tx_hash) = lower(${txHash})
          AND tx_hash > ''`,
    );
  }

  async findCompanionsByParentIds(
    parentIds: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgWithdrawRow[]> {
    if (parentIds.length === 0) return [];
    return executorFor(this.db, tx).query<PgWithdrawRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_COLS} FROM ${this.withdrawsTable}
        WHERE parent_withdraw_id = ANY(${[...parentIds]}::text[])`,
    );
  }

  async insert(
    row: PgWithdrawInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.withdrawsTable,
      WITHDRAW_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgWithdrawPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.withdrawsTable,
      id,
      WITHDRAW_COLUMNS,
      patch,
      tx,
    );
  }

  /**
   * Atomically transitions `status` when current `status` is in
   * `expectedStatuses`, applying any additional `extraPatch` columns.
   */
  async updateStatusCompareAndSet(
    id: string,
    expectedStatuses: readonly string[],
    nextStatus: string,
    extraPatch?: PgWithdrawPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    if (expectedStatuses.length === 0) return false;
    const patch: PgWithdrawPatch = {
      ...extraPatch,
      status: nextStatus,
    };
    return patchWhere(
      this.db,
      this.withdrawsTable,
      pgSql`id = ${id} AND status = ANY(${[...expectedStatuses]}::text[])`,
      WITHDRAW_COLUMNS,
      patch,
      tx,
    );
  }
}

/** Row shape of `wallet_adjustments` from `0007_core_withdraws_and_balances.sql`. */
export interface PgWalletAdjustmentRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  type: string;
  amount: string;
  currency: string | null;
  reason: string;
  reward_kind: string | null;
  reference: string | null;
  compensation_order_partner: string | null;
  compensation_order_shop_offer_id: string | number | bigint | null;
  compensation_order_shop_merchant_id: string | number | bigint | null;
  compensation_order_shop_name: string | null;
  compensation_order_order_number: string | null;
  compensation_order_order_number_key: string | null;
  not_for_order: boolean | null;
  partner_reversal_kind: string | null;
  partner_reversal_conversion_object_id: string | null;
  partner_reversal_conversion_id: string | null;
  partner_reversal_source: string | null;
  partner_reversal_episode: number | null;
  partner_reversal_partner_status: string | null;
  partner_reversal_reason_type: string | null;
  partner_reversal_brand: string | null;
  partner_reversal_subject: string | null;
  partner_reversal_bonus_conversion_object_id: string | null;
  partner_reversal_final: boolean | null;
  admin_id: string;
  admin_name: string;
  idempotency_key: string;
  idempotency_effect_hash: string;
  scheduled_id: string | null;
  pay_at: Date | null;
  late: boolean | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgWalletAdjustmentInsert = Pick<
  PgWalletAdjustmentRow,
  | 'id'
  | 'user_id'
  | 'type'
  | 'amount'
  | 'reason'
  | 'admin_id'
  | 'admin_name'
  | 'idempotency_key'
  | 'idempotency_effect_hash'
> &
  Partial<
    Omit<
      PgWalletAdjustmentRow,
      | 'id'
      | 'user_id'
      | 'type'
      | 'amount'
      | 'reason'
      | 'admin_id'
      | 'admin_name'
      | 'idempotency_key'
      | 'idempotency_effect_hash'
    >
  >;

const WALLET_ADJUSTMENT_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'type', kind: 'scalar' },
  { column: 'amount', kind: 'decimal' },
  { column: 'currency', kind: 'scalar' },
  { column: 'reason', kind: 'scalar' },
  { column: 'reward_kind', kind: 'scalar' },
  { column: 'reference', kind: 'scalar' },
  { column: 'compensation_order_partner', kind: 'scalar' },
  { column: 'compensation_order_shop_offer_id', kind: 'bigint' },
  { column: 'compensation_order_shop_merchant_id', kind: 'bigint' },
  { column: 'compensation_order_shop_name', kind: 'scalar' },
  { column: 'compensation_order_order_number', kind: 'scalar' },
  { column: 'compensation_order_order_number_key', kind: 'scalar' },
  { column: 'not_for_order', kind: 'scalar' },
  { column: 'partner_reversal_kind', kind: 'scalar' },
  { column: 'partner_reversal_conversion_object_id', kind: 'scalar' },
  { column: 'partner_reversal_conversion_id', kind: 'scalar' },
  { column: 'partner_reversal_source', kind: 'scalar' },
  { column: 'partner_reversal_episode', kind: 'scalar' },
  { column: 'partner_reversal_partner_status', kind: 'scalar' },
  { column: 'partner_reversal_reason_type', kind: 'scalar' },
  { column: 'partner_reversal_brand', kind: 'scalar' },
  { column: 'partner_reversal_subject', kind: 'scalar' },
  { column: 'partner_reversal_bonus_conversion_object_id', kind: 'scalar' },
  { column: 'partner_reversal_final', kind: 'scalar' },
  { column: 'admin_id', kind: 'scalar' },
  { column: 'admin_name', kind: 'scalar' },
  { column: 'idempotency_key', kind: 'scalar' },
  { column: 'idempotency_effect_hash', kind: 'scalar' },
  { column: 'scheduled_id', kind: 'scalar' },
  { column: 'pay_at', kind: 'timestamptz' },
  { column: 'late', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_WALLET_ADJUSTMENT_COLS = pgRaw(
  WALLET_ADJUSTMENT_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `wallet_adjustments`
 * (`0007_core_withdraws_and_balances.sql`, decision `2A`).
 */
export class PgWalletAdjustmentsRepo {
  private readonly adjustmentsTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.adjustmentsTable = pgTable('wallet_adjustments', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgWalletAdjustmentRow | null> {
    return executorFor(this.db, tx).queryOne<PgWalletAdjustmentRow>(
      pgSql`SELECT ${SELECT_WALLET_ADJUSTMENT_COLS} FROM ${this.adjustmentsTable} WHERE id = ${id}`,
    );
  }

  async findByUserId(
    userId: string,
    options?: { limit?: number; offset?: number },
    tx?: TransactionToken | null,
  ): Promise<PgWalletAdjustmentRow[]> {
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgWalletAdjustmentRow>(
      pgSql`SELECT ${SELECT_WALLET_ADJUSTMENT_COLS} FROM ${this.adjustmentsTable}
        WHERE user_id = ${userId}
        ORDER BY created_at DESC NULLS LAST, id DESC${limitClause}${offsetClause}`,
    );
  }

  async findByUserIdAndIdempotencyKey(
    userId: string,
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgWalletAdjustmentRow | null> {
    return executorFor(this.db, tx).queryOne<PgWalletAdjustmentRow>(
      pgSql`SELECT ${SELECT_WALLET_ADJUSTMENT_COLS} FROM ${this.adjustmentsTable}
        WHERE user_id = ${userId}
          AND idempotency_key = ${key}
          AND idempotency_key > ''`,
    );
  }

  async insert(
    row: PgWalletAdjustmentInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.adjustmentsTable,
      WALLET_ADJUSTMENT_COLUMNS,
      row,
      tx,
    );
  }
}

/** Row shape of `withdraw_methods` from `0007_core_withdraws_and_balances.sql`. */
export interface PgWithdrawMethodRow extends Record<string, unknown> {
  id: string;
  account_no: string;
  account_name: string;
  bank_name: string;
  bank_code: string;
  is_default: boolean | null;
  user_id: string;
  needs_update_at: Date | null;
  needs_update_reason: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgWithdrawMethodInsert = Pick<
  PgWithdrawMethodRow,
  'id' | 'account_no' | 'account_name' | 'bank_name' | 'bank_code' | 'user_id'
> &
  Partial<
    Omit<
      PgWithdrawMethodRow,
      | 'id'
      | 'account_no'
      | 'account_name'
      | 'bank_name'
      | 'bank_code'
      | 'user_id'
    >
  >;

export type PgWithdrawMethodPatch = Partial<Omit<PgWithdrawMethodRow, 'id'>>;

const WITHDRAW_METHOD_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'account_no', kind: 'scalar' },
  { column: 'account_name', kind: 'scalar' },
  { column: 'bank_name', kind: 'scalar' },
  { column: 'bank_code', kind: 'scalar' },
  { column: 'is_default', kind: 'scalar' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'needs_update_at', kind: 'timestamptz' },
  { column: 'needs_update_reason', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_WITHDRAW_METHOD_COLS = pgRaw(
  WITHDRAW_METHOD_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `withdraw_methods`
 * (`0007_core_withdraws_and_balances.sql`, decision `2A`).
 */
export class PgWithdrawMethodsRepo {
  private readonly methodsTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.methodsTable = pgTable('withdraw_methods', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgWithdrawMethodRow | null> {
    return executorFor(this.db, tx).queryOne<PgWithdrawMethodRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_METHOD_COLS} FROM ${this.methodsTable} WHERE id = ${id}`,
    );
  }

  async findByUserId(
    userId: string,
    tx?: TransactionToken | null,
  ): Promise<PgWithdrawMethodRow[]> {
    return executorFor(this.db, tx).query<PgWithdrawMethodRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_METHOD_COLS} FROM ${this.methodsTable}
        WHERE user_id = ${userId}
        ORDER BY is_default DESC NULLS LAST, created_at DESC NULLS LAST, id DESC`,
    );
  }

  async findByUserIdAndAccountNo(
    userId: string,
    accountNo: string,
    tx?: TransactionToken | null,
  ): Promise<PgWithdrawMethodRow | null> {
    return executorFor(this.db, tx).queryOne<PgWithdrawMethodRow>(
      pgSql`SELECT ${SELECT_WITHDRAW_METHOD_COLS} FROM ${this.methodsTable}
        WHERE user_id = ${userId}
          AND account_no = ${accountNo}
          AND account_no > ''`,
    );
  }

  async insert(
    row: PgWithdrawMethodInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.methodsTable,
      WITHDRAW_METHOD_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgWithdrawMethodPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.methodsTable,
      id,
      WITHDRAW_METHOD_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.methodsTable} WHERE id = ${id}`,
    );
    return count === 1;
  }
}
