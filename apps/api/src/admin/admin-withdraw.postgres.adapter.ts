import { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { mergedAccountRefusal } from 'src/user/merged-account-lock';
import {
  payoutMethodIdsForAccounts,
  type PayoutAccountRef,
} from 'src/withdraw/withdraw-returned';

import {
  castError,
  compileMongoFilterToPg,
  decodeDateColumn,
  decodeJsonExtraValue,
  decodeNumericValue,
  decodeObjectIdValue,
  isPlainObject,
  type PgFilterFieldSpec,
} from './admin-3e3-pg.helpers';
import {
  fromUtcIso,
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  utcCol,
} from './admin-b2-pg.helpers';
import {
  AdminWithdrawPort,
  type AdminWithdrawPageRow,
  type AdminWithdrawRow,
  type CompanionFields,
  type MemberSearchPattern,
  type ReleaseWithdrawReservationInRunInput,
  type ReservationReleaseAuditEntry,
  type WithdrawFilter,
  type WithdrawPaging,
  type WithdrawUpdate,
} from './admin-withdraw.port';
import {
  releaseWithdrawReservation,
  type WithdrawReservationReleaseStore,
} from './withdraw-reservation-release';

const HEX_24 = /^[0-9a-f]{24}$/i;
const HIDDEN_RETURN_FIELDS = new Set(['return_reason', 'return_evidence_file']);

function withdrawFieldMap(
  alias: 'w' | '',
): ReadonlyMap<string, PgFilterFieldSpec> {
  const p = alias ? `${alias}.` : '';
  const nullKeys = pgRaw(`${p}stored_null_keys`);
  const absentKeys = pgRaw(`${p}stored_absent_keys`);
  const specs: PgFilterFieldSpec[] = [
    {
      fieldKey: '_id',
      colExpr: pgRaw(`${p}id`),
      kind: 'objectid',
      rawKindCol: pgRaw(`${p}id_kind`),
      rawJsonCol: pgRaw(`${p}id_raw`),
    },
    {
      fieldKey: 'user_id',
      colExpr: pgRaw(`${p}user_id`),
      kind: 'objectid',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}user_id_kind`),
      rawJsonCol: pgRaw(`${p}user_id_raw`),
    },
    {
      fieldKey: 'parent_withdraw_id',
      colExpr: pgRaw(`${p}parent_withdraw_id`),
      kind: 'objectid',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}parent_withdraw_id_kind`),
      rawJsonCol: pgRaw(`${p}parent_withdraw_id_raw`),
    },
    {
      fieldKey: 'mycashback_voided_at',
      colExpr: pgRaw(`${p}mycashback_voided_at`),
      kind: 'timestamptz',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'status',
      colExpr: pgRaw(`${p}status`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}status_kind`),
      rawJsonCol: pgRaw(`${p}status_raw`),
    },
    {
      fieldKey: 'method',
      colExpr: pgRaw(`${p}method`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'market',
      colExpr: pgRaw(`${p}market`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      isNullCol: pgRaw(`${p}market_is_null`),
    },
    {
      fieldKey: 'bank_name',
      colExpr: pgRaw(`${p}bank_name`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'account_number',
      colExpr: pgRaw(`${p}account_number`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'account_name',
      colExpr: pgRaw(`${p}account_name`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'address',
      colExpr: pgRaw(`${p}address`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'slip_file',
      colExpr: pgRaw(`${p}slip_file`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'withdraw_mode',
      colExpr: pgRaw(`${p}withdraw_mode`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'currency',
      colExpr: pgRaw(`${p}currency`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}currency_kind`),
      rawJsonCol: pgRaw(`${p}currency_raw`),
    },
    {
      fieldKey: 'amount_total',
      colExpr: pgRaw(`${p}amount_total`),
      kind: 'decimal',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawJsonCol: pgRaw(`${p}amount_total_raw`),
    },
    {
      fieldKey: 'amount_net',
      colExpr: pgRaw(`${p}amount_net`),
      kind: 'decimal',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}amount_net_kind`),
      rawJsonCol: pgRaw(`${p}amount_net_raw`),
    },
    {
      fieldKey: 'percent_fee',
      colExpr: pgRaw(`${p}percent_fee`),
      kind: 'decimal',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawJsonCol: pgRaw(`${p}percent_fee_raw`),
    },
    {
      fieldKey: 'createdAt',
      colExpr: pgRaw(`${p}created_at`),
      kind: 'timestamptz',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}created_at_kind`),
      rawJsonCol: pgRaw(`${p}created_at_raw`),
    },
    {
      fieldKey: 'updatedAt',
      colExpr: pgRaw(`${p}updated_at`),
      kind: 'timestamptz',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}updated_at_kind`),
      rawJsonCol: pgRaw(`${p}updated_at_raw`),
    },
    {
      fieldKey: 'rejection_code',
      colExpr: pgRaw(`${p}rejection_code`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
    {
      fieldKey: 'flagged',
      colExpr: pgRaw(`${p}flagged`),
      kind: 'boolean',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
      rawKindCol: pgRaw(`${p}flagged_kind`),
      rawJsonCol: pgRaw(`${p}flagged_raw`),
    },
    {
      fieldKey: 'tx_hash',
      colExpr: pgRaw(`${p}tx_hash`),
      kind: 'text',
      nullKeysCol: nullKeys,
      absentKeysCol: absentKeys,
    },
  ];
  return new Map(specs.map((spec) => [spec.fieldKey, spec]));
}

const ALIASED_WITHDRAW_FIELDS = withdrawFieldMap('w');
const UNALIASED_WITHDRAW_FIELDS = withdrawFieldMap('');

type PgWithdrawSqlRow = {
  id: string;
  id_kind: string | null;
  id_raw: unknown;
  address: string | null;
  account_number: string | null;
  account_name: string | null;
  bank_name: string | null;
  amount_total: string | null;
  amount_total_raw: unknown;
  amount_net: string | null;
  amount_net_kind: string | null;
  amount_net_raw: unknown;
  percent_fee: string | null;
  percent_fee_raw: unknown;
  status: string | null;
  status_kind: string | null;
  status_raw: unknown;
  method: string | null;
  tx_hash: string | null;
  tx_hash_record: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  conversion_id: string[] | null;
  currency: string | null;
  currency_kind: string | null;
  currency_raw: unknown;
  slip_file: string | null;
  market: string | null;
  market_is_null: boolean | null;
  mycashback_id: string[] | null;
  mycashback_voided_at: string | null;
  mycashback_void_reason: string | null;
  parent_withdraw_id: string | null;
  parent_withdraw_id_kind: string | null;
  parent_withdraw_id_raw: unknown;
  mycashback_companion_amount: string | null;
  rate: string | null;
  idempotency_key: string | null;
  idempotency_effect_hash: string | null;
  chain_record_state: string | null;
  chain_record_chain_id: string | null;
  chain_record_lease_until: string | null;
  chain_record_lease_owner: string | null;
  chain_record_confirmed_at: string | null;
  chain_record_broadcast_hash: string | null;
  chain_record_broadcast_at: string | null;
  chain_record_attempts: number | null;
  flagged: boolean | null;
  flagged_kind: string | null;
  flagged_raw: unknown;
  flag_reason: string | null;
  flag_reason_kind: string | null;
  flag_reason_raw: unknown;
  admin_flag_reason: string | null;
  flag_source: string | null;
  flag_source_kind: string | null;
  flag_source_raw: unknown;
  admin_flag_reason_flagged: boolean | null;
  rejection_reason: string | null;
  payout_correction_fields: string[] | null;
  payout_correction_note: string | null;
  payout_correction_requested_at: string | null;
  payout_correction_requested_by: string | null;
  payout_correction_expires_at: string | null;
  payout_correction_noticed_at: string | null;
  payout_correction_reminded_at: string | null;
  rejection_code: string | null;
  payout_correction_corrected_at: string | null;
  payout_correction_previous_account_number: string | null;
  payout_correction_previous_account_name: string | null;
  payout_correction_previous_bank_name: string | null;
  withdraw_mode: string | null;
  chain: string | null;
  authorization_expires_at: string | null;
  authorization_state: string | null;
  authorization_request_hash: string | null;
  authorization_signature: string | null;
  authorization_amount_atomic: string | null;
  authorization_conversion_hash: string | null;
  authorization_chain_id: string | null;
  authorization_contract: string | null;
  authorization_slot_active: boolean | null;
  paid_by: string | null;
  paid_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  withdraw_fee_base: string | null;
  withdraw_fee_discount: string | null;
  withdraw_fee_final: string | null;
  gogopass_fee_waiver: string | null;
  gogopass_benefit_period_start: string | null;
  gogopass_benefit_period_end: string | null;
  gogopass_benefit_slot: number | null;
  coupon_id: string | null;
  coupon_code: string | null;
  account_closure_payout: boolean | null;
  returned_at: string | null;
  returned_by: string | null;
  return_reason: string | null;
  return_evidence_file: string | null;
  return_fixed_at: string | null;
  sla_paused_at: string | null;
  sla_paused_bank_days: number | null;
  payout_address_differs_from_signin_wallet: boolean | null;
  payout_wallet_step_up_method: string | null;
  payout_wallet_cooldown_ends_at: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  updated_at_kind: string | null;
  updated_at_raw: unknown;
  version: number | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: unknown;
};

type PgWithdrawnUserCols = {
  u_id: string | null;
  u_username: string | null;
  u_username_kind: string | null;
  u_username_raw: unknown;
  u_email: string | null;
  u_address: string | null;
  u_null_keys: string[] | null;
  u_extra: unknown;
};

const WITHDRAW_SELECT_ALIASED = pgSql`
  w.id, w.id_kind, w.id_raw,
  w.address, w.account_number, w.account_name, w.bank_name,
  w.amount_total::text AS amount_total, w.amount_total_raw,
  w.amount_net::text AS amount_net, w.amount_net_kind, w.amount_net_raw,
  w.percent_fee::text AS percent_fee, w.percent_fee_raw,
  w.status, w.status_kind, w.status_raw,
  w.method, w.tx_hash, w.tx_hash_record,
  w.user_id, w.user_id_kind, w.user_id_raw,
  w.conversion_id::text[] AS conversion_id,
  w.currency, w.currency_kind, w.currency_raw,
  w.slip_file, w.market, w.market_is_null,
  w.mycashback_id,
  ${utcCol('w.mycashback_voided_at', 'mycashback_voided_at')},
  w.mycashback_void_reason,
  w.parent_withdraw_id, w.parent_withdraw_id_kind, w.parent_withdraw_id_raw,
  w.mycashback_companion_amount::text AS mycashback_companion_amount,
  w.rate::text AS rate,
  w.idempotency_key, w.idempotency_effect_hash,
  w.chain_record_state,
  w.chain_record_chain_id::text AS chain_record_chain_id,
  ${utcCol('w.chain_record_lease_until', 'chain_record_lease_until')},
  w.chain_record_lease_owner,
  ${utcCol('w.chain_record_confirmed_at', 'chain_record_confirmed_at')},
  w.chain_record_broadcast_hash,
  ${utcCol('w.chain_record_broadcast_at', 'chain_record_broadcast_at')},
  w.chain_record_attempts,
  w.flagged, w.flagged_kind, w.flagged_raw,
  w.flag_reason, w.flag_reason_kind, w.flag_reason_raw,
  w.admin_flag_reason,
  w.flag_source, w.flag_source_kind, w.flag_source_raw,
  w.admin_flag_reason_flagged,
  w.rejection_reason,
  w.payout_correction_fields, w.payout_correction_note,
  ${utcCol('w.payout_correction_requested_at', 'payout_correction_requested_at')},
  w.payout_correction_requested_by,
  ${utcCol('w.payout_correction_expires_at', 'payout_correction_expires_at')},
  ${utcCol('w.payout_correction_noticed_at', 'payout_correction_noticed_at')},
  ${utcCol('w.payout_correction_reminded_at', 'payout_correction_reminded_at')},
  w.rejection_code,
  ${utcCol('w.payout_correction_corrected_at', 'payout_correction_corrected_at')},
  w.payout_correction_previous_account_number,
  w.payout_correction_previous_account_name,
  w.payout_correction_previous_bank_name,
  w.withdraw_mode, w.chain,
  ${utcCol('w.authorization_expires_at', 'authorization_expires_at')},
  w.authorization_state, w.authorization_request_hash, w.authorization_signature,
  w.authorization_amount_atomic, w.authorization_conversion_hash,
  w.authorization_chain_id::text AS authorization_chain_id,
  w.authorization_contract, w.authorization_slot_active,
  w.paid_by,
  ${utcCol('w.paid_at', 'paid_at')},
  w.approved_by,
  ${utcCol('w.approved_at', 'approved_at')},
  w.withdraw_fee_base::text AS withdraw_fee_base,
  w.withdraw_fee_discount::text AS withdraw_fee_discount,
  w.withdraw_fee_final::text AS withdraw_fee_final,
  w.gogopass_fee_waiver::text AS gogopass_fee_waiver,
  ${utcCol('w.gogopass_benefit_period_start', 'gogopass_benefit_period_start')},
  ${utcCol('w.gogopass_benefit_period_end', 'gogopass_benefit_period_end')},
  w.gogopass_benefit_slot,
  w.coupon_id, w.coupon_code, w.account_closure_payout,
  ${utcCol('w.returned_at', 'returned_at')},
  w.returned_by,
  w.return_reason, w.return_evidence_file,
  ${utcCol('w.return_fixed_at', 'return_fixed_at')},
  ${utcCol('w.sla_paused_at', 'sla_paused_at')},
  w.sla_paused_bank_days,
  w.payout_address_differs_from_signin_wallet,
  w.payout_wallet_step_up_method,
  ${utcCol('w.payout_wallet_cooldown_ends_at', 'payout_wallet_cooldown_ends_at')},
  ${utcCol('w.created_at', 'created_at')}, w.created_at_kind, w.created_at_raw,
  ${utcCol('w.updated_at', 'updated_at')}, w.updated_at_kind, w.updated_at_raw,
  w.version, w.stored_null_keys, w.stored_absent_keys, w.extra
`;

function decodeWithdrawRow(
  row: PgWithdrawSqlRow,
  options: {
    readonly hydrated: boolean;
    readonly includeReturnReason: boolean;
    readonly includeReturnEvidence: boolean;
  },
): Record<string, unknown> {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: row.id_kind === 'string' ? row.id : new Types.ObjectId(row.id),
  };

  const setField = (key: string, value: unknown, explicitNull = false) => {
    if (key === 'return_reason' && !options.includeReturnReason) return;
    if (key === 'return_evidence_file' && !options.includeReturnEvidence)
      return;
    if (absent.has(key)) return;
    if (nulls.has(key) || explicitNull) {
      out[key] = null;
      return;
    }
    if (value !== undefined && value !== null) {
      out[key] = value;
    }
  };

  const numOrRaw = (
    numStr: string | null,
    raw: unknown,
    castToNumber: boolean,
  ) => {
    if (raw !== null && raw !== undefined) {
      if (castToNumber && typeof raw === 'string' && raw.trim() !== '') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return parsed;
      }
      return raw;
    }
    return decodeNumericValue(numStr);
  };

  setField('address', row.address);
  setField('account_number', row.account_number);
  setField('account_name', row.account_name);
  setField('bank_name', row.bank_name);
  setField(
    'amount_total',
    numOrRaw(row.amount_total, row.amount_total_raw, options.hydrated),
  );
  setField(
    'amount_net',
    numOrRaw(row.amount_net, row.amount_net_raw, options.hydrated),
    row.amount_net_kind === 'null',
  );
  setField(
    'percent_fee',
    numOrRaw(row.percent_fee, row.percent_fee_raw, options.hydrated),
  );
  setField(
    'status',
    row.status_raw !== null && row.status_raw !== undefined
      ? row.status_raw
      : row.status,
    row.status_kind === 'null',
  );
  setField('method', row.method);
  setField('tx_hash', row.tx_hash);
  setField('tx_hash_record', row.tx_hash_record);
  setField(
    'user_id',
    row.user_id_kind === 'string' && row.user_id_raw !== undefined
      ? row.user_id_raw
      : decodeObjectIdValue(row.user_id),
    row.user_id_kind === 'null',
  );

  if (!absent.has('conversion_id')) {
    if (nulls.has('conversion_id')) out.conversion_id = null;
    else if (row.conversion_id !== null) {
      out.conversion_id = row.conversion_id.map(Number);
    }
  }
  setField(
    'currency',
    row.currency_raw !== null && row.currency_raw !== undefined
      ? row.currency_raw
      : row.currency,
    row.currency_kind === 'null',
  );
  setField('slip_file', row.slip_file);
  setField('market', row.market, Boolean(row.market_is_null));
  setField('mycashback_id', row.mycashback_id);
  setField('mycashback_voided_at', fromUtcIso(row.mycashback_voided_at));
  setField('mycashback_void_reason', row.mycashback_void_reason);
  setField(
    'parent_withdraw_id',
    row.parent_withdraw_id_kind === 'string' &&
      row.parent_withdraw_id_raw !== undefined
      ? row.parent_withdraw_id_raw
      : decodeObjectIdValue(row.parent_withdraw_id),
    row.parent_withdraw_id_kind === 'null',
  );
  setField(
    'mycashback_companion_amount',
    decodeNumericValue(row.mycashback_companion_amount),
  );
  setField('rate', decodeNumericValue(row.rate));
  setField('idempotency_key', row.idempotency_key);
  setField('idempotency_effect_hash', row.idempotency_effect_hash);
  setField('chain_record_state', row.chain_record_state);
  setField(
    'chain_record_chain_id',
    decodeNumericValue(row.chain_record_chain_id),
  );
  setField(
    'chain_record_lease_until',
    fromUtcIso(row.chain_record_lease_until),
  );
  setField('chain_record_lease_owner', row.chain_record_lease_owner);
  setField(
    'chain_record_confirmed_at',
    fromUtcIso(row.chain_record_confirmed_at),
  );
  setField('chain_record_broadcast_hash', row.chain_record_broadcast_hash);
  setField(
    'chain_record_broadcast_at',
    fromUtcIso(row.chain_record_broadcast_at),
  );
  setField('chain_record_attempts', row.chain_record_attempts);
  setField(
    'flagged',
    row.flagged_raw !== null && row.flagged_raw !== undefined
      ? row.flagged_raw
      : row.flagged,
    row.flagged_kind === 'null',
  );
  setField(
    'flag_reason',
    row.flag_reason_raw !== null && row.flag_reason_raw !== undefined
      ? row.flag_reason_raw
      : row.flag_reason,
    row.flag_reason_kind === 'null',
  );
  setField('admin_flag_reason', row.admin_flag_reason);
  setField(
    'flag_source',
    row.flag_source_raw !== null && row.flag_source_raw !== undefined
      ? row.flag_source_raw
      : row.flag_source,
    row.flag_source_kind === 'null',
  );
  setField('admin_flag_reason_flagged', row.admin_flag_reason_flagged);
  setField('rejection_reason', row.rejection_reason);
  setField('payout_correction_fields', row.payout_correction_fields);
  setField('payout_correction_note', row.payout_correction_note);
  setField(
    'payout_correction_requested_at',
    fromUtcIso(row.payout_correction_requested_at),
  );
  setField(
    'payout_correction_requested_by',
    row.payout_correction_requested_by,
  );
  setField(
    'payout_correction_expires_at',
    fromUtcIso(row.payout_correction_expires_at),
  );
  setField(
    'payout_correction_noticed_at',
    fromUtcIso(row.payout_correction_noticed_at),
  );
  setField(
    'payout_correction_reminded_at',
    fromUtcIso(row.payout_correction_reminded_at),
  );
  setField('rejection_code', row.rejection_code);
  setField(
    'payout_correction_corrected_at',
    fromUtcIso(row.payout_correction_corrected_at),
  );
  setField(
    'payout_correction_previous_account_number',
    row.payout_correction_previous_account_number,
  );
  setField(
    'payout_correction_previous_account_name',
    row.payout_correction_previous_account_name,
  );
  setField(
    'payout_correction_previous_bank_name',
    row.payout_correction_previous_bank_name,
  );
  setField('withdraw_mode', row.withdraw_mode);
  setField('chain', row.chain);
  setField(
    'authorization_expires_at',
    fromUtcIso(row.authorization_expires_at),
  );
  setField('authorization_state', row.authorization_state);
  setField('authorization_request_hash', row.authorization_request_hash);
  setField('authorization_signature', row.authorization_signature);
  setField('authorization_amount_atomic', row.authorization_amount_atomic);
  setField('authorization_conversion_hash', row.authorization_conversion_hash);
  setField(
    'authorization_chain_id',
    decodeNumericValue(row.authorization_chain_id),
  );
  setField('authorization_contract', row.authorization_contract);
  setField('authorization_slot_active', row.authorization_slot_active);
  setField('paid_by', row.paid_by);
  setField('paid_at', fromUtcIso(row.paid_at));
  setField('approved_by', row.approved_by);
  setField('approved_at', fromUtcIso(row.approved_at));
  setField('withdraw_fee_base', decodeNumericValue(row.withdraw_fee_base));
  setField(
    'withdraw_fee_discount',
    decodeNumericValue(row.withdraw_fee_discount),
  );
  setField('withdraw_fee_final', decodeNumericValue(row.withdraw_fee_final));
  setField('gogopass_fee_waiver', decodeNumericValue(row.gogopass_fee_waiver));
  setField(
    'gogopass_benefit_period_start',
    fromUtcIso(row.gogopass_benefit_period_start),
  );
  setField(
    'gogopass_benefit_period_end',
    fromUtcIso(row.gogopass_benefit_period_end),
  );
  setField('gogopass_benefit_slot', row.gogopass_benefit_slot);
  setField('coupon_id', decodeObjectIdValue(row.coupon_id));
  setField('coupon_code', row.coupon_code);
  setField('account_closure_payout', row.account_closure_payout);
  setField('returned_at', fromUtcIso(row.returned_at));
  setField('returned_by', row.returned_by);
  setField('return_reason', row.return_reason);
  setField('return_evidence_file', row.return_evidence_file);
  setField('return_fixed_at', fromUtcIso(row.return_fixed_at));
  setField('sla_paused_at', fromUtcIso(row.sla_paused_at));
  setField('sla_paused_bank_days', row.sla_paused_bank_days);
  setField(
    'payout_address_differs_from_signin_wallet',
    row.payout_address_differs_from_signin_wallet,
  );
  setField('payout_wallet_step_up_method', row.payout_wallet_step_up_method);
  setField(
    'payout_wallet_cooldown_ends_at',
    fromUtcIso(row.payout_wallet_cooldown_ends_at),
  );
  setField(
    'createdAt',
    decodeDateColumn(row.created_at, row.created_at_kind, row.created_at_raw),
    row.created_at_kind === 'null',
  );
  setField(
    'updatedAt',
    decodeDateColumn(row.updated_at, row.updated_at_kind, row.updated_at_raw),
    row.updated_at_kind === 'null',
  );
  if (row.version !== null) {
    out.__v = row.version;
  }

  if (isPlainObject(row.extra)) {
    for (const [k, v] of Object.entries(row.extra)) {
      if (HIDDEN_RETURN_FIELDS.has(k)) {
        if (k === 'return_reason' && !options.includeReturnReason) continue;
        if (k === 'return_evidence_file' && !options.includeReturnEvidence) {
          continue;
        }
      }
      if (!absent.has(k) && !(k in out)) {
        out[k] = decodeJsonExtraValue(v);
      }
    }
  }

  if (options.hydrated) {
    if (!('conversion_id' in out)) out.conversion_id = [];
    if (!('mycashback_id' in out)) out.mycashback_id = [];
    if (!('payout_correction_fields' in out)) out.payout_correction_fields = [];
    if (!('mycashback_voided_at' in out)) out.mycashback_voided_at = null;
    if (!('mycashback_void_reason' in out)) out.mycashback_void_reason = null;
    if (!('chain_record_attempts' in out)) out.chain_record_attempts = 0;
    if (!('flagged' in out)) out.flagged = false;
    if (!('withdraw_mode' in out)) out.withdraw_mode = 'auto';
  }

  return out;
}

type UpdatableFieldSpec = {
  readonly col: string;
  readonly kind: 'text' | 'timestamptz' | 'text[]' | 'integer';
  readonly extraSet?: PgSqlFragment[];
};

const UPDATABLE_WITHDRAW_FIELDS: ReadonlyMap<string, UpdatableFieldSpec> =
  new Map([
    [
      'status',
      {
        col: 'status',
        kind: 'text',
        extraSet: [pgSql`status_kind = NULL`, pgSql`status_raw = NULL`],
      },
    ],
    ['slip_file', { col: 'slip_file', kind: 'text' }],
    ['approved_by', { col: 'approved_by', kind: 'text' }],
    ['approved_at', { col: 'approved_at', kind: 'timestamptz' }],
    ['rejection_reason', { col: 'rejection_reason', kind: 'text' }],
    ['rejection_code', { col: 'rejection_code', kind: 'text' }],
    [
      'payout_correction_fields',
      { col: 'payout_correction_fields', kind: 'text[]' },
    ],
    ['payout_correction_note', { col: 'payout_correction_note', kind: 'text' }],
    [
      'payout_correction_requested_at',
      { col: 'payout_correction_requested_at', kind: 'timestamptz' },
    ],
    [
      'payout_correction_requested_by',
      { col: 'payout_correction_requested_by', kind: 'text' },
    ],
    [
      'payout_correction_expires_at',
      { col: 'payout_correction_expires_at', kind: 'timestamptz' },
    ],
    [
      'payout_correction_noticed_at',
      { col: 'payout_correction_noticed_at', kind: 'timestamptz' },
    ],
    [
      'payout_correction_reminded_at',
      { col: 'payout_correction_reminded_at', kind: 'timestamptz' },
    ],
    ['returned_at', { col: 'returned_at', kind: 'timestamptz' }],
    ['returned_by', { col: 'returned_by', kind: 'text' }],
    ['return_reason', { col: 'return_reason', kind: 'text' }],
    ['return_evidence_file', { col: 'return_evidence_file', kind: 'text' }],
    ['return_fixed_at', { col: 'return_fixed_at', kind: 'timestamptz' }],
    ['sla_paused_at', { col: 'sla_paused_at', kind: 'timestamptz' }],
    ['sla_paused_bank_days', { col: 'sla_paused_bank_days', kind: 'integer' }],
    ['withdraw_mode', { col: 'withdraw_mode', kind: 'text' }],
    [
      'mycashback_voided_at',
      { col: 'mycashback_voided_at', kind: 'timestamptz' },
    ],
    ['mycashback_void_reason', { col: 'mycashback_void_reason', kind: 'text' }],
  ]);

function compileWithdrawUpdate(
  update: WithdrawUpdate,
  stamp: Date,
): PgSqlFragment {
  if (!isPlainObject(update)) {
    throw new Error('Withdraw update must be a plain object');
  }
  const { $set, $unset, ...rest } = update;
  if (Object.keys(rest).length > 0) {
    throw new Error(
      `Unsupported withdraw update operators: ${Object.keys(rest).join(', ')}`,
    );
  }
  const setObj = isPlainObject($set) ? $set : {};
  const unsetObj = isPlainObject($unset) ? $unset : {};

  const fragments: PgSqlFragment[] = [];
  const addNullKeys: string[] = [];
  const removeNullKeys: string[] = [];
  const addAbsentKeys: string[] = [];
  const removeAbsentKeys: string[] = [];

  for (const [key, val] of Object.entries(setObj)) {
    const spec = UPDATABLE_WITHDRAW_FIELDS.get(key);
    if (!spec) {
      throw new Error(`Unsupported withdraw $set field: ${key}`);
    }
    const colSql = pgRaw(spec.col);
    if (val === null) {
      fragments.push(pgSql`${colSql} = NULL`);
      addNullKeys.push(key);
      removeAbsentKeys.push(key);
    } else if (val === undefined) {
      throw new Error(`Withdraw $set field ${key} cannot be undefined`);
    } else {
      removeNullKeys.push(key);
      removeAbsentKeys.push(key);
      switch (spec.kind) {
        case 'timestamptz': {
          const dt = val instanceof Date ? val : new Date(String(val));
          if (Number.isNaN(dt.getTime())) {
            throw castError('Date', key, val);
          }
          fragments.push(pgSql`${colSql} = ${dt.toISOString()}::timestamptz`);
          break;
        }
        case 'text[]': {
          if (!Array.isArray(val)) {
            throw new Error(`Expected array for ${key}`);
          }
          const items = val.map((item) => String(item));
          fragments.push(pgSql`${colSql} = ${items}::text[]`);
          break;
        }
        case 'integer': {
          const num = Number(val);
          if (!Number.isFinite(num)) throw castError('Number', key, val);
          fragments.push(pgSql`${colSql} = ${Math.trunc(num)}::integer`);
          break;
        }
        default:
          fragments.push(pgSql`${colSql} = ${String(val)}`);
          break;
      }
    }
    if (spec.extraSet) fragments.push(...spec.extraSet);
  }

  for (const key of Object.keys(unsetObj)) {
    const spec = UPDATABLE_WITHDRAW_FIELDS.get(key);
    if (!spec) {
      throw new Error(`Unsupported withdraw $unset field: ${key}`);
    }
    fragments.push(pgSql`${pgRaw(spec.col)} = NULL`);
    if (spec.extraSet) fragments.push(...spec.extraSet);
    removeNullKeys.push(key);
    addAbsentKeys.push(key);
  }

  fragments.push(pgSql`updated_at = ${stamp.toISOString()}::timestamptz`);
  fragments.push(pgSql`updated_at_kind = NULL`);
  fragments.push(pgSql`updated_at_raw = NULL`);
  removeNullKeys.push('updatedAt', 'updated_at');
  removeAbsentKeys.push('updatedAt', 'updated_at');

  if (addNullKeys.length > 0 || removeNullKeys.length > 0) {
    let expr = pgSql`COALESCE(stored_null_keys, '{}'::text[])`;
    for (const k of removeNullKeys) {
      expr = pgSql`array_remove(${expr}, ${k})`;
    }
    for (const k of addNullKeys) {
      expr = pgSql`CASE WHEN ${k} = ANY(${expr}) THEN ${expr} ELSE array_append(${expr}, ${k}) END`;
    }
    fragments.push(pgSql`stored_null_keys = NULLIF(${expr}, '{}'::text[])`);
  }

  if (addAbsentKeys.length > 0 || removeAbsentKeys.length > 0) {
    let expr = pgSql`COALESCE(stored_absent_keys, '{}'::text[])`;
    for (const k of removeAbsentKeys) {
      expr = pgSql`array_remove(${expr}, ${k})`;
    }
    for (const k of addAbsentKeys) {
      expr = pgSql`CASE WHEN ${k} = ANY(${expr}) THEN ${expr} ELSE array_append(${expr}, ${k}) END`;
    }
    fragments.push(pgSql`stored_absent_keys = NULLIF(${expr}, '{}'::text[])`);
  }

  return pgJoin(fragments, ', ');
}

export class PostgresAdminWithdrawAdapter extends AdminWithdrawPort {
  private readonly withdrawsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly withdrawMethodsTable: PgRawSql;
  private readonly goGoPassRedemptionsTable: PgRawSql;
  private readonly couponRedemptionsTable: PgRawSql;
  private readonly couponsTable: PgRawSql;

  constructor(
    private readonly connection: PgConnection,
    schema?: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    super();
    this.withdrawsTable = pgTable('withdraws', schema);
    this.usersTable = pgTable('users', schema);
    this.withdrawMethodsTable = pgTable('withdraw_methods', schema);
    this.goGoPassRedemptionsTable = pgTable(
      'gogopass_benefit_redemptions',
      schema,
    );
    this.couponRedemptionsTable = pgTable(
      'withdraw_fee_coupon_redemptions',
      schema,
    );
    this.couponsTable = pgTable('withdraw_fee_coupons', schema);
  }

  async withdrawerIds(scope: WithdrawFilter): Promise<unknown[]> {
    const whereSql = compileMongoFilterToPg(scope, UNALIASED_WITHDRAW_FIELDS, {
      schemaCast: true,
    });
    const rows = await toPgExecutor(this.connection).query<{
      user_id: string | null;
      user_id_kind: string | null;
      user_id_raw: unknown;
    }>(pgSql`
      SELECT DISTINCT user_id, user_id_kind, user_id_raw
      FROM ${this.withdrawsTable}
      WHERE ${whereSql}
    `);
    return rows.map((row) =>
      row.user_id_kind === 'null'
        ? null
        : row.user_id_kind === 'string' && row.user_id_raw !== undefined
          ? row.user_id_raw
          : decodeObjectIdValue(row.user_id),
    );
  }

  async matchingWithdrawers(
    ids: readonly unknown[],
    pattern: MemberSearchPattern,
  ): Promise<unknown[]> {
    const hexIds: string[] = [];
    for (const id of ids) {
      if (id instanceof Types.ObjectId) {
        hexIds.push(id.toHexString().toLowerCase());
      } else if (typeof id === 'string' && HEX_24.test(id)) {
        hexIds.push(id.toLowerCase());
      }
    }
    if (hexIds.length === 0) return [];
    const rx = compileMongoFilterToPg(
      { $or: [{ email: pattern }, { username: pattern }] },
      new Map<string, PgFilterFieldSpec>([
        ['email', { fieldKey: 'email', colExpr: pgRaw('email'), kind: 'text' }],
        [
          'username',
          { fieldKey: 'username', colExpr: pgRaw('username'), kind: 'text' },
        ],
      ]),
    );
    const rows = await toPgExecutor(this.connection).query<{
      id: string;
    }>(pgSql`
      SELECT id
      FROM ${this.usersTable}
      WHERE id = ANY(${hexIds}::text[])
        AND ${rx}
    `);
    return rows.map((row) => new Types.ObjectId(row.id));
  }

  async withdrawPage(
    filter: WithdrawFilter,
    paging: WithdrawPaging,
  ): Promise<AdminWithdrawPageRow[]> {
    const whereSql = compileMongoFilterToPg(filter, ALIASED_WITHDRAW_FIELDS, {
      schemaCast: true,
    });
    const sortDir = paging.sortDirection === 1 ? pgRaw('ASC') : pgRaw('DESC');
    const rows = await toPgExecutor(this.connection).query<
      PgWithdrawSqlRow & PgWithdrawnUserCols
    >(pgSql`
      SELECT ${WITHDRAW_SELECT_ALIASED},
        u.id AS u_id,
        u.username AS u_username,
        u.username_kind AS u_username_kind,
        u.username_raw AS u_username_raw,
        u.email AS u_email,
        u.address AS u_address,
        u.stored_null_keys AS u_null_keys,
        u.extra AS u_extra
      FROM ${this.withdrawsTable} w
      LEFT JOIN ${this.usersTable} u
        ON u.id = w.user_id
       AND (w.user_id_kind IS NULL OR w.user_id_kind = 'objectid')
       AND NOT ('user_id' = ANY(COALESCE(w.stored_absent_keys, '{}'::text[])))
       AND NOT ('user_id' = ANY(COALESCE(w.stored_null_keys, '{}'::text[])))
      WHERE ${whereSql}
      ORDER BY w.created_at ${sortDir}, w.seq ASC NULLS LAST, w.id ASC
      LIMIT ${paging.limit} OFFSET ${paging.skip}
    `);

    return rows.map((row) => {
      const base = decodeWithdrawRow(row, {
        hydrated: true,
        includeReturnReason: true,
        includeReturnEvidence: true,
      });
      if (!row.u_id) {
        base.user_id = null;
      } else {
        const uNulls = new Set(row.u_null_keys ?? []);
        const uExtra = isPlainObject(row.u_extra) ? row.u_extra : {};
        const populated: Record<string, unknown> = {
          _id: new Types.ObjectId(row.u_id),
        };
        if (uNulls.has('username')) populated.username = null;
        else if (
          row.u_username_kind === 'number' &&
          row.u_username_raw !== null &&
          row.u_username_raw !== undefined
        ) {
          populated.username = String(row.u_username_raw);
        } else if (row.u_username !== null) {
          populated.username = String(row.u_username);
        }

        if (uNulls.has('email')) populated.email = null;
        else if (typeof uExtra.email === 'number') {
          populated.email = String(uExtra.email);
        } else if (row.u_email !== null) {
          populated.email = String(row.u_email);
        }

        populated.address =
          row.u_address !== null && row.u_address !== undefined
            ? String(row.u_address)
            : '';
        base.user_id = populated;
      }
      return base as AdminWithdrawPageRow;
    });
  }

  async countWithdraws(filter: WithdrawFilter): Promise<number> {
    const whereSql = compileMongoFilterToPg(filter, UNALIASED_WITHDRAW_FIELDS, {
      schemaCast: true,
    });
    const row = await toPgExecutor(this.connection).queryOne<{ count: number }>(
      pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${this.withdrawsTable}
        WHERE ${whereSql}
      `,
    );
    return row?.count ?? 0;
  }

  async liveCompanionsOf(
    parentIds: readonly unknown[],
    fields: CompanionFields,
  ): Promise<AdminWithdrawRow[]> {
    const hexIds: string[] = [];
    for (const id of parentIds) {
      if (id instanceof Types.ObjectId)
        hexIds.push(id.toHexString().toLowerCase());
      else if (typeof id === 'string' && HEX_24.test(id))
        hexIds.push(id.toLowerCase());
    }
    if (hexIds.length === 0) return [];
    const rows = await toPgExecutor(this.connection)
      .query<PgWithdrawSqlRow>(pgSql`
      SELECT ${WITHDRAW_SELECT_ALIASED}
      FROM ${this.withdrawsTable} w
      WHERE w.parent_withdraw_id = ANY(${hexIds}::text[])
        AND w.mycashback_voided_at IS NULL
      ORDER BY w.seq ASC NULLS LAST, w.id ASC
    `);
    return rows.map((row) => {
      const full = decodeWithdrawRow(row, {
        hydrated: false,
        includeReturnReason: false,
        includeReturnEvidence: false,
      });
      if (fields === 'summary') {
        const out: Record<string, unknown> = { _id: full._id };
        for (const k of ['parent_withdraw_id', 'amount_total', 'status']) {
          if (k in full) out[k] = full[k];
        }
        return out as AdminWithdrawRow;
      }
      return full as AdminWithdrawRow;
    });
  }

  async withdrawSummaryParents(
    filter: WithdrawFilter,
  ): Promise<AdminWithdrawRow[]> {
    const whereSql = compileMongoFilterToPg(filter, ALIASED_WITHDRAW_FIELDS, {
      schemaCast: true,
    });
    const rows = await toPgExecutor(this.connection)
      .query<PgWithdrawSqlRow>(pgSql`
      SELECT ${WITHDRAW_SELECT_ALIASED}
      FROM ${this.withdrawsTable} w
      WHERE ${whereSql}
      ORDER BY w.seq ASC NULLS LAST, w.id ASC
    `);
    const summaryKeys = [
      'status',
      'method',
      'amount_total',
      'percent_fee',
      'withdraw_fee_final',
      'currency',
      'bank_name',
      'createdAt',
    ];
    return rows.map((row) => {
      const full = decodeWithdrawRow(row, {
        hydrated: false,
        includeReturnReason: false,
        includeReturnEvidence: false,
      });
      const out: Record<string, unknown> = { _id: full._id };
      for (const k of summaryKeys) {
        if (k in full) out[k] = full[k];
      }
      return out as AdminWithdrawRow;
    });
  }

  async withdrawInRun(
    tx: TransactionToken,
    id: unknown,
  ): Promise<AdminWithdrawRow | null> {
    const exec = resolvePgExecutor(this.connection, tx);
    const idHex = requireObjectIdHex(id, '_id');
    const row = await exec.queryOne<PgWithdrawSqlRow>(pgSql`
      SELECT ${WITHDRAW_SELECT_ALIASED}
      FROM ${this.withdrawsTable} w
      WHERE w.id = ${idHex}
      LIMIT 1
    `);
    return row
      ? (decodeWithdrawRow(row, {
          hydrated: true,
          includeReturnReason: false,
          includeReturnEvidence: false,
        }) as AdminWithdrawRow)
      : null;
  }

  async liveCompanionsInRun(
    tx: TransactionToken,
    parentId: unknown,
  ): Promise<AdminWithdrawRow[]> {
    const exec = resolvePgExecutor(this.connection, tx);
    const parentHex = requireObjectIdHex(parentId, 'parent_withdraw_id');
    const rows = await exec.query<PgWithdrawSqlRow>(pgSql`
      SELECT ${WITHDRAW_SELECT_ALIASED}
      FROM ${this.withdrawsTable} w
      WHERE w.parent_withdraw_id = ${parentHex}
        AND w.mycashback_voided_at IS NULL
      ORDER BY w.seq ASC NULLS LAST, w.id ASC
    `);
    return rows.map(
      (row) =>
        decodeWithdrawRow(row, {
          hydrated: false,
          includeReturnReason: false,
          includeReturnEvidence: false,
        }) as AdminWithdrawRow,
    );
  }

  async casWithdrawInRun(
    tx: TransactionToken,
    cas: WithdrawFilter,
    update: WithdrawUpdate,
  ): Promise<AdminWithdrawRow | null> {
    const exec = resolvePgExecutor(this.connection, tx);
    const whereSql = compileMongoFilterToPg(cas, UNALIASED_WITHDRAW_FIELDS, {
      schemaCast: true,
    });
    const setSql = compileWithdrawUpdate(update, this.clock());
    try {
      const updated = await exec.queryOne<{ id: string }>(pgSql`
        WITH target AS (
          SELECT id
          FROM ${this.withdrawsTable}
          WHERE ${whereSql}
          ORDER BY seq ASC NULLS LAST, id ASC
          LIMIT 1
          FOR UPDATE
        )
        UPDATE ${this.withdrawsTable} w
        SET ${setSql}
        FROM target
        WHERE w.id = target.id
        RETURNING w.id
      `);
      if (!updated) return null;
      const row = await exec.queryOne<PgWithdrawSqlRow>(pgSql`
        SELECT ${WITHDRAW_SELECT_ALIASED}
        FROM ${this.withdrawsTable} w
        WHERE w.id = ${updated.id}
        LIMIT 1
      `);
      return row
        ? (decodeWithdrawRow(row, {
            hydrated: true,
            includeReturnReason: false,
            includeReturnEvidence: false,
          }) as AdminWithdrawRow)
        : null;
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  private async updateLiveCompanions(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<number> {
    const exec = resolvePgExecutor(this.connection, tx);
    const parentHex = requireObjectIdHex(parentId, 'parent_withdraw_id');
    const statusStr = String(status);
    const setSql = compileWithdrawUpdate(update, this.clock());
    try {
      return await exec.execute(pgSql`
        UPDATE ${this.withdrawsTable}
        SET ${setSql}
        WHERE parent_withdraw_id = ${parentHex}
          AND mycashback_voided_at IS NULL
          AND status = ${statusStr}
      `);
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async correctCompanionPayoutsInRun(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<void> {
    await this.updateLiveCompanions(tx, parentId, status, update);
  }

  async moveCompanionStatusInRun(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<number> {
    return this.updateLiveCompanions(tx, parentId, status, update);
  }

  async findWithdrawOwnerInRun(
    tx: TransactionToken,
    userId: unknown,
  ): Promise<Record<string, unknown> | null> {
    const exec = resolvePgExecutor(this.connection, tx);
    const idHex = requireObjectIdHex(userId, '_id');
    const row = await exec.queryOne<{
      id: string;
      id_firebase: string;
      email: string | null;
      username: string | null;
      username_kind: string | null;
      username_raw: unknown;
      address: string | null;
      country: string | null;
      market: string | null;
      locale: string | null;
      disabled: boolean | null;
      disabled_text: string | null;
      wallet_frozen: boolean | null;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
      withdraw_lock_seq: string | null;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      updated_at: string | null;
      stored_null_keys: string[] | null;
      extra: unknown;
    }>(pgSql`
      SELECT id, id_firebase, email, username, username_kind, username_raw,
        address, country, market, locale, disabled, disabled_text, wallet_frozen,
        merged_into_user_id, merged_into_user_id_raw,
        withdraw_lock_seq::text AS withdraw_lock_seq,
        ${utcCol('created_at', 'created_at')}, created_at_kind, created_at_raw,
        ${utcCol('updated_at', 'updated_at')}, stored_null_keys, extra
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;

    const nulls = new Set(row.stored_null_keys ?? []);
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
      id_firebase: row.id_firebase,
    };
    const setVal = (k: string, v: unknown) => {
      if (nulls.has(k)) out[k] = null;
      else if (v !== null && v !== undefined) out[k] = v;
    };
    if (nulls.has('username')) out.username = null;
    else if (
      row.username_kind === 'number' &&
      row.username_raw !== null &&
      row.username_raw !== undefined
    ) {
      out.username = row.username_raw;
    } else if (row.username !== null) out.username = row.username;

    setVal('email', row.email);
    setVal('address', row.address);
    setVal('country', row.country);
    setVal('market', row.market);
    setVal('locale', row.locale);
    setVal(
      'disabled',
      row.disabled_text !== null ? row.disabled_text : row.disabled,
    );
    setVal('wallet_frozen', row.wallet_frozen);
    setVal(
      'merged_into_user_id',
      row.merged_into_user_id !== null
        ? decodeObjectIdValue(row.merged_into_user_id)
        : row.merged_into_user_id_raw !== null &&
            row.merged_into_user_id_raw !== undefined
          ? row.merged_into_user_id_raw
          : undefined,
    );
    setVal('withdraw_lock_seq', decodeNumericValue(row.withdraw_lock_seq));
    setVal(
      'createdAt',
      decodeDateColumn(row.created_at, row.created_at_kind, row.created_at_raw),
    );
    setVal('updatedAt', fromUtcIso(row.updated_at));
    if (isPlainObject(row.extra)) {
      for (const [k, v] of Object.entries(row.extra)) {
        if (!(k in out)) out[k] = decodeJsonExtraValue(v);
      }
    }
    return out;
  }

  async lockApprovedWithdrawMemberInRun(
    tx: TransactionToken,
    userId: unknown,
  ): Promise<'locked' | 'frozen' | 'not_found'> {
    const exec = resolvePgExecutor(this.connection, tx);
    const idHex = requireObjectIdHex(userId, '_id');
    const updated = await exec.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.usersTable}
      SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1,
          stored_null_keys = NULLIF(
            array_remove(COALESCE(stored_null_keys, '{}'::text[]), 'withdraw_lock_seq'),
            '{}'::text[]
          )
      WHERE id = ${idHex}
        AND (
          COALESCE(wallet_frozen, false) IS NOT TRUE
          OR 'wallet_frozen' = ANY(COALESCE(stored_null_keys, '{}'::text[]))
        )
        AND (
          (merged_into_user_id IS NULL AND merged_into_user_id_raw IS NULL)
          OR 'merged_into_user_id' = ANY(COALESCE(stored_null_keys, '{}'::text[]))
        )
      RETURNING id
    `);
    if (updated) return 'locked';

    const current = await exec.queryOne<{
      wallet_frozen: boolean | null;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT wallet_frozen, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    const nulls = new Set(current?.stored_null_keys ?? []);
    const hasMergePointer =
      current !== null &&
      !nulls.has('merged_into_user_id') &&
      (current.merged_into_user_id !== null ||
        (current.merged_into_user_id_raw !== null &&
          current.merged_into_user_id_raw !== undefined));
    if (hasMergePointer) {
      throw mergedAccountRefusal();
    }
    return current?.wallet_frozen && !nulls.has('wallet_frozen')
      ? 'frozen'
      : 'not_found';
  }

  async lockReturnedWithdrawMemberInRun(
    tx: TransactionToken,
    userId: unknown,
  ): Promise<void> {
    const exec = resolvePgExecutor(this.connection, tx);
    const idHex = requireObjectIdHex(userId, '_id');
    try {
      await exec.execute(pgSql`
        UPDATE ${this.usersTable}
        SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1,
            stored_null_keys = NULLIF(
              array_remove(COALESCE(stored_null_keys, '{}'::text[]), 'withdraw_lock_seq'),
              '{}'::text[]
            )
        WHERE id = ${idHex}
      `);
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async flagReturnedPayoutMethodsInRun(
    tx: TransactionToken,
    userId: unknown,
    accounts: readonly PayoutAccountRef[],
    now: Date,
  ): Promise<number> {
    const exec = resolvePgExecutor(this.connection, tx);
    const userHex = requireObjectIdHex(userId, 'user_id');
    const saved = await exec.query<{
      id: string;
      account_no: string | null;
      bank_name: string | null;
      stored_null_keys: string[] | null;
      stored_absent_keys: string[] | null;
    }>(pgSql`
      SELECT id, account_no, bank_name, stored_null_keys, stored_absent_keys
      FROM ${this.withdrawMethodsTable}
      WHERE user_id = ${userHex}
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
    `);
    const methodIds = payoutMethodIdsForAccounts(
      saved.map((row) => {
        const nulls = new Set(row.stored_null_keys ?? []);
        const absent = new Set(row.stored_absent_keys ?? []);
        return {
          _id: new Types.ObjectId(row.id),
          account_no:
            !absent.has('account_no') && !nulls.has('account_no')
              ? (row.account_no ?? undefined)
              : undefined,
          bank_name:
            !absent.has('bank_name') && !nulls.has('bank_name')
              ? (row.bank_name ?? undefined)
              : undefined,
        };
      }),
      accounts,
    ).map((id) => id.toHexString().toLowerCase());
    if (methodIds.length === 0) return 0;
    try {
      return await exec.execute(pgSql`
        UPDATE ${this.withdrawMethodsTable}
        SET needs_update_at = ${now.toISOString()}::timestamptz,
            needs_update_reason = 'transfer_returned',
            updated_at = ${this.clock().toISOString()}::timestamptz,
            stored_null_keys = NULLIF(
              array_remove(
                array_remove(
                  array_remove(
                    array_remove(COALESCE(stored_null_keys, '{}'::text[]), 'needs_update_at'),
                    'needs_update_reason'
                  ),
                  'updatedAt'
                ),
                'updated_at'
              ),
              '{}'::text[]
            ),
            stored_absent_keys = NULLIF(
              array_remove(
                array_remove(
                  array_remove(
                    array_remove(COALESCE(stored_absent_keys, '{}'::text[]), 'needs_update_at'),
                    'needs_update_reason'
                  ),
                  'updatedAt'
                ),
                'updated_at'
              ),
              '{}'::text[]
            )
        WHERE id = ANY(${methodIds}::text[])
          AND user_id = ${userHex}
          AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
      `);
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async findAuthoritativeWithdraw(
    withdrawId: unknown,
    includeReturnEvidence: boolean,
  ): Promise<AdminWithdrawRow | null> {
    const idHex = requireObjectIdHex(withdrawId, '_id');
    const row = await toPgExecutor(this.connection).queryOne<PgWithdrawSqlRow>(
      pgSql`
        SELECT ${WITHDRAW_SELECT_ALIASED}
        FROM ${this.withdrawsTable} w
        WHERE w.id = ${idHex}
        LIMIT 1
      `,
    );
    return row
      ? (decodeWithdrawRow(row, {
          hydrated: true,
          includeReturnReason: false,
          includeReturnEvidence,
        }) as AdminWithdrawRow)
      : null;
  }

  async releaseReservationInRun(
    tx: TransactionToken,
    input: ReleaseWithdrawReservationInRunInput,
  ): Promise<void> {
    const exec: PgQueryExecutor = resolvePgExecutor(this.connection, tx);
    const clockNow = this.clock();
    const store: WithdrawReservationReleaseStore = {
      deleteGoGoPassRedemption: async (withdrawId) => {
        const wHex = requireObjectIdHex(withdrawId, 'withdraw_id');
        const deleted = await exec.queryOne<{
          id: string;
          membership_id: string;
          benefit_key: string;
          period_start: string;
          period_end: string;
          slot: number;
          discount_amount: string;
        }>(pgSql`
          DELETE FROM ${this.goGoPassRedemptionsTable}
          WHERE withdraw_id = ${wHex}
          RETURNING id, membership_id, benefit_key,
            ${utcCol('period_start', 'period_start')},
            ${utcCol('period_end', 'period_end')},
            slot, discount_amount::text AS discount_amount
        `);
        if (!deleted) return null;
        return {
          _id: new Types.ObjectId(deleted.id),
          membership_id: new Types.ObjectId(deleted.membership_id),
          benefit_key: deleted.benefit_key,
          period_start: fromUtcIso(deleted.period_start),
          period_end: fromUtcIso(deleted.period_end),
          slot: deleted.slot,
          discount_amount: Number(deleted.discount_amount),
        };
      },
      deleteWithdrawFeeCouponRedemption: async (withdrawId) => {
        const wHex = requireObjectIdHex(withdrawId, 'withdraw_id');
        const deleted = await exec.queryOne<{
          coupon_id: string;
          code_snapshot: string;
          stored_absent_keys: string[] | null;
          stored_null_keys: string[] | null;
        }>(pgSql`
          DELETE FROM ${this.couponRedemptionsTable}
          WHERE withdraw_id = ${wHex}
          RETURNING coupon_id, code_snapshot, stored_absent_keys, stored_null_keys
        `);
        if (!deleted) return null;
        const absent = new Set(deleted.stored_absent_keys ?? []);
        const nulls = new Set(deleted.stored_null_keys ?? []);
        return {
          coupon_id: new Types.ObjectId(deleted.coupon_id),
          ...(absent.has('code_snapshot')
            ? {}
            : {
                code_snapshot: nulls.has('code_snapshot')
                  ? null
                  : deleted.code_snapshot,
              }),
        };
      },
      decrementCouponQuantityUsed: async (couponId) => {
        const cHex = requireObjectIdHex(couponId, 'coupon_id');
        try {
          return await exec.execute(pgSql`
            UPDATE ${this.couponsTable}
            SET quantity_used = quantity_used - 1,
                updated_at = ${clockNow.toISOString()}::timestamptz
            WHERE id = ${cHex}
              AND quantity_used > 0
          `);
        } catch (error) {
          rethrowPgDuplicate(tx, error);
        }
      },
    };

    await releaseWithdrawReservation(
      {
        store,
        adminActivity: {
          appendRequired: (entry: unknown) =>
            input.appendActivity(entry as ReservationReleaseAuditEntry),
        } as never,
      },
      {
        withdrawId: input.withdrawId,
        couponId: input.couponId,
        previousStatus: input.previousStatus,
        nextStatus: input.nextStatus,
        releaseLabel: input.releaseLabel,
        actor: input.actor,
        session: undefined,
      },
    );
  }
}
