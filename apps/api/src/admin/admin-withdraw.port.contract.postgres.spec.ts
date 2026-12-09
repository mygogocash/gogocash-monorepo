import { randomBytes } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  decodeDateColumn,
  decodeJsonExtraValue,
  decodeNumericValue,
  decodeObjectIdValue,
  encodeJsonExtraValue,
  isPlainObject,
} from './admin-3e3-pg.helpers';
import { fromUtcIso, utcCol } from './admin-b2-pg.helpers';
import {
  describeAdminWithdrawPortContract,
  type AdminWithdrawContractHarness,
} from './admin-withdraw.port.contract';
import { PostgresAdminWithdrawAdapter } from './admin-withdraw.postgres.adapter';
import { withdrawAsRead } from './testing/fake-admin-withdraw-models';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-withdraw postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function oidHex(value: unknown): string | undefined {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return undefined;
}

function defaultHex(): string {
  return randomBytes(12).toString('hex');
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."withdraws" AS
    SELECT
      NULL::text AS id,
      NULL::text AS id_kind,
      NULL::jsonb AS id_raw,
      NULL::text AS address,
      NULL::text AS account_number,
      NULL::text AS account_name,
      NULL::text AS bank_name,
      NULL::numeric AS amount_total,
      NULL::jsonb AS amount_total_raw,
      NULL::numeric AS amount_net,
      NULL::text AS amount_net_kind,
      NULL::jsonb AS amount_net_raw,
      NULL::numeric AS percent_fee,
      NULL::jsonb AS percent_fee_raw,
      NULL::text AS status,
      NULL::text AS status_kind,
      NULL::jsonb AS status_raw,
      NULL::text AS method,
      NULL::text AS tx_hash,
      NULL::text AS tx_hash_record,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::bigint[] AS conversion_id,
      NULL::text AS currency,
      NULL::text AS currency_kind,
      NULL::jsonb AS currency_raw,
      NULL::text AS slip_file,
      NULL::text AS market,
      NULL::boolean AS market_is_null,
      NULL::text[] AS mycashback_id,
      NULL::timestamptz AS mycashback_voided_at,
      NULL::text AS mycashback_void_reason,
      NULL::text AS parent_withdraw_id,
      NULL::text AS parent_withdraw_id_kind,
      NULL::jsonb AS parent_withdraw_id_raw,
      NULL::numeric AS mycashback_companion_amount,
      NULL::numeric AS rate,
      NULL::text AS idempotency_key,
      NULL::text AS idempotency_effect_hash,
      NULL::text AS chain_record_state,
      NULL::bigint AS chain_record_chain_id,
      NULL::timestamptz AS chain_record_lease_until,
      NULL::text AS chain_record_lease_owner,
      NULL::timestamptz AS chain_record_confirmed_at,
      NULL::text AS chain_record_broadcast_hash,
      NULL::timestamptz AS chain_record_broadcast_at,
      NULL::integer AS chain_record_attempts,
      NULL::boolean AS flagged,
      NULL::text AS flagged_kind,
      NULL::jsonb AS flagged_raw,
      NULL::text AS flag_reason,
      NULL::text AS flag_reason_kind,
      NULL::jsonb AS flag_reason_raw,
      NULL::text AS admin_flag_reason,
      NULL::text AS flag_source,
      NULL::text AS flag_source_kind,
      NULL::jsonb AS flag_source_raw,
      NULL::boolean AS admin_flag_reason_flagged,
      NULL::text AS rejection_reason,
      NULL::text[] AS payout_correction_fields,
      NULL::text AS payout_correction_note,
      NULL::timestamptz AS payout_correction_requested_at,
      NULL::text AS payout_correction_requested_by,
      NULL::timestamptz AS payout_correction_expires_at,
      NULL::timestamptz AS payout_correction_noticed_at,
      NULL::timestamptz AS payout_correction_reminded_at,
      NULL::text AS rejection_code,
      NULL::timestamptz AS payout_correction_corrected_at,
      NULL::text AS payout_correction_previous_account_number,
      NULL::text AS payout_correction_previous_account_name,
      NULL::text AS payout_correction_previous_bank_name,
      NULL::text AS withdraw_mode,
      NULL::text AS chain,
      NULL::timestamptz AS authorization_expires_at,
      NULL::text AS authorization_state,
      NULL::text AS authorization_request_hash,
      NULL::text AS authorization_signature,
      NULL::text AS authorization_amount_atomic,
      NULL::text AS authorization_conversion_hash,
      NULL::bigint AS authorization_chain_id,
      NULL::text AS authorization_contract,
      NULL::boolean AS authorization_slot_active,
      NULL::text AS paid_by,
      NULL::timestamptz AS paid_at,
      NULL::text AS approved_by,
      NULL::timestamptz AS approved_at,
      NULL::numeric AS withdraw_fee_base,
      NULL::numeric AS withdraw_fee_discount,
      NULL::numeric AS withdraw_fee_final,
      NULL::numeric AS gogopass_fee_waiver,
      NULL::timestamptz AS gogopass_benefit_period_start,
      NULL::timestamptz AS gogopass_benefit_period_end,
      NULL::integer AS gogopass_benefit_slot,
      NULL::text AS coupon_id,
      NULL::text AS coupon_code,
      NULL::boolean AS account_closure_payout,
      NULL::timestamptz AS returned_at,
      NULL::text AS returned_by,
      NULL::text AS return_reason,
      NULL::text AS return_evidence_file,
      NULL::timestamptz AS return_fixed_at,
      NULL::timestamptz AS sla_paused_at,
      NULL::integer AS sla_paused_bank_days,
      NULL::boolean AS payout_address_differs_from_signin_wallet,
      NULL::text AS payout_wallet_step_up_method,
      NULL::timestamptz AS payout_wallet_cooldown_ends_at,
      NULL::timestamptz AS created_at,
      NULL::text AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      NULL::timestamptz AS updated_at,
      NULL::text AS updated_at_kind,
      NULL::jsonb AS updated_at_raw,
      NULL::bigint AS seq,
      NULL::integer AS version,
      NULL::text[] AS stored_null_keys,
      NULL::text[] AS stored_absent_keys,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."users" AS
    SELECT
      NULL::text AS id,
      NULL::text AS id_firebase,
      NULL::text AS email,
      NULL::text AS username,
      NULL::text AS username_kind,
      NULL::jsonb AS username_raw,
      NULL::text AS address,
      NULL::text AS country,
      NULL::text AS market,
      NULL::text AS locale,
      NULL::boolean AS disabled,
      NULL::text AS disabled_text,
      NULL::boolean AS wallet_frozen,
      NULL::text AS merged_into_user_id,
      NULL::jsonb AS merged_into_user_id_raw,
      NULL::bigint AS withdraw_lock_seq,
      NULL::timestamptz AS created_at,
      NULL::text AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      NULL::timestamptz AS updated_at,
      NULL::text[] AS stored_null_keys,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

const KNOWN_WITHDRAW_KEYS = new Set([
  '_id',
  'address',
  'account_number',
  'account_name',
  'bank_name',
  'amount_total',
  'amount_net',
  'percent_fee',
  'status',
  'method',
  'tx_hash',
  'tx_hash_record',
  'user_id',
  'conversion_id',
  'currency',
  'slip_file',
  'market',
  'mycashback_id',
  'mycashback_voided_at',
  'mycashback_void_reason',
  'parent_withdraw_id',
  'mycashback_companion_amount',
  'rate',
  'idempotency_key',
  'idempotency_effect_hash',
  'chain_record_state',
  'chain_record_chain_id',
  'chain_record_lease_until',
  'chain_record_lease_owner',
  'chain_record_confirmed_at',
  'chain_record_broadcast_hash',
  'chain_record_broadcast_at',
  'chain_record_attempts',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'rejection_reason',
  'payout_correction_fields',
  'payout_correction_note',
  'payout_correction_requested_at',
  'payout_correction_requested_by',
  'payout_correction_expires_at',
  'payout_correction_noticed_at',
  'payout_correction_reminded_at',
  'rejection_code',
  'payout_correction_corrected_at',
  'payout_correction_previous_account_number',
  'payout_correction_previous_account_name',
  'payout_correction_previous_bank_name',
  'withdraw_mode',
  'chain',
  'authorization_expires_at',
  'authorization_state',
  'authorization_request_hash',
  'authorization_signature',
  'authorization_amount_atomic',
  'authorization_conversion_hash',
  'authorization_chain_id',
  'authorization_contract',
  'authorization_slot_active',
  'paid_by',
  'paid_at',
  'approved_by',
  'approved_at',
  'withdraw_fee_base',
  'withdraw_fee_discount',
  'withdraw_fee_final',
  'gogopass_fee_waiver',
  'gogopass_benefit_period_start',
  'gogopass_benefit_period_end',
  'gogopass_benefit_slot',
  'coupon_id',
  'coupon_code',
  'account_closure_payout',
  'returned_at',
  'returned_by',
  'return_reason',
  'return_evidence_file',
  'return_fixed_at',
  'sla_paused_at',
  'sla_paused_bank_days',
  'payout_address_differs_from_signin_wallet',
  'payout_wallet_step_up_method',
  'payout_wallet_cooldown_ends_at',
  'createdAt',
  'updatedAt',
  '__v',
]);

async function insertWithdrawRow(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = oidHex(row._id) ?? defaultHex();
  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  for (const k of [
    'amount_total',
    'amount_net',
    'percent_fee',
    'status',
    'method',
    'user_id',
    'conversion_id',
    'currency',
  ]) {
    if (!(k in row) || row[k] === undefined) absentKeys.push(k);
  }
  for (const [k, v] of Object.entries(row)) {
    if (v === null) nullKeys.push(k);
  }

  const userHex = oidHex(row.user_id) ?? defaultHex();
  const userKind = oidHex(row.user_id)
    ? 'objectid'
    : row.user_id === null
      ? 'null'
      : typeof row.user_id === 'string'
        ? 'string'
        : null;
  const userRaw = userKind === 'string' ? JSON.stringify(row.user_id) : null;

  const parentHex = oidHex(row.parent_withdraw_id);
  const parentKind = parentHex
    ? 'objectid'
    : row.parent_withdraw_id === null
      ? 'null'
      : typeof row.parent_withdraw_id === 'string'
        ? 'string'
        : null;
  const parentRaw =
    parentKind === 'string' ? JSON.stringify(row.parent_withdraw_id) : null;

  let amountTotalNum = '0';
  let amountTotalRaw: string | null = null;
  if (typeof row.amount_total === 'number') {
    amountTotalNum = String(row.amount_total);
  } else if (row.amount_total !== undefined) {
    amountTotalRaw = JSON.stringify(row.amount_total);
    const parsed = Number(row.amount_total);
    if (Number.isFinite(parsed)) amountTotalNum = String(parsed);
  }

  let amountNetNum = '0';
  let amountNetKind: string | null = null;
  let amountNetRaw: string | null = null;
  if (typeof row.amount_net === 'number') {
    amountNetNum = String(row.amount_net);
  } else if (row.amount_net === null) {
    amountNetKind = 'null';
  } else if (row.amount_net !== undefined) {
    amountNetKind = typeof row.amount_net;
    amountNetRaw = JSON.stringify(row.amount_net);
    const parsed = Number(row.amount_net);
    if (Number.isFinite(parsed)) amountNetNum = String(parsed);
  }

  let percentFeeNum = '0';
  let percentFeeRaw: string | null = null;
  if (typeof row.percent_fee === 'number') {
    percentFeeNum = String(row.percent_fee);
  } else if (row.percent_fee !== undefined) {
    percentFeeRaw = JSON.stringify(row.percent_fee);
    const parsed = Number(row.percent_fee);
    if (Number.isFinite(parsed)) percentFeeNum = String(parsed);
  }

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!KNOWN_WITHDRAW_KEYS.has(k) && v !== undefined) {
      extra[k] = encodeJsonExtraValue(v);
    }
  }

  await pool.query(
    `INSERT INTO "${schema}".withdraws (
      id, address, account_number, account_name, bank_name,
      amount_total, amount_total_raw,
      amount_net, amount_net_kind, amount_net_raw,
      percent_fee, percent_fee_raw,
      status, status_kind, status_raw,
      method, tx_hash,
      user_id, user_id_kind, user_id_raw,
      conversion_id, currency, slip_file, market, market_is_null,
      mycashback_id, mycashback_voided_at, mycashback_void_reason,
      parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
      mycashback_companion_amount, rate,
      chain_record_attempts, flagged,
      rejection_reason, payout_correction_fields, payout_correction_note,
      payout_correction_requested_at, payout_correction_requested_by,
      payout_correction_expires_at, payout_correction_noticed_at,
      payout_correction_reminded_at, rejection_code,
      withdraw_mode, approved_by, approved_at,
      withdraw_fee_final, coupon_id, coupon_code,
      returned_at, returned_by, return_reason, return_evidence_file,
      created_at, created_at_kind, updated_at,
      version, stored_null_keys, stored_absent_keys, extra
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7::jsonb,
      $8, $9, $10::jsonb,
      $11, $12::jsonb,
      $13, $14, $15::jsonb,
      $16, $17,
      $18, $19, $20::jsonb,
      $21, $22, $23, $24, $25,
      $26, $27, $28,
      $29, $30, $31::jsonb,
      $32, $33,
      $34, $35,
      $36, $37, $38,
      $39, $40,
      $41, $42,
      $43, $44,
      $45, $46, $47,
      $48, $49, $50,
      $51, $52, $53, $54,
      $55, $56, $57,
      $58, $59, $60, $61::jsonb
    )`,
    [
      id,
      typeof row.address === 'string' ? row.address : null,
      typeof row.account_number === 'string' ? row.account_number : null,
      typeof row.account_name === 'string' ? row.account_name : null,
      typeof row.bank_name === 'string' ? row.bank_name : null,
      amountTotalNum,
      amountTotalRaw,
      amountNetNum,
      amountNetKind,
      amountNetRaw,
      percentFeeNum,
      percentFeeRaw,
      typeof row.status === 'string' ? row.status : '',
      row.status === null ? 'null' : null,
      row.status !== undefined && typeof row.status !== 'string'
        ? JSON.stringify(row.status)
        : null,
      typeof row.method === 'string' ? row.method : '',
      typeof row.tx_hash === 'string' ? row.tx_hash : null,
      userHex,
      userKind,
      userRaw,
      Array.isArray(row.conversion_id) ? row.conversion_id.map(Number) : [],
      typeof row.currency === 'string' ? row.currency : 'THB',
      typeof row.slip_file === 'string' ? row.slip_file : null,
      typeof row.market === 'string' ? row.market : null,
      row.market === null ? true : null,
      Array.isArray(row.mycashback_id) ? row.mycashback_id : null,
      row.mycashback_voided_at instanceof Date
        ? row.mycashback_voided_at
        : null,
      typeof row.mycashback_void_reason === 'string'
        ? row.mycashback_void_reason
        : null,
      parentHex ?? null,
      parentKind,
      parentRaw,
      typeof row.mycashback_companion_amount === 'number'
        ? String(row.mycashback_companion_amount)
        : null,
      typeof row.rate === 'number' ? String(row.rate) : null,
      typeof row.chain_record_attempts === 'number'
        ? row.chain_record_attempts
        : null,
      typeof row.flagged === 'boolean' ? row.flagged : null,
      typeof row.rejection_reason === 'string' ? row.rejection_reason : null,
      Array.isArray(row.payout_correction_fields)
        ? row.payout_correction_fields
        : null,
      typeof row.payout_correction_note === 'string'
        ? row.payout_correction_note
        : null,
      row.payout_correction_requested_at instanceof Date
        ? row.payout_correction_requested_at
        : null,
      typeof row.payout_correction_requested_by === 'string'
        ? row.payout_correction_requested_by
        : null,
      row.payout_correction_expires_at instanceof Date
        ? row.payout_correction_expires_at
        : null,
      row.payout_correction_noticed_at instanceof Date
        ? row.payout_correction_noticed_at
        : null,
      row.payout_correction_reminded_at instanceof Date
        ? row.payout_correction_reminded_at
        : null,
      typeof row.rejection_code === 'string' ? row.rejection_code : null,
      typeof row.withdraw_mode === 'string' ? row.withdraw_mode : null,
      typeof row.approved_by === 'string' ? row.approved_by : null,
      row.approved_at instanceof Date ? row.approved_at : null,
      typeof row.withdraw_fee_final === 'number'
        ? String(row.withdraw_fee_final)
        : null,
      oidHex(row.coupon_id) ?? null,
      typeof row.coupon_code === 'string' ? row.coupon_code : null,
      row.returned_at instanceof Date ? row.returned_at : null,
      typeof row.returned_by === 'string' ? row.returned_by : null,
      typeof row.return_reason === 'string' ? row.return_reason : null,
      typeof row.return_evidence_file === 'string'
        ? row.return_evidence_file
        : null,
      row.createdAt instanceof Date ? row.createdAt : null,
      row.createdAt instanceof Date ? 'date' : null,
      row.updatedAt instanceof Date ? row.updatedAt : null,
      typeof row.__v === 'number' ? row.__v : null,
      nullKeys.length > 0 ? nullKeys : null,
      absentKeys.length > 0 ? absentKeys : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

async function insertUserRow(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = oidHex(row._id) ?? defaultHex();
  const nullKeys: string[] = [];
  for (const [k, v] of Object.entries(row)) {
    if (v === null) nullKeys.push(k);
  }
  const extra: Record<string, unknown> = {};
  const known = new Set([
    '_id',
    'id_firebase',
    'email',
    'username',
    'address',
    'country',
    'market',
    'locale',
    'disabled',
    'wallet_frozen',
    'merged_into_user_id',
    'withdraw_lock_seq',
    'createdAt',
    'updatedAt',
  ]);
  for (const [k, v] of Object.entries(row)) {
    if (!known.has(k) && v !== undefined && v !== null) {
      extra[k] = encodeJsonExtraValue(v);
    }
  }
  if (typeof row.email === 'number') extra.email = row.email;

  await pool.query(
    `INSERT INTO "${schema}".users (
      id, id_firebase, email, username, username_kind, username_raw,
      address, country, market, locale, disabled, wallet_frozen,
      merged_into_user_id, withdraw_lock_seq,
      created_at, created_at_kind, updated_at,
      stored_null_keys, extra
    ) VALUES (
      $1, $2, $3, $4, $5, $6::jsonb,
      $7, $8, $9, $10, $11, $12,
      $13, $14,
      $15, $16, $17,
      $18, $19::jsonb
    )`,
    [
      id,
      typeof row.id_firebase === 'string'
        ? row.id_firebase
        : `synthetic-firebase-${id}`,
      typeof row.email === 'string' ? row.email : null,
      typeof row.username === 'string' ? row.username : null,
      row.username === null
        ? 'null'
        : typeof row.username === 'number'
          ? 'number'
          : null,
      typeof row.username === 'number' ? JSON.stringify(row.username) : null,
      typeof row.address === 'string' ? row.address : null,
      typeof row.country === 'string' ? row.country : null,
      typeof row.market === 'string' ? row.market : null,
      typeof row.locale === 'string' ? row.locale : null,
      typeof row.disabled === 'boolean' ? row.disabled : null,
      typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null,
      oidHex(row.merged_into_user_id) ?? null,
      typeof row.withdraw_lock_seq === 'number' ? row.withdraw_lock_seq : null,
      row.createdAt instanceof Date ? row.createdAt : null,
      row.createdAt instanceof Date ? 'date' : null,
      row.updatedAt instanceof Date ? row.updatedAt : null,
      nullKeys.length > 0 ? nullKeys : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

async function readStoredRows(
  pool: Pool,
  schema: string,
  kind: 'withdraws' | 'users',
): Promise<Record<string, unknown>[]> {
  if (kind === 'users') {
    const rows = await toPgExecutor(pool).query<Record<string, unknown>>(pgSql`
      SELECT id, id_firebase, email, username, address, extra,
        ${utcCol('created_at', 'created_at')}, created_at_kind, created_at_raw,
        ${utcCol('updated_at', 'updated_at')}, stored_null_keys
      FROM ${pgTable('users', schema)}
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((r) => ({
      _id: new Types.ObjectId(String(r.id)),
      id_firebase: r.id_firebase,
      ...(r.email !== null ? { email: r.email } : {}),
      ...(r.username !== null ? { username: r.username } : {}),
      ...(r.address !== null ? { address: r.address } : {}),
      ...(isPlainObject(r.extra)
        ? Object.fromEntries(
            Object.entries(r.extra).map(([k, v]) => [
              k,
              decodeJsonExtraValue(v),
            ]),
          )
        : {}),
    }));
  }

  const rows = await toPgExecutor(pool).query<Record<string, unknown>>(pgSql`
    SELECT id, address, account_number, account_name, bank_name,
      amount_total::text AS amount_total, amount_total_raw,
      amount_net::text AS amount_net, amount_net_kind, amount_net_raw,
      percent_fee::text AS percent_fee, percent_fee_raw,
      status, status_kind, status_raw, method, tx_hash,
      user_id, user_id_kind, user_id_raw,
      conversion_id::text[] AS conversion_id,
      currency, slip_file, market, market_is_null,
      mycashback_id, ${utcCol('mycashback_voided_at', 'mycashback_voided_at')},
      mycashback_void_reason,
      parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
      mycashback_companion_amount::text AS mycashback_companion_amount,
      rate::text AS rate,
      chain_record_attempts, flagged,
      rejection_reason, payout_correction_fields, payout_correction_note,
      ${utcCol('payout_correction_requested_at', 'payout_correction_requested_at')},
      payout_correction_requested_by,
      ${utcCol('payout_correction_expires_at', 'payout_correction_expires_at')},
      ${utcCol('payout_correction_noticed_at', 'payout_correction_noticed_at')},
      ${utcCol('payout_correction_reminded_at', 'payout_correction_reminded_at')},
      rejection_code, withdraw_mode, approved_by,
      ${utcCol('approved_at', 'approved_at')},
      withdraw_fee_final::text AS withdraw_fee_final,
      coupon_id, coupon_code,
      ${utcCol('returned_at', 'returned_at')}, returned_by,
      return_reason, return_evidence_file,
      ${utcCol('created_at', 'created_at')}, created_at_kind, created_at_raw,
      ${utcCol('updated_at', 'updated_at')}, updated_at_kind, updated_at_raw,
      version, stored_null_keys, stored_absent_keys, extra
    FROM ${pgTable('withdraws', schema)}
    ORDER BY seq ASC NULLS LAST, id ASC
  `);

  return rows.map((r) => {
    const absent = new Set((r.stored_absent_keys as string[] | null) ?? []);
    const nulls = new Set((r.stored_null_keys as string[] | null) ?? []);
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(String(r.id)),
    };
    const put = (key: string, val: unknown) => {
      if (absent.has(key)) return;
      if (nulls.has(key)) {
        out[key] = null;
        return;
      }
      if (val !== undefined && val !== null) out[key] = val;
    };
    put('address', r.address);
    put('account_number', r.account_number);
    put('account_name', r.account_name);
    put('bank_name', r.bank_name);
    put(
      'amount_total',
      r.amount_total_raw ?? decodeNumericValue(r.amount_total),
    );
    put('amount_net', r.amount_net_raw ?? decodeNumericValue(r.amount_net));
    put('percent_fee', r.percent_fee_raw ?? decodeNumericValue(r.percent_fee));
    put('status', r.status_raw ?? r.status);
    put('method', r.method);
    put('tx_hash', r.tx_hash);
    put(
      'user_id',
      r.user_id_kind === 'string'
        ? r.user_id_raw
        : decodeObjectIdValue(r.user_id),
    );
    if (!absent.has('conversion_id') && r.conversion_id != null) {
      out.conversion_id = (r.conversion_id as string[]).map(Number);
    }
    put('currency', r.currency);
    put('slip_file', r.slip_file);
    put('market', r.market_is_null ? null : r.market);
    put('mycashback_id', r.mycashback_id);
    put('mycashback_voided_at', fromUtcIso(r.mycashback_voided_at));
    put('mycashback_void_reason', r.mycashback_void_reason);
    put(
      'parent_withdraw_id',
      r.parent_withdraw_id_kind === 'string'
        ? r.parent_withdraw_id_raw
        : decodeObjectIdValue(r.parent_withdraw_id),
    );
    put(
      'mycashback_companion_amount',
      decodeNumericValue(r.mycashback_companion_amount),
    );
    put('rate', decodeNumericValue(r.rate));
    put('chain_record_attempts', r.chain_record_attempts);
    put('flagged', r.flagged);
    put('rejection_reason', r.rejection_reason);
    put('payout_correction_fields', r.payout_correction_fields);
    put('payout_correction_note', r.payout_correction_note);
    put(
      'payout_correction_requested_at',
      fromUtcIso(r.payout_correction_requested_at),
    );
    put('payout_correction_requested_by', r.payout_correction_requested_by);
    put(
      'payout_correction_expires_at',
      fromUtcIso(r.payout_correction_expires_at),
    );
    put(
      'payout_correction_noticed_at',
      fromUtcIso(r.payout_correction_noticed_at),
    );
    put(
      'payout_correction_reminded_at',
      fromUtcIso(r.payout_correction_reminded_at),
    );
    put('rejection_code', r.rejection_code);
    put('withdraw_mode', r.withdraw_mode);
    put('approved_by', r.approved_by);
    put('approved_at', fromUtcIso(r.approved_at));
    put('withdraw_fee_final', decodeNumericValue(r.withdraw_fee_final));
    put('coupon_id', decodeObjectIdValue(r.coupon_id));
    put('coupon_code', r.coupon_code);
    put('returned_at', fromUtcIso(r.returned_at));
    put('returned_by', r.returned_by);
    put('return_reason', r.return_reason);
    put('return_evidence_file', r.return_evidence_file);
    put(
      'createdAt',
      decodeDateColumn(
        r.created_at as string | null,
        r.created_at_kind as string | null,
        r.created_at_raw,
      ),
    );
    put(
      'updatedAt',
      decodeDateColumn(
        r.updated_at as string | null,
        r.updated_at_kind as string | null,
        r.updated_at_raw,
      ),
    );
    if (r.version !== null) out.__v = r.version;
    if (isPlainObject(r.extra)) {
      for (const [k, v] of Object.entries(r.extra)) {
        if (!absent.has(k) && !(k in out)) {
          out[k] = decodeJsonExtraValue(v);
        }
      }
    }
    return out;
  });
}

function buildHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  txKind: 'postgres' | 'direct',
): AdminWithdrawContractHarness {
  let frozenAt: Date | null = null;
  const clock = () => frozenAt ?? new Date();
  const txPort = () =>
    txKind === 'postgres'
      ? new PostgresTransactionAdapter(pool)
      : new DirectPgTransactionAdapter(pool);

  return {
    port: () => new PostgresAdminWithdrawAdapter(pool, schema, clock),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".gogopass_benefit_redemptions, "${schema}".withdraw_fee_coupon_redemptions, "${schema}".withdraw_fee_coupons, "${schema}".withdraw_methods, "${schema}".withdraws, "${schema}".users CASCADE`,
      );
    },
    store: async (kind, ...rows) => {
      for (const row of rows) {
        const plain = isPlainObject(row) ? row : {};
        if (kind === 'withdraws') await insertWithdrawRow(pool, schema, plain);
        else await insertUserRow(pool, schema, plain);
      }
    },
    asRead: (row) => withdrawAsRead(row),
    brokenPort: () =>
      new PostgresAdminWithdrawAdapter(pool, brokenSchema, clock),
    isStoreFailure: (error) => {
      const code = (error as { code?: string } | undefined)?.code;
      return (
        code === '22012' ||
        code === '42804' ||
        code === '42P01' ||
        code === '55000'
      );
    },
    transactions: txPort,
    stored: (kind) => readStoredRows(pool, schema, kind),
    withFrozenClock: async (at, fn) => {
      frozenAt = at;
      try {
        return await fn();
      } finally {
        frozenAt = null;
      }
    },
  };
}

describePostgres('PostgresAdminWithdrawAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('admwdr');
    brokenSchema = await server.createSchema('admwdrbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminWithdrawPortContract(
    'Postgres (PostgresTransactionAdapter)',
    () => buildHarness(pool, schema, brokenSchema, 'postgres'),
  );

  describeAdminWithdrawPortContract(
    'Postgres (DirectPgTransactionAdapter)',
    () => buildHarness(pool, schema, brokenSchema, 'direct'),
  );

  describe('Wave 3E-3 write & reservation release operations', () => {
    const userId = new Types.ObjectId('6405e3a00000000000000001');
    const mergedUserId = new Types.ObjectId('6405e3a00000000000000002');
    const frozenUserId = new Types.ObjectId('6405e3a00000000000000003');
    const withdrawId = new Types.ObjectId('6405e3b00000000000000001');
    const couponId = new Types.ObjectId('6405e3c00000000000000001');
    const membershipId = new Types.ObjectId('6405e3d00000000000000001');

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".gogopass_benefit_redemptions, "${schema}".withdraw_fee_coupon_redemptions, "${schema}".withdraw_fee_coupons, "${schema}".withdraw_methods, "${schema}".withdraws, "${schema}".users CASCADE`,
      );
    });

    it('locks open members, returns frozen/not_found, and refuses merged accounts with ConflictException', async () => {
      await insertUserRow(pool, schema, {
        _id: userId,
        id_firebase: 'fb-open',
        withdraw_lock_seq: 4,
      });
      await insertUserRow(pool, schema, {
        _id: frozenUserId,
        id_firebase: 'fb-frozen',
        wallet_frozen: true,
      });
      await insertUserRow(pool, schema, {
        _id: mergedUserId,
        id_firebase: 'fb-merged',
        merged_into_user_id: userId,
      });
      const port = new PostgresAdminWithdrawAdapter(pool, schema);
      const txAdapter = new PostgresTransactionAdapter(pool);

      const res = await txAdapter.run(async (tx) => {
        const openOutcome = await port.lockApprovedWithdrawMemberInRun(
          tx,
          userId,
        );
        const frozenOutcome = await port.lockApprovedWithdrawMemberInRun(
          tx,
          frozenUserId,
        );
        const missingOutcome = await port.lockApprovedWithdrawMemberInRun(
          tx,
          new Types.ObjectId(),
        );
        const owner = await port.findWithdrawOwnerInRun(tx, userId);
        return { openOutcome, frozenOutcome, missingOutcome, owner };
      });

      expect(res.openOutcome).toBe('locked');
      expect(res.frozenOutcome).toBe('frozen');
      expect(res.missingOutcome).toBe('not_found');
      expect(res.owner).toMatchObject({ withdraw_lock_seq: 5 });

      await expect(
        txAdapter.run((tx) =>
          port.lockApprovedWithdrawMemberInRun(tx, mergedUserId),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('flags matching returned payout methods inside the run and leaves others alone', async () => {
      await insertUserRow(pool, schema, {
        _id: userId,
        id_firebase: 'fb-method',
      });
      const m1 = new Types.ObjectId('6405e3f00000000000000001');
      const m2 = new Types.ObjectId('6405e3f00000000000000002');
      await pool.query(
        `INSERT INTO "${schema}".withdraw_methods (id, account_no, account_name, bank_name, bank_code, user_id)
           VALUES
             ($1, '123-4-56789-0', 'Owner', 'KBank', '004', $3),
             ($2, '999-9-99999-9', 'Owner', 'SCB', '014', $3)`,
        [m1.toHexString(), m2.toHexString(), userId.toHexString()],
      );
      const port = new PostgresAdminWithdrawAdapter(pool, schema);
      const now = new Date('2026-12-03T04:05:06.000Z');
      const count = await new PostgresTransactionAdapter(pool).run((tx) =>
        port.flagReturnedPayoutMethodsInRun(
          tx,
          userId,
          [{ accountNumber: '1234567890', bankName: 'KBank' }],
          now,
        ),
      );

      expect(count).toBe(1);
      const methods = await pool.query(
        `SELECT id, needs_update_reason FROM "${schema}".withdraw_methods ORDER BY id`,
      );
      expect(methods.rows).toEqual([
        { id: m1.toHexString(), needs_update_reason: 'transfer_returned' },
        { id: m2.toHexString(), needs_update_reason: null },
      ]);
    });

    it('releases GoGoPass slot and fee coupon idempotently, and aborts run on impossible inventory restore', async () => {
      await insertUserRow(pool, schema, {
        _id: userId,
        id_firebase: 'fb-res',
      });
      await insertWithdrawRow(pool, schema, {
        _id: withdrawId,
        user_id: userId,
        status: 'rejected',
        coupon_id: couponId,
        return_reason: 'hidden-reason',
        return_evidence_file: 'secret/ev.png',
      });
      await pool.query(
        `INSERT INTO "${schema}".withdraw_fee_coupons (id, code, name, discount_mode, discount_value, currency, start_at, end_at, quantity_used, usage_per_user)
           VALUES ($1, 'FEE50', 'Fee 50', 'fixed', 50, 'THB', '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 1, 1)`,
        [couponId.toHexString()],
      );
      await pool.query(
        `INSERT INTO "${schema}".withdraw_fee_coupon_redemptions (id, coupon_id, user_id, withdraw_id, code_snapshot, base_fee, discount_amount, final_fee)
           VALUES ($1, $2, $3, $4, 'FEE50', 30, 30, 0)`,
        [
          defaultHex(),
          couponId.toHexString(),
          userId.toHexString(),
          withdrawId.toHexString(),
        ],
      );
      await pool.query(
        `INSERT INTO "${schema}".gogopass_benefit_redemptions (id, user_id, membership_id, withdraw_id, benefit_key, period_start, period_end, slot, base_fee, discount_amount, final_fee, policy_version)
           VALUES ($1, $2, $3, $4, 'free_withdraw', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', 1, 30, 30, 0, 'v1')`,
        [
          defaultHex(),
          userId.toHexString(),
          membershipId.toHexString(),
          withdrawId.toHexString(),
        ],
      );

      const port = new PostgresAdminWithdrawAdapter(pool, schema);
      const audits: string[] = [];
      await new DirectPgTransactionAdapter(pool).run((tx) =>
        port.releaseReservationInRun(tx, {
          withdrawId,
          couponId,
          previousStatus: 'pending',
          nextStatus: 'rejected',
          releaseLabel: 'withdraw reject',
          actor: { actor_type: 'admin', actor_id: 'a1', actor_label: 'Admin' },
          appendActivity: async (entry) => {
            audits.push(entry.action);
          },
        }),
      );

      expect(audits).toEqual([
        'withdraw.gogopass_benefit.released',
        'withdraw.fee_coupon.restored',
      ]);
      const couponRow = await pool.query(
        `SELECT quantity_used FROM "${schema}".withdraw_fee_coupons WHERE id = $1`,
        [couponId.toHexString()],
      );
      expect(couponRow.rows[0].quantity_used).toBe(0);

      const withoutEv = await port.findAuthoritativeWithdraw(withdrawId, false);
      expect(withoutEv).not.toHaveProperty('return_evidence_file');
      const withEv = await port.findAuthoritativeWithdraw(withdrawId, true);
      expect(withEv).toMatchObject({ return_evidence_file: 'secret/ev.png' });

      // Second redemption whose coupon inventory is already 0 must throw ConflictException and rollback redemption deletion.
      await pool.query(
        `INSERT INTO "${schema}".withdraw_fee_coupon_redemptions (id, coupon_id, user_id, withdraw_id, code_snapshot, base_fee, discount_amount, final_fee)
           VALUES ($1, $2, $3, $4, 'FEE50', 30, 30, 0)`,
        [
          defaultHex(),
          couponId.toHexString(),
          userId.toHexString(),
          withdrawId.toHexString(),
        ],
      );
      await expect(
        new PostgresTransactionAdapter(pool).run((tx) =>
          port.releaseReservationInRun(tx, {
            withdrawId,
            couponId,
            previousStatus: 'pending',
            nextStatus: 'rejected',
            releaseLabel: 'withdraw reject',
            actor: {
              actor_type: 'admin',
              actor_id: 'a1',
              actor_label: 'Admin',
            },
            appendActivity: async () => undefined,
          }),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      const remainingRedemptions = await pool.query(
        `SELECT withdraw_id FROM "${schema}".withdraw_fee_coupon_redemptions WHERE withdraw_id = $1`,
        [withdrawId.toHexString()],
      );
      expect(remainingRedemptions.rows).toHaveLength(1);
    });

    it('clears stale compat markers on withdraw_methods and users.stored_null_keys when flagging/locking', async () => {
      const port = new PostgresAdminWithdrawAdapter(pool, schema);
      const userId = new Types.ObjectId(defaultHex());
      const methodId = new Types.ObjectId(defaultHex());

      await insertUserRow(pool, schema, {
        _id: userId,
        email: 'compat@test.local',
        withdraw_lock_seq: null,
      });
      await pool.query(
        `UPDATE "${schema}".users
           SET stored_null_keys = ARRAY['withdraw_lock_seq', 'email']::text[]
         WHERE id = $1`,
        [userId.toHexString()],
      );
      await pool.query(
        `INSERT INTO "${schema}".withdraw_methods (
           id, user_id, account_no, account_name, bank_name, bank_code,
           stored_null_keys, stored_absent_keys
         ) VALUES ($1, $2, '0811112222', 'Compat User', 'KBank', '004',
           ARRAY['needs_update_at', 'updatedAt', 'extra_null']::text[],
           ARRAY['needs_update_reason', 'updated_at', 'extra_absent']::text[]
         )`,
        [methodId.toHexString(), userId.toHexString()],
      );

      await new PostgresTransactionAdapter(pool).run(async (tx) => {
        const lockState = await port.lockApprovedWithdrawMemberInRun(
          tx,
          userId,
        );
        expect(lockState).toBe('locked');
        const flagged = await port.flagReturnedPayoutMethodsInRun(
          tx,
          userId,
          [{ accountNumber: '0811112222', bankName: 'KBank' }],
          new Date('2026-08-01T10:00:00.000Z'),
        );
        expect(flagged).toBe(1);
      });

      const userAfter = await pool.query(
        `SELECT withdraw_lock_seq, stored_null_keys FROM "${schema}".users WHERE id = $1`,
        [userId.toHexString()],
      );
      expect(Number(userAfter.rows[0].withdraw_lock_seq)).toBe(1);
      expect(userAfter.rows[0].stored_null_keys).toEqual(['email']);

      const methodAfter = await pool.query(
        `SELECT needs_update_reason, stored_null_keys, stored_absent_keys
           FROM "${schema}".withdraw_methods WHERE id = $1`,
        [methodId.toHexString()],
      );
      expect(methodAfter.rows[0].needs_update_reason).toBe('transfer_returned');
      expect(methodAfter.rows[0].stored_null_keys).toEqual(['extra_null']);
      expect(methodAfter.rows[0].stored_absent_keys).toEqual(['extra_absent']);
    });

    it('guards merged_into_user_id_raw, disabled_text, explicit null markers, and withdrawPage sentinel user_id join', async () => {
      const port = new PostgresAdminWithdrawAdapter(pool, schema);
      const userId = new Types.ObjectId(defaultHex());
      const withdrawId = new Types.ObjectId(defaultHex());

      await insertUserRow(pool, schema, {
        _id: userId,
        email: 'rawmerge@test.local',
        username: 'rawmerge',
      });
      await pool.query(
        `UPDATE "${schema}".users
            SET disabled = NULL,
                disabled_text = 'manual-disable',
                merged_into_user_id = NULL,
                merged_into_user_id_raw = $2::jsonb
          WHERE id = $1`,
        [userId.toHexString(), JSON.stringify('legacy-target-string')],
      );

      await new PostgresTransactionAdapter(pool).run(async (tx) => {
        const owner = await port.findWithdrawOwnerInRun(tx, userId);
        expect(owner).toMatchObject({
          disabled: 'manual-disable',
          merged_into_user_id: 'legacy-target-string',
        });
        await expect(
          port.lockApprovedWithdrawMemberInRun(tx, userId),
        ).rejects.toBeInstanceOf(ConflictException);
      });

      await pool.query(
        `INSERT INTO "${schema}".withdraws (
           id, address, account_number, account_name, bank_name,
           amount_total, amount_net, amount_net_kind, percent_fee,
           status, method,
           user_id, user_id_kind, user_id_raw, conversion_id,
           currency, currency_kind,
           market, market_is_null,
           parent_withdraw_id, parent_withdraw_id_kind,
           flagged, flagged_kind,
           flag_reason, flag_reason_kind,
           flag_source, flag_source_kind
         ) VALUES (
           $1, 'addr-sentinel', '999', 'Sentinel', 'SCB',
           100, 0, 'null', 10,
           'pending', 'bank',
           $2, 'string', $3::jsonb, '{}'::bigint[],
           '', 'null',
           NULL, true,
           NULL, 'null',
           NULL, 'null',
           NULL, 'null',
           NULL, 'null'
         )`,
        [
          withdrawId.toHexString(),
          userId.toHexString(),
          JSON.stringify(userId.toHexString()),
        ],
      );

      const rows = await port.withdrawPage(
        { _id: withdrawId },
        { limit: 10, skip: 0, sortDirection: -1 },
      );
      expect(rows).toHaveLength(1);
      // Sentinel user_id_kind='string' matching users.id must NOT populate user object via LEFT JOIN
      expect(rows[0]).toMatchObject({
        _id: withdrawId,
        user_id: null,
        amount_net: null,
        currency: null,
        market: null,
        parent_withdraw_id: null,
        flagged: null,
        flag_reason: null,
        flag_source: null,
      });
    });
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(6);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        ?.newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`)
        .catch(() => undefined);
    });

    describeAdminWithdrawPortContract(`Postgres (${ZONE})`, () =>
      buildHarness(zonedPool, schema, brokenSchema, 'postgres'),
    );
  });
});
