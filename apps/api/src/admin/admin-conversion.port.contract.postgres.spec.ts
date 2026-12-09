import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { encodeJsonExtraValue, isPlainObject } from './admin-3e3-pg.helpers';
import {
  describeAdminConversionPortContract,
  type AdminConversionContractHarness,
} from './admin-conversion.port.contract';
import { PostgresAdminConversionAdapter } from './admin-conversion.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-conversion postgres spec] skipped: ${skipReason}`);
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
    CREATE VIEW "${brokenSchema}"."conversions" AS
    SELECT
      NULL::text AS id,
      NULL::text AS id_kind,
      NULL::bigint AS conversion_id,
      NULL::text AS conversion_id_kind,
      NULL::jsonb AS conversion_id_raw,
      NULL::text AS provider_conversion_id,
      NULL::text AS provider_account,
      NULL::bigint AS offer_id,
      NULL::jsonb AS offer_id_raw,
      NULL::bigint AS catalog_offer_id,
      NULL::text AS catalog_offer_source,
      NULL::numeric AS catalog_max_cap,
      NULL::text AS catalog_currency,
      NULL::integer AS catalog_policy_version,
      NULL::text AS offer_name,
      NULL::text AS market,
      NULL::bigint AS merchant_id,
      NULL::jsonb AS merchant_id_raw,
      NULL::text AS source,
      NULL::text AS source_kind,
      NULL::text AS network_account,
      NULL::text AS aff_sub1,
      NULL::text AS aff_sub2,
      NULL::text AS aff_sub3,
      NULL::text AS aff_sub4,
      NULL::text AS aff_sub5,
      NULL::text AS tap_id,
      NULL::jsonb AS tap_id_raw,
      NULL::timestamptz AS tap_occurred_at,
      NULL::text AS tap_partner,
      NULL::text AS tap_flow,
      NULL::text AS tap_client_platform,
      NULL::text AS tap_client_version,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::text AS merged_from_user_id,
      NULL::text AS attribution_source,
      NULL::text AS activation_event_id,
      NULL::text AS activation_event_id_kind,
      NULL::jsonb AS activation_event_id_raw,
      NULL::text AS adv_sub1,
      NULL::text AS adv_sub2,
      NULL::text AS adv_sub3,
      NULL::text AS adv_sub4,
      NULL::text AS adv_sub5,
      NULL::text[] AS order_number_keys,
      NULL::text AS conversion_status,
      NULL::jsonb AS conversion_status_raw,
      NULL::text AS partner_status,
      NULL::timestamptz AS partner_paid_at,
      NULL::timestamptz AS partner_approved_at,
      NULL::timestamptz AS partner_reversal_open_at,
      NULL::integer AS partner_reversal_count,
      NULL::timestamptz AS datetime_conversion,
      NULL::text AS datetime_conversion_kind,
      NULL::jsonb AS datetime_conversion_raw,
      NULL::boolean AS upsize_window_matched,
      NULL::boolean AS upsize_window_matched_is_null,
      NULL::numeric AS upsize_max_cap_snapshot,
      NULL::timestamptz AS upsize_snapshot_at,
      NULL::numeric AS terms_fee_percent,
      NULL::boolean AS terms_fee_percent_is_null,
      NULL::numeric AS terms_max_cap,
      NULL::numeric AS terms_member_rate,
      NULL::timestamptz AS terms_snapshot_at,
      NULL::numeric AS locked_cashback,
      NULL::text AS locked_cashback_kind,
      NULL::jsonb AS locked_cashback_raw,
      NULL::numeric AS locked_payout,
      NULL::timestamptz AS locked_at,
      NULL::text AS affiliate_remarks,
      NULL::text AS rejection_reason_type,
      NULL::text AS currency,
      NULL::numeric AS sale_amount,
      NULL::text AS sale_amount_kind,
      NULL::jsonb AS sale_amount_raw,
      NULL::numeric AS payout,
      NULL::text AS payout_kind,
      NULL::jsonb AS payout_raw,
      NULL::numeric AS base_payout,
      NULL::numeric AS bonus_payout,
      NULL::text AS original_currency,
      NULL::numeric AS original_sale_amount,
      NULL::numeric AS original_payout,
      NULL::numeric AS original_base_payout,
      NULL::numeric AS original_bonus_payout,
      NULL::numeric AS ingest_fx_rate,
      NULL::timestamptz AS ingest_fx_at,
      NULL::boolean AS ingest_fx_pending,
      NULL::text AS ingest_fx_source,
      NULL::text AS ingest_fx_bot_day,
      NULL::boolean AS ingest_fx_last_good,
      NULL::jsonb AS raw,
      NULL::boolean AS add_point,
      NULL::jsonb AS add_point_raw,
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
      NULL::jsonb AS hold_release,
      NULL::jsonb AS hold_keep,
      NULL::timestamptz AS programme_cashback_held_at,
      NULL::timestamptz AS cap_currency_held_at,
      NULL::bigint AS lifecycle_transition_version,
      NULL::text AS lifecycle_transition_id,
      NULL::timestamptz AS lifecycle_occurred_at,
      NULL::text AS lifecycle_ordering_key,
      NULL::text AS lifecycle_payload_hash,
      NULL::boolean AS quest_synthetic_reward,
      NULL::text AS reward_idempotency_key,
      NULL::text AS reward_idempotency_effect_hash,
      NULL::text AS reward_idempotency_actor_id,
      NULL::text AS admin_manual_effect_hash,
      NULL::text AS quest_payout_key,
      NULL::text AS referral_bonus_payout_key,
      NULL::text AS referral_bonus_payout_key_kind,
      NULL::jsonb AS referral_bonus_payout_key_raw,
      NULL::bigint AS referral_bonus_source_conversion_id,
      NULL::text AS referral_bonus_source_conversion_id_kind,
      NULL::jsonb AS referral_bonus_source_conversion_id_raw,
      NULL::timestamptz AS referral_bonus_settled_at,
      NULL::text AS referral_bonus_void_reason,
      NULL::timestamptz AS referral_bonus_slot_freed_at,
      NULL::timestamptz AS referral_bonus_reversal_open_at,
      NULL::integer AS referral_bonus_reversal_count,
      NULL::timestamptz AS referral_bonus_reversal_final_at,
      NULL::text AS referral_bonus_dispatch_status,
      NULL::text AS referral_bonus_dispatch_status_kind,
      NULL::jsonb AS referral_bonus_dispatch_status_raw,
      NULL::text AS referral_bonus_dispatch_outcome,
      NULL::timestamptz AS referral_bonus_dispatch_settled_at,
      NULL::integer AS referral_bonus_dispatch_attempts,
      NULL::text AS referral_bonus_dispatch_last_error,
      NULL::timestamptz AS referral_bonus_dispatch_next_attempt_at,
      NULL::numeric AS referral_bonus_dispatch_percent,
      NULL::text AS legacy_point_reconciliation_status,
      NULL::integer AS legacy_point_reconciliation_version,
      NULL::text AS legacy_point_payout_key,
      NULL::numeric AS legacy_point_amount,
      NULL::boolean AS legacy_point_amount_is_null,
      NULL::timestamptz AS legacy_point_reconciled_at,
      NULL::timestamptz AS legacy_point_completed_at,
      NULL::text AS legacy_point_reversal_key,
      NULL::timestamptz AS legacy_point_reversed_at,
      NULL::boolean AS legacy_point_balance_only,
      NULL::timestamptz AS purchase_points_held_at,
      NULL::text AS purchase_points_hold_reason,
      NULL::timestamptz AS created_at,
      NULL::text AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      NULL::timestamptz AS updated_at,
      NULL::text AS updated_at_kind,
      NULL::jsonb AS updated_at_raw,
      NULL::bigint AS seq,
      NULL::text[] AS stored_null_keys,
      NULL::text[] AS stored_absent_keys,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."offers" AS
    SELECT
      NULL::text AS id,
      NULL::bigint AS offer_id,
      NULL::text AS offer_id_kind,
      NULL::bigint AS merchant_id,
      NULL::text AS offer_name,
      NULL::text AS currency,
      NULL::text AS source,
      NULL::text AS source_kind,
      NULL::numeric AS max_cap,
      NULL::text AS max_cap_kind,
      NULL::jsonb AS max_cap_raw,
      NULL::numeric AS upsize_max_cap,
      NULL::text AS upsize_max_cap_kind,
      NULL::jsonb AS upsize_max_cap_raw,
      NULL::boolean AS upsize_max_cap_is_null,
      NULL::text AS upsize_start_date,
      NULL::text AS upsize_end_date,
      NULL::text AS upsize_start_time,
      NULL::text AS upsize_end_time,
      NULL::bigint AS seq,
      NULL::text[] AS stored_null_keys,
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
      NULL::text AS country,
      NULL::text AS market,
      NULL::text AS locale,
      NULL::boolean AS disabled,
      NULL::text AS disabled_text,
      NULL::boolean AS wallet_frozen,
      NULL::text AS merged_into_user_id,
      NULL::jsonb AS merged_into_user_id_raw,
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

async function createSlowView(pool: Pool, slowSchema: string): Promise<void> {
  await pool.query(`
    CREATE TABLE "${slowSchema}"."slow_source" (n integer NOT NULL);
    INSERT INTO "${slowSchema}"."slow_source" (n)
    VALUES (1), (2), (3), (4), (5), (6);
    CREATE VIEW "${slowSchema}"."conversions" AS
    SELECT
      NULL::text AS id,
      s.n::bigint AS conversion_id,
      NULL::text AS conversion_id_kind,
      NULL::jsonb AS conversion_id_raw,
      0::bigint AS offer_id,
      ''::text AS offer_name,
      0::bigint AS merchant_id,
      NULL::jsonb AS merchant_id_raw,
      'pending'::text AS conversion_status,
      '2026-11-01T05:00:00.000Z'::timestamptz AS datetime_conversion,
      NULL::text AS datetime_conversion_kind,
      NULL::text AS market,
      NULL::text AS source,
      NULL::text AS source_kind,
      NULL::text AS aff_sub1,
      NULL::text AS adv_sub1,
      NULL::text AS adv_sub2,
      NULL::text AS adv_sub3,
      NULL::text AS adv_sub4,
      NULL::text AS adv_sub5,
      NULL::text AS user_id,
      NULL::text AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      NULL::boolean AS quest_synthetic_reward,
      NULL::boolean AS flagged,
      NULL::text AS flag_reason,
      NULL::text AS rejection_reason_type,
      NULL::text AS provider_conversion_id,
      NULL::text AS provider_account,
      NULL::jsonb AS raw,
      NULL::text[] AS stored_null_keys,
      NULL::text[] AS stored_absent_keys
    FROM "${slowSchema}"."slow_source" s
    WHERE pg_sleep(1.1) IS NULL
  `);
}

const KNOWN_CONVERSION_KEYS = new Set([
  '_id',
  'conversion_id',
  'provider_conversion_id',
  'provider_account',
  'offer_id',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
  'offer_name',
  'market',
  'merchant_id',
  'source',
  'network_account',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'tap_id',
  'tap_occurred_at',
  'tap_partner',
  'tap_flow',
  'tap_client_platform',
  'tap_client_version',
  'user_id',
  'merged_from_user_id',
  'attribution_source',
  'activation_event_id',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'order_number_keys',
  'conversion_status',
  'partner_status',
  'partner_paid_at',
  'partner_approved_at',
  'partner_reversal_open_at',
  'partner_reversal_count',
  'datetime_conversion',
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'upsize_snapshot_at',
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  'terms_snapshot_at',
  'locked_cashback',
  'locked_payout',
  'locked_at',
  'affiliate_remarks',
  'rejection_reason_type',
  'currency',
  'sale_amount',
  'payout',
  'base_payout',
  'bonus_payout',
  'original_currency',
  'original_sale_amount',
  'original_payout',
  'original_base_payout',
  'original_bonus_payout',
  'ingest_fx_rate',
  'ingest_fx_at',
  'ingest_fx_pending',
  'ingest_fx_source',
  'ingest_fx_bot_day',
  'ingest_fx_last_good',
  'raw',
  'add_point',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'hold_release',
  'hold_keep',
  'programme_cashback_held_at',
  'cap_currency_held_at',
  'lifecycle_transition_version',
  'lifecycle_transition_id',
  'lifecycle_occurred_at',
  'lifecycle_ordering_key',
  'lifecycle_payload_hash',
  'quest_synthetic_reward',
  'reward_idempotency_key',
  'reward_idempotency_effect_hash',
  'reward_idempotency_actor_id',
  'admin_manual_effect_hash',
  'quest_payout_key',
  'referral_bonus_payout_key',
  'referral_bonus_source_conversion_id',
  'referral_bonus_settled_at',
  'referral_bonus_void_reason',
  'referral_bonus_slot_freed_at',
  'referral_bonus_reversal_open_at',
  'referral_bonus_reversal_count',
  'referral_bonus_reversal_final_at',
  'referral_bonus_dispatch_status',
  'referral_bonus_dispatch_outcome',
  'referral_bonus_dispatch_settled_at',
  'referral_bonus_dispatch_attempts',
  'referral_bonus_dispatch_last_error',
  'referral_bonus_dispatch_next_attempt_at',
  'referral_bonus_dispatch_percent',
  'legacy_point_reconciliation_status',
  'legacy_point_reconciliation_version',
  'legacy_point_payout_key',
  'legacy_point_amount',
  'legacy_point_reconciled_at',
  'legacy_point_completed_at',
  'legacy_point_reversal_key',
  'legacy_point_reversed_at',
  'legacy_point_balance_only',
  'purchase_points_held_at',
  'purchase_points_hold_reason',
  'createdAt',
  'updatedAt',
]);

function buildHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  slowSchema: string,
): AdminConversionContractHarness {
  let syntheticConvSeq = 1;
  let syntheticOfferSeq = 1;

  const insertConversion = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    for (const k of [
      'conversion_id',
      'offer_id',
      'offer_name',
      'merchant_id',
      'conversion_status',
      'datetime_conversion',
      'currency',
      'sale_amount',
      'payout',
    ]) {
      if (!(k in row) || row[k] === undefined) absentKeys.push(k);
    }
    for (const [k, v] of Object.entries(row)) {
      if (v === null) nullKeys.push(k);
    }

    let convIdNum = 9_900_000 + syntheticConvSeq++;
    let convIdKind: string | null = null;
    let convIdRaw: string | null = null;
    if (typeof row.conversion_id === 'number') {
      convIdNum = row.conversion_id;
    } else if (typeof row.conversion_id === 'string') {
      convIdKind = 'string';
      convIdRaw = JSON.stringify(row.conversion_id);
    } else if (row.conversion_id === null) {
      convIdKind = 'null';
      convIdRaw = 'null';
    }

    let merchantNum = 0;
    let merchantRaw: string | null = null;
    if (typeof row.merchant_id === 'number') {
      merchantNum = row.merchant_id;
    } else if (row.merchant_id !== undefined) {
      merchantRaw = JSON.stringify(row.merchant_id);
    }

    let dtVal: Date | string = new Date('2026-11-01T00:00:00.000Z');
    let dtKind: string | null = null;
    let dtRaw: string | null = null;
    if (row.datetime_conversion instanceof Date) {
      dtVal = row.datetime_conversion;
    } else if (typeof row.datetime_conversion === 'string') {
      dtKind = 'string';
      dtRaw = JSON.stringify(row.datetime_conversion);
      const parsed = new Date(row.datetime_conversion);
      if (!Number.isNaN(parsed.getTime())) dtVal = parsed;
    } else if (typeof row.datetime_conversion === 'number') {
      dtKind = 'number';
      dtRaw = JSON.stringify(row.datetime_conversion);
      dtVal = new Date(row.datetime_conversion);
    } else if (row.datetime_conversion === null) {
      dtKind = 'null';
    }

    const userHex = oidHex(row.user_id);
    const userKind = userHex
      ? 'objectid'
      : row.user_id === null
        ? 'null'
        : typeof row.user_id === 'string'
          ? 'string'
          : null;
    const userRaw = userKind === 'string' ? JSON.stringify(row.user_id) : null;

    const tapHex = oidHex(row.tap_id);
    const tapRaw =
      !tapHex && row.tap_id !== undefined ? JSON.stringify(row.tap_id) : null;

    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (!KNOWN_CONVERSION_KEYS.has(k) && v !== undefined) {
        extra[k] = encodeJsonExtraValue(v);
      }
    }

    const hasRaw = 'raw' in row && row.raw !== undefined;
    const hasExtra = Object.keys(extra).length > 0;

    await pool.query(
      `INSERT INTO "${schema}".conversions (
        id, conversion_id, conversion_id_kind, conversion_id_raw,
        offer_id, catalog_offer_id, catalog_offer_source,
        catalog_max_cap, catalog_currency, catalog_policy_version,
        offer_name, market, merchant_id, merchant_id_raw,
        source, source_kind,
        aff_sub1, aff_sub2, aff_sub3, aff_sub4, aff_sub5,
        tap_id, tap_id_raw,
        user_id, user_id_kind, user_id_raw,
        attribution_source,
        adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
        conversion_status, partner_status, partner_paid_at, partner_approved_at,
        partner_reversal_open_at, partner_reversal_count,
        datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
        upsize_window_matched, upsize_window_matched_is_null,
        upsize_max_cap_snapshot, upsize_snapshot_at,
        terms_fee_percent, terms_fee_percent_is_null,
        terms_max_cap, terms_member_rate, terms_snapshot_at,
        locked_cashback, locked_cashback_kind, locked_cashback_raw,
        locked_payout, locked_at,
        affiliate_remarks, rejection_reason_type, currency,
        sale_amount, payout, base_payout, bonus_payout,
        original_currency, original_sale_amount, original_payout,
        original_base_payout, original_bonus_payout,
        ingest_fx_rate, ingest_fx_at, ingest_fx_pending,
        ingest_fx_source, ingest_fx_bot_day, ingest_fx_last_good,
        raw, add_point, add_point_raw, flagged, flag_reason,
        quest_synthetic_reward,
        created_at, created_at_kind, updated_at,
        stored_null_keys, stored_absent_keys, extra
      ) VALUES (
        $1, $2, $3, $4::jsonb,
        $5, $6, $7,
        $8, $9, $10,
        $11, $12, $13, $14::jsonb,
        $15, $16,
        $17, $18, $19, $20, $21,
        $22, $23::jsonb,
        $24, $25, $26::jsonb,
        $27,
        $28, $29, $30, $31, $32,
        $33, $34, $35, $36,
        $37, $38,
        $39, $40, $41::jsonb,
        $42, $43,
        $44, $45,
        $46, $47,
        $48, $49, $50,
        $51, $52, $53::jsonb,
        $54, $55,
        $56, $57, $58,
        $59, $60, $61, $62,
        $63, $64, $65,
        $66, $67,
        $68, $69, $70,
        $71, $72, $73,
        $74::jsonb, $75, $76::jsonb, $77, $78,
        $79,
        $80, $81, $82,
        $83, $84, $85::jsonb
      )`,
      [
        id,
        convIdNum,
        convIdKind,
        convIdRaw,
        typeof row.offer_id === 'number' ? row.offer_id : 0,
        typeof row.catalog_offer_id === 'number' ? row.catalog_offer_id : null,
        typeof row.catalog_offer_source === 'string'
          ? row.catalog_offer_source
          : null,
        typeof row.catalog_max_cap === 'number' ? row.catalog_max_cap : null,
        typeof row.catalog_currency === 'string' ? row.catalog_currency : null,
        typeof row.catalog_policy_version === 'number'
          ? row.catalog_policy_version
          : null,
        typeof row.offer_name === 'string' ? row.offer_name : '',
        typeof row.market === 'string' ? row.market : null,
        merchantNum,
        merchantRaw,
        typeof row.source === 'string' ? row.source : null,
        row.source === null ? 'null' : null,
        typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
        typeof row.aff_sub2 === 'string' ? row.aff_sub2 : null,
        typeof row.aff_sub3 === 'string' ? row.aff_sub3 : null,
        typeof row.aff_sub4 === 'string' ? row.aff_sub4 : null,
        typeof row.aff_sub5 === 'string' ? row.aff_sub5 : null,
        tapHex ?? null,
        tapRaw,
        userHex ?? null,
        userKind,
        userRaw,
        typeof row.attribution_source === 'string'
          ? row.attribution_source
          : null,
        typeof row.adv_sub1 === 'string' ? row.adv_sub1 : null,
        typeof row.adv_sub2 === 'string' ? row.adv_sub2 : null,
        typeof row.adv_sub3 === 'string' ? row.adv_sub3 : null,
        typeof row.adv_sub4 === 'string' ? row.adv_sub4 : null,
        typeof row.adv_sub5 === 'string' ? row.adv_sub5 : null,
        typeof row.conversion_status === 'string' ? row.conversion_status : '',
        typeof row.partner_status === 'string' ? row.partner_status : null,
        row.partner_paid_at instanceof Date ? row.partner_paid_at : null,
        row.partner_approved_at instanceof Date
          ? row.partner_approved_at
          : null,
        row.partner_reversal_open_at instanceof Date
          ? row.partner_reversal_open_at
          : null,
        typeof row.partner_reversal_count === 'number'
          ? row.partner_reversal_count
          : null,
        dtVal,
        dtKind,
        dtRaw,
        typeof row.upsize_window_matched === 'boolean'
          ? row.upsize_window_matched
          : null,
        row.upsize_window_matched === null ? true : null,
        typeof row.upsize_max_cap_snapshot === 'number'
          ? row.upsize_max_cap_snapshot
          : null,
        row.upsize_snapshot_at instanceof Date ? row.upsize_snapshot_at : null,
        typeof row.terms_fee_percent === 'number'
          ? row.terms_fee_percent
          : null,
        row.terms_fee_percent === null ? true : null,
        typeof row.terms_max_cap === 'number' ? row.terms_max_cap : null,
        typeof row.terms_member_rate === 'number'
          ? row.terms_member_rate
          : null,
        row.terms_snapshot_at instanceof Date ? row.terms_snapshot_at : null,
        typeof row.locked_cashback === 'number' ? row.locked_cashback : null,
        row.locked_cashback === null ? 'null' : null,
        row.locked_cashback !== undefined &&
        typeof row.locked_cashback !== 'number' &&
        row.locked_cashback !== null
          ? JSON.stringify(row.locked_cashback)
          : null,
        typeof row.locked_payout === 'number' ? row.locked_payout : null,
        row.locked_at instanceof Date ? row.locked_at : null,
        typeof row.affiliate_remarks === 'string'
          ? row.affiliate_remarks
          : null,
        typeof row.rejection_reason_type === 'string'
          ? row.rejection_reason_type
          : null,
        typeof row.currency === 'string' ? row.currency : 'THB',
        typeof row.sale_amount === 'number' ? row.sale_amount : 0,
        typeof row.payout === 'number' ? row.payout : 0,
        typeof row.base_payout === 'number' ? row.base_payout : null,
        typeof row.bonus_payout === 'number' ? row.bonus_payout : null,
        typeof row.original_currency === 'string'
          ? row.original_currency
          : null,
        typeof row.original_sale_amount === 'number'
          ? row.original_sale_amount
          : null,
        typeof row.original_payout === 'number' ? row.original_payout : null,
        typeof row.original_base_payout === 'number'
          ? row.original_base_payout
          : null,
        typeof row.original_bonus_payout === 'number'
          ? row.original_bonus_payout
          : null,
        typeof row.ingest_fx_rate === 'number' ? row.ingest_fx_rate : null,
        row.ingest_fx_at instanceof Date ? row.ingest_fx_at : null,
        typeof row.ingest_fx_pending === 'boolean'
          ? row.ingest_fx_pending
          : null,
        typeof row.ingest_fx_source === 'string' ? row.ingest_fx_source : null,
        typeof row.ingest_fx_bot_day === 'string'
          ? row.ingest_fx_bot_day
          : null,
        typeof row.ingest_fx_last_good === 'boolean'
          ? row.ingest_fx_last_good
          : null,
        hasRaw ? JSON.stringify(encodeJsonExtraValue(row.raw)) : null,
        typeof row.add_point === 'boolean' ? row.add_point : null,
        row.add_point !== undefined && typeof row.add_point !== 'boolean'
          ? JSON.stringify(row.add_point)
          : null,
        typeof row.flagged === 'boolean' ? row.flagged : null,
        typeof row.flag_reason === 'string' ? row.flag_reason : null,
        typeof row.quest_synthetic_reward === 'boolean'
          ? row.quest_synthetic_reward
          : null,
        row.createdAt instanceof Date ? row.createdAt : null,
        row.createdAt instanceof Date ? 'date' : null,
        row.updatedAt instanceof Date ? row.updatedAt : null,
        nullKeys.length > 0 ? nullKeys : null,
        absentKeys.length > 0 ? absentKeys : null,
        hasExtra ? JSON.stringify(extra) : null,
      ],
    );
  };

  const insertOffer = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const nullKeys: string[] = [];
    for (const [k, v] of Object.entries(row)) {
      if (v === null) nullKeys.push(k);
    }
    const extra: Record<string, unknown> = {};
    if (
      'merchant_id' in row &&
      row.merchant_id !== undefined &&
      row.merchant_id !== null &&
      typeof row.merchant_id !== 'number'
    ) {
      extra.merchant_id = row.merchant_id;
    }

    await pool.query(
      `INSERT INTO "${schema}".offers (
        id, offer_id, offer_id_kind, merchant_id, offer_name, currency,
        source, source_kind,
        max_cap, upsize_max_cap, upsize_max_cap_is_null,
        upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
        seq, stored_null_keys, extra
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8,
        $9, $10, $11,
        $12, $13, $14, $15,
        $16, $17, $18::jsonb
      )`,
      [
        id,
        typeof row.offer_id === 'number' ? row.offer_id : null,
        typeof row.offer_id === 'number'
          ? 'number'
          : typeof row.offer_id === 'string'
            ? 'string'
            : null,
        typeof row.merchant_id === 'number' ? row.merchant_id : null,
        typeof row.offer_name === 'string' ? row.offer_name : null,
        typeof row.currency === 'string' ? row.currency : null,
        typeof row.source === 'string' ? row.source : null,
        row.source === null ? 'null' : null,
        typeof row.max_cap === 'number' ? row.max_cap : null,
        typeof row.upsize_max_cap === 'number' ? row.upsize_max_cap : null,
        row.upsize_max_cap === null ? true : null,
        typeof row.upsize_start_date === 'string'
          ? row.upsize_start_date
          : null,
        typeof row.upsize_end_date === 'string' ? row.upsize_end_date : null,
        typeof row.upsize_start_time === 'string'
          ? row.upsize_start_time
          : null,
        typeof row.upsize_end_time === 'string' ? row.upsize_end_time : null,
        syntheticOfferSeq++,
        nullKeys.length > 0 ? nullKeys : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );
  };

  const insertUser = async (row: Record<string, unknown>) => {
    const id = oidHex(row._id) ?? defaultHex();
    const nullKeys: string[] = [];
    for (const [k, v] of Object.entries(row)) {
      if (v === null) nullKeys.push(k);
    }
    const extra: Record<string, unknown> = {};
    const knownUserCols = new Set([
      '_id',
      'id_firebase',
      'email',
      'username',
      'country',
      'market',
      'locale',
      'disabled',
      'wallet_frozen',
      'merged_into_user_id',
      'createdAt',
      'updatedAt',
    ]);
    for (const [k, v] of Object.entries(row)) {
      if (!knownUserCols.has(k) && v !== undefined && v !== null) {
        extra[k] = encodeJsonExtraValue(v);
      }
    }
    if (typeof row.email === 'number') {
      extra.email = row.email;
    }

    const usernameKind =
      row.username === null
        ? 'null'
        : typeof row.username === 'number'
          ? 'number'
          : null;
    const usernameRaw =
      typeof row.username === 'number' ? JSON.stringify(row.username) : null;

    await pool.query(
      `INSERT INTO "${schema}".users (
        id, id_firebase, email, username, username_kind, username_raw,
        country, market, locale, disabled, wallet_frozen, merged_into_user_id,
        created_at, created_at_kind, updated_at,
        stored_null_keys, extra
      ) VALUES (
        $1, $2, $3, $4, $5, $6::jsonb,
        $7, $8, $9, $10, $11, $12,
        $13, $14, $15,
        $16, $17::jsonb
      )`,
      [
        id,
        typeof row.id_firebase === 'string'
          ? row.id_firebase
          : `synthetic-firebase-${id}`,
        typeof row.email === 'string' ? row.email : null,
        typeof row.username === 'string' ? row.username : null,
        usernameKind,
        usernameRaw,
        typeof row.country === 'string' ? row.country : null,
        typeof row.market === 'string' ? row.market : null,
        typeof row.locale === 'string' ? row.locale : null,
        typeof row.disabled === 'boolean' ? row.disabled : null,
        typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null,
        oidHex(row.merged_into_user_id) ?? null,
        row.createdAt instanceof Date ? row.createdAt : null,
        row.createdAt instanceof Date ? 'date' : null,
        row.updatedAt instanceof Date ? row.updatedAt : null,
        nullKeys.length > 0 ? nullKeys : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );
  };

  return {
    port: () => new PostgresAdminConversionAdapter(pool, schema),
    reset: async () => {
      syntheticConvSeq = 1;
      syntheticOfferSeq = 1;
      await pool.query(
        `TRUNCATE "${schema}".conversions, "${schema}".offers, "${schema}".users CASCADE`,
      );
    },
    store: async (kind, ...rows) => {
      for (const row of rows) {
        const plain = isPlainObject(row) ? row : {};
        if (kind === 'conversions') await insertConversion(plain);
        else if (kind === 'offers') await insertOffer(plain);
        else await insertUser(plain);
      }
    },
    supportsAggregateOutsidePort: false,
    aggregateOutsidePort: () =>
      Promise.reject(new Error('Mongo aggregate is not supported on Postgres')),
    brokenPort: () => new PostgresAdminConversionAdapter(pool, brokenSchema),
    expectStoreError: (error) => {
      expect(error).toBeInstanceOf(Error);
      expect((error as { code?: string }).code).toBe('22012');
    },
    slowPort: () => new PostgresAdminConversionAdapter(pool, slowSchema),
    expectTimeoutError: (error) => {
      expect(error).toBeInstanceOf(Error);
      expect((error as { code?: string }).code).toBe('57014');
    },
    recordingPort: () => {
      const recorded: Array<number | undefined> = [];
      const wrappedPool = {
        query: (text: string, values?: unknown[]) => {
          recorded.push(undefined);
          return (pool.query as (t: string, v?: unknown[]) => Promise<unknown>)(
            text,
            values,
          );
        },
        connect: async () => {
          const client = await pool.connect();
          let timeoutMs: number | undefined;
          let flushed = false;
          const proxyClient = new Proxy(client, {
            get(target, prop) {
              if (prop === 'query') {
                return (text: string, values?: unknown[]) => {
                  if (
                    typeof text === 'string' &&
                    text.includes("set_config('statement_timeout'")
                  ) {
                    const match = String(values?.[0] ?? '').match(/^(\d+)ms$/);
                    timeoutMs = match ? Number(match[1]) : undefined;
                  } else if (
                    typeof text === 'string' &&
                    text.trimStart().toUpperCase().startsWith('SELECT') &&
                    !flushed
                  ) {
                    flushed = true;
                    recorded.push(timeoutMs);
                  }
                  return (
                    target.query as (
                      t: string,
                      v?: unknown[],
                    ) => Promise<unknown>
                  )(text, values);
                };
              }
              const value = Reflect.get(target, prop, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }) as PoolClient;
          return proxyClient;
        },
      };
      return {
        port: new PostgresAdminConversionAdapter(
          wrappedPool as unknown as Pool,
          schema,
        ),
        maxTimeMSSent: () => [...recorded],
      };
    },
  };
}

describePostgres('PostgresAdminConversionAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let slowSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('admconv');
    brokenSchema = await server.createSchema('admconvbroken');
    slowSchema = await server.createSchema('admconvslow');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
    await createSlowView(pool, slowSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminConversionPortContract('Postgres', () =>
    buildHarness(pool, schema, brokenSchema, slowSchema),
  );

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

    describeAdminConversionPortContract(`Postgres (${ZONE})`, () =>
      buildHarness(zonedPool, schema, brokenSchema, slowSchema),
    );
  });

  describe('Wave 3E-3 compat-marker regression', () => {
    beforeEach(async () => {
      await pool.query(
        `TRUNCATE TABLE "${schema}".conversions, "${schema}".offers, "${schema}".users CASCADE`,
      );
    });

    it('decodes disabled_text, merged_into_user_id_raw, offer *_kind/*_raw, and dedicated null markers without stored_null_keys', async () => {
      const port = new PostgresAdminConversionAdapter(pool, schema);
      const userId = new Types.ObjectId(defaultHex());
      const offerId = new Types.ObjectId(defaultHex());
      const convId = new Types.ObjectId(defaultHex());

      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, email, disabled, disabled_text,
           merged_into_user_id, merged_into_user_id_raw
         ) VALUES ($1, $2, 'm@test.local', NULL, 'legacy-disabled', NULL, $3::jsonb)`,
        [
          userId.toHexString(),
          `fb-${userId.toHexString()}`,
          JSON.stringify({ legacy: 'merged-target' }),
        ],
      );
      const member = await port.findMemberForManualConversion(
        userId.toHexString(),
      );
      expect(member).toMatchObject({
        disabled: 'legacy-disabled',
        merged_into_user_id: { legacy: 'merged-target' },
      });

      await pool.query(
        `INSERT INTO "${schema}".offers (
           id, offer_id, offer_id_kind, offer_name, source,
           max_cap, max_cap_kind,
           upsize_max_cap, upsize_max_cap_kind, upsize_max_cap_raw,
           upsize_start_date, upsize_end_date
         ) VALUES ($1, 777, 'number', 'Compat Offer', 'involve',
           99, 'null',
           NULL, 'raw', '250'::jsonb,
           '2026-01-01', '2026-12-31')`,
        [offerId.toHexString()],
      );

      await pool.query(
        `INSERT INTO "${schema}".conversions (
           id, conversion_id, offer_id, offer_name, merchant_id,
           source, source_kind,
           user_id, user_id_kind,
           conversion_status, datetime_conversion, datetime_conversion_kind,
           upsize_window_matched, upsize_window_matched_is_null,
           terms_fee_percent, terms_fee_percent_is_null,
           currency, sale_amount, sale_amount_kind,
           payout, payout_kind,
           flagged, flagged_kind,
           flag_reason, flag_reason_kind,
           flag_source, flag_source_kind,
           legacy_point_amount, legacy_point_amount_is_null,
           referral_bonus_payout_key_kind
         ) VALUES (
           $1, 9001, 777, 'Compat Offer', 42,
           NULL, 'null',
           NULL, 'null',
           'pending', '1970-01-01T00:00:00.000Z'::timestamptz, 'null',
           NULL, true,
           NULL, true,
           'THB', 0, 'null',
           0, 'null',
           NULL, 'null',
           NULL, 'null',
           NULL, 'null',
           NULL, true,
           'null'
         )`,
        [convId.toHexString()],
      );

      const pageConvId = new Types.ObjectId(defaultHex());
      await pool.query(
        `INSERT INTO "${schema}".conversions (
           id, conversion_id, offer_id, offer_name, merchant_id,
           source, conversion_status, datetime_conversion,
           currency, sale_amount, payout
         ) VALUES (
           $1, 9002, 777, 'Compat Offer', 42,
           'involve', 'pending', '2026-06-01T12:00:00.000Z'::timestamptz,
           'THB', 1000, 500
         )`,
        [pageConvId.toHexString()],
      );

      const fullRow = await port.findConversionByConversionId('9001');
      expect(fullRow).toMatchObject({
        _id: convId,
        source: null,
        user_id: null,
        datetime_conversion: null,
        upsize_window_matched: null,
        terms_fee_percent: null,
        sale_amount: null,
        payout: null,
        flagged: null,
        flag_reason: null,
        flag_source: null,
        legacy_point_amount: null,
        referral_bonus_payout_key: null,
      });

      const prevMaxCap = process.env.MAX_CAP_ENFORCE_FROM;
      const prevUpsize = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
      process.env.MAX_CAP_ENFORCE_FROM = '2026-01-01T00:00:00.000Z';
      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-01-01T00:00:00.000Z';
      let page;
      try {
        page = await port.conversionPage(
          { _id: pageConvId },
          { limit: 10, skip: 0 },
          { system: 10, max_cap: 50 },
          null,
        );
      } finally {
        if (prevMaxCap === undefined) delete process.env.MAX_CAP_ENFORCE_FROM;
        else process.env.MAX_CAP_ENFORCE_FROM = prevMaxCap;
        if (prevUpsize === undefined)
          delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
        else process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = prevUpsize;
      }
      expect(page).toHaveLength(1);
      // offer max_cap=99 is nullified by max_cap_kind='null'; upsize_max_cap=250 from upsize_max_cap_kind='raw' caps 450 -> 250
      expect(page[0]).toMatchObject({
        _id: pageConvId,
        payoutNew: 250,
      });
    });
  });
});
