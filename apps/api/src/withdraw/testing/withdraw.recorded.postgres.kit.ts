import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  bootPgOfferSchema,
  describePgOfferRecorded,
  pgOfferRecordedHttp,
  withBrokenPgTable,
  withRefusedPgWrites,
} from 'src/offer/testing/postgres-offer-recording-kit';
import {
  DirectPgTransactionAdapter,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

export {
  bootPgOfferSchema,
  describePgOfferRecorded,
  pgOfferRecordedHttp,
  withBrokenPgTable,
  withRefusedPgWrites,
};

export function freezeStepClock(name: string, base: Date): void {
  const number = Number.parseInt(name, 10);
  const now = new Date(
    base.getTime() + (Number.isNaN(number) ? 0 : number) * 60_000,
  );
  jest.useFakeTimers({
    now,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

export function recordedSuiteDir(suite: string): string {
  return path.resolve(process.cwd(), 'src/test-support/recorded', suite);
}

export type PgRow = Record<string, unknown>;

const HEX24 = /^[0-9a-f]{24}$/i;

export function assertPgConfiguredIfRequired(): void {
  const skipReason = postgresTestSkipReason();
  if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
    throw new Error(
      `GOGOCASH_TEST_PG=1 requires real PostgreSQL 19: ${skipReason}`,
    );
  }
}

function listRecordedStepFiles(suite: string): string[] {
  const dir = path.resolve(process.cwd(), 'src/test-support/recorded', suite);
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''))
    .sort();
}

export function readRecordedStepJson<T = Record<string, unknown>>(
  suite: string,
  stepName: string,
): T {
  const file = path.resolve(
    process.cwd(),
    'src/test-support/recorded',
    suite,
    `${stepName}.json`,
  );
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

export function assertAllRecordedStepsReplayed(
  suite: string,
  replayed: ReadonlySet<string>,
  notPostgresSteps: ReadonlyMap<string, string> = new Map(),
): void {
  const missing = listRecordedStepFiles(suite).filter(
    (name) => !replayed.has(name) && !notPostgresSteps.has(name),
  );
  if (missing.length > 0) {
    throw new Error(
      `Unreplayed ${suite} recordings in Postgres suite: ${missing.join(', ')}`,
    );
  }
}

function pgHexId(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && HEX24.test(value)) {
    return value.toLowerCase();
  }
  return null;
}

function pgIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function pgNumStr(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    if (Number.isFinite(num)) return value.trim();
  }
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { toString?: unknown }).toString === 'function'
  ) {
    const s = String(value);
    if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  }
  return null;
}

function presenceMarkers(
  doc: PgRow,
  trackedKeys: readonly string[],
): { absentKeys: string[]; nullKeys: string[] } {
  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  for (const key of trackedKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(doc, key) ||
      doc[key] === undefined
    ) {
      absentKeys.push(key);
    } else if (doc[key] === null) {
      nullKeys.push(key);
    }
  }
  return { absentKeys, nullKeys };
}

export async function truncatePgTables(
  pool: Pool,
  schema: string,
  tables: readonly string[],
): Promise<void> {
  if (tables.length === 0) return;
  const quoted = tables.map((t) => `"${schema}"."${t}"`).join(', ');
  await pool.query(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
}

async function replacePgTable<T extends PgRow>(
  pool: Pool,
  schema: string,
  table: string,
  rows: readonly T[],
  inserter: (pool: Pool, schema: string, row: T) => Promise<void>,
): Promise<void> {
  await truncatePgTables(pool, schema, [table]);
  for (const row of rows) {
    await inserter(pool, schema, row);
  }
}

export async function replacePgUsers(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await truncatePgTables(pool, schema, ['user_mycashback_links', 'users']);
  for (const row of rows) {
    await insertPgWithdrawUser(pool, schema, row);
  }
}

const USER_KNOWN_KEYS = new Set([
  '_id',
  'withdraw_lock_seq',
  'quest_task_award_lock_seq',
  'session_version',
  'sessions_revoked_at',
  'address',
  'id_crossmint',
  'id_firebase',
  'email',
  'username',
  'id_twitter',
  'country',
  'market',
  'locale',
  'privilege',
  'mobile',
  'phone',
  'wallet_address',
  'verified_phone_e164',
  'birthdate',
  'gender',
  'provider',
  'disabled',
  'id_telegram',
  'wallet_frozen',
  'wallet_frozen_at',
  'wallet_frozen_by',
  'referred_by',
  'referral_window_days',
  'referral_bonus_eligible',
  'referral_code',
  'credit_score',
  'credit_tier',
  'revenuecat_app_user_id',
  'membership_tier',
  'id_line',
  'id_google',
  'id_facebook',
  'id_password',
  'retired_password_uids',
  'firebase_phone_uids',
  'email_verified',
  'email_linked_at',
  'email_undeliverable_at',
  'email_undeliverable_reason',
  'email_undeliverable_fingerprint',
  'email_undeliverable_cleared_at',
  'legal_address',
  'state',
  'city',
  'zip',
  'email_mcb',
  'mycashback_linked_ids',
  'mycashback_linked_at',
  'mycashback_linked_by',
  'mycashback_link_released_at',
  'avatar_url',
  'consent',
  'age_attested_at',
  'terms_version_accepted',
  'terms_content_sha256_accepted',
  'terms_accepted_at',
  'deletion_requested_at',
  'deletion_scheduled_for',
  'anonymized_at',
  'merged_into_user_id',
  'merged_account_ids',
  'deletion_follows_user_id',
  'firebase_uid_pending_delete',
  'firebase_uids_pending_delete',
  'firebase_phones_pending_lookup',
  'createdAt',
  'updatedAt',
  '__v',
]);

async function insertPgWithdrawUser(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const idFirebase =
    typeof doc.id_firebase === 'string' && doc.id_firebase.length > 0
      ? doc.id_firebase
      : `fb-${id}`;
  const raw: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(doc)) {
    if (!USER_KNOWN_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }

  let market: string | null = null;
  if (typeof doc.market === 'string') market = doc.market;
  else if (
    Object.prototype.hasOwnProperty.call(doc, 'market') &&
    doc.market !== undefined
  ) {
    raw.market = doc.market;
  }

  let walletFrozen: boolean | null = null;
  if (typeof doc.wallet_frozen === 'boolean') walletFrozen = doc.wallet_frozen;
  else if (
    Object.prototype.hasOwnProperty.call(doc, 'wallet_frozen') &&
    doc.wallet_frozen !== undefined
  ) {
    raw.wallet_frozen = doc.wallet_frozen;
  }

  let disabled: boolean | null = null;
  let disabledText: string | null = null;
  if (typeof doc.disabled === 'boolean') disabled = doc.disabled;
  else if (typeof doc.disabled === 'string') {
    disabledText = doc.disabled;
    raw.disabled = doc.disabled;
  } else if (
    Object.prototype.hasOwnProperty.call(doc, 'disabled') &&
    doc.disabled !== undefined
  ) {
    raw.disabled = doc.disabled;
  }

  let mergedInto: string | null = null;
  let mergedRaw: unknown = null;
  if (doc.merged_into_user_id !== undefined) {
    const mergedHex = pgHexId(doc.merged_into_user_id);
    if (mergedHex) {
      mergedInto = mergedHex;
    } else if (doc.merged_into_user_id !== null) {
      mergedRaw = doc.merged_into_user_id;
    }
  }

  let deletionReqIso = pgIso(doc.deletion_requested_at);
  if (
    deletionReqIso === null &&
    doc.deletion_requested_at !== undefined &&
    doc.deletion_requested_at !== null
  ) {
    raw.deletion_requested_at = doc.deletion_requested_at;
  }

  let anonymizedIso = pgIso(doc.anonymized_at);
  let anonymizedRaw: unknown = null;
  if (
    anonymizedIso === null &&
    doc.anonymized_at !== undefined &&
    doc.anonymized_at !== null
  ) {
    anonymizedRaw = doc.anonymized_at;
    raw.anonymized_at = doc.anonymized_at;
  }

  const username = typeof doc.username === 'string' ? doc.username : null;
  const usernameKind =
    typeof doc.username === 'number'
      ? 'number'
      : doc.username === null
        ? 'null'
        : null;
  const usernameRaw =
    doc.username !== undefined && typeof doc.username !== 'string'
      ? JSON.stringify(doc.username)
      : null;

  const { nullKeys } = presenceMarkers(doc, [
    'email',
    'username',
    'market',
    'country',
    'locale',
    'address',
    'mobile',
    'wallet_frozen',
    'disabled',
    'merged_into_user_id',
    'deletion_requested_at',
    'deletion_scheduled_for',
    'anonymized_at',
    'sessions_revoked_at',
    'withdraw_lock_seq',
    'mycashback_linked_ids',
    'credit_score',
    'credit_tier',
  ]);
  if (Object.keys(raw).length > 0) extra.__raw = raw;
  if (
    typeof doc.id_firebase !== 'string' &&
    Object.prototype.hasOwnProperty.call(doc, 'id_firebase')
  ) {
    raw.id_firebase = doc.id_firebase;
    extra.__raw = raw;
  }

  await pool.query(
    `INSERT INTO "${schema}".users (
       id, id_firebase, email, username, username_kind, username_raw,
       mobile, address, country, market, locale,
       disabled, disabled_text, wallet_frozen,
       withdraw_lock_seq, sessions_revoked_at,
       deletion_requested_at, deletion_scheduled_for, anonymized_at, anonymized_at_raw,
       merged_into_user_id, merged_into_user_id_raw,
       revenuecat_app_user_id, credit_score, credit_tier,
       created_at, updated_at, stored_null_keys, version, extra
     ) VALUES (
       $1, $2, $3, $4, $5, $6::jsonb,
       $7, $8, $9, $10, $11,
       $12, $13, $14,
       $15, $16::timestamptz,
       $17::timestamptz, $18::timestamptz, $19::timestamptz, $20::jsonb,
       $21, $22::jsonb,
       $23, $24::numeric, $25,
       $26::timestamptz, $27::timestamptz, $28::text[], $29, $30::jsonb
     )`,
    [
      id,
      idFirebase,
      typeof doc.email === 'string' ? doc.email : null,
      username,
      usernameKind,
      usernameRaw,
      typeof doc.mobile === 'string' ? doc.mobile : null,
      typeof doc.address === 'string' ? doc.address : null,
      typeof doc.country === 'string' ? doc.country : null,
      market,
      typeof doc.locale === 'string' ? doc.locale : null,
      disabled,
      disabledText,
      walletFrozen,
      typeof doc.withdraw_lock_seq === 'number' ? doc.withdraw_lock_seq : null,
      pgIso(doc.sessions_revoked_at),
      deletionReqIso,
      pgIso(doc.deletion_scheduled_for),
      anonymizedIso,
      anonymizedRaw !== null ? JSON.stringify(anonymizedRaw) : null,
      mergedInto,
      mergedRaw !== null ? JSON.stringify(mergedRaw) : null,
      typeof doc.revenuecat_app_user_id === 'string'
        ? doc.revenuecat_app_user_id
        : null,
      pgNumStr(doc.credit_score),
      typeof doc.credit_tier === 'string' ? doc.credit_tier : null,
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
      nullKeys.length > 0 ? nullKeys : null,
      typeof doc.__v === 'number' ? doc.__v : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );

  // `users` does not have an `extra` column unless added; store non-schema metadata in extra_json?
  // Wait: check if users has `extra` or not; 0005/0055 users didn't add `extra`, only `users` columns.
  if (Array.isArray(doc.mycashback_linked_ids)) {
    const seen = new Set<string>();
    let arrayIdx = 0;
    for (const entry of doc.mycashback_linked_ids) {
      const linkHex = pgHexId(entry);
      if (!linkHex || seen.has(linkHex)) continue;
      seen.add(linkHex);
      await pool.query(
        `INSERT INTO "${schema}".user_mycashback_links (user_id, array_index, mycashback_id)
         VALUES ($1, $2, $3)`,
        [id, arrayIdx, linkHex],
      );
      arrayIdx += 1;
    }
  }
}

type FeeFieldParts = {
  val: string | null;
  stored?: boolean | null;
  kind: string | null;
  raw: string | null;
};

function classifyFeeField(
  doc: PgRow,
  key: string,
  withStoredFlag: boolean,
): FeeFieldParts {
  if (
    !Object.prototype.hasOwnProperty.call(doc, key) ||
    doc[key] === undefined
  ) {
    return {
      val: null,
      stored: withStoredFlag ? null : undefined,
      kind: null,
      raw: null,
    };
  }
  const v = doc[key];
  if (v === null) {
    return {
      val: null,
      stored: withStoredFlag ? true : undefined,
      kind: 'null',
      raw: null,
    };
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    return {
      val: String(v),
      stored: withStoredFlag ? true : undefined,
      kind: 'number',
      raw: null,
    };
  }
  return {
    val: null,
    stored: withStoredFlag ? true : undefined,
    kind: 'text',
    raw: typeof v === 'string' ? v : JSON.stringify(v),
  };
}

export async function replacePgFeeRates(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(pool, schema, 'fee_rates', rows, insertPgFeeRate);
}

async function insertPgFeeRate(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const sys = classifyFeeField(doc, 'system', true);
  const store = classifyFeeField(doc, 'store', false);
  const minW = classifyFeeField(doc, 'minimum_withdraw', false);
  const minThb = classifyFeeField(doc, 'minimum_withdraw_thb', false);
  const minUsd = classifyFeeField(doc, 'minimum_withdraw_usd', false);
  const feeThb = classifyFeeField(doc, 'fee_withdraw_thb', false);
  const feeUsd = classifyFeeField(doc, 'fee_withdraw_usd', false);
  const maxCap = classifyFeeField(doc, 'max_cap', true);
  const gCapPct = classifyFeeField(doc, 'global_max_cap_percent', false);
  const gCapAmt = classifyFeeField(doc, 'global_max_cap_amount', false);
  const gFee = classifyFeeField(doc, 'global_withdraw_fee', false);
  const gMin = classifyFeeField(doc, 'global_minimum_withdraw', false);
  const refPct = classifyFeeField(doc, 'referral_bonus_percent', true);

  await pool.query(
    `INSERT INTO "${schema}".fee_rates (
       id,
       system, system_stored, system_kind, system_raw,
       store, store_kind, store_raw,
       minimum_withdraw, minimum_withdraw_kind, minimum_withdraw_raw,
       minimum_withdraw_thb, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
       minimum_withdraw_usd, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
       fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
       fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
       max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
       withdraw_regions,
       global_max_cap_mode,
       global_max_cap_percent, global_max_cap_percent_kind, global_max_cap_percent_raw,
       global_max_cap_amount, global_max_cap_amount_kind, global_max_cap_amount_raw,
       global_max_cap_currency,
       global_withdraw_fee, global_withdraw_fee_kind, global_withdraw_fee_raw,
       global_minimum_withdraw, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
       global_withdraw_currency,
       withdraw_processing_days_min, withdraw_processing_days_max,
       referral_bonus_percent, referral_bonus_percent_stored, referral_bonus_percent_kind, referral_bonus_percent_raw,
       created_at, updated_at
     ) VALUES (
       $1,
       $2::numeric, $3, $4, $5,
       $6::numeric, $7, $8,
       $9::numeric, $10, $11,
       $12::numeric, $13, $14,
       $15::numeric, $16, $17,
       $18::numeric, $19, $20,
       $21::numeric, $22, $23,
       $24::numeric, $25, $26, $27,
       $28::jsonb,
       $29,
       $30::numeric, $31, $32,
       $33::numeric, $34, $35,
       $36,
       $37::numeric, $38, $39,
       $40::numeric, $41, $42,
       $43,
       $44, $45,
       $46::numeric, $47, $48, $49,
       $50::timestamptz, $51::timestamptz
     )`,
    [
      id,
      sys.val,
      sys.stored,
      sys.kind,
      sys.raw,
      store.val,
      store.kind,
      store.raw,
      minW.val,
      minW.kind,
      minW.raw,
      minThb.val,
      minThb.kind,
      minThb.raw,
      minUsd.val,
      minUsd.kind,
      minUsd.raw,
      feeThb.val,
      feeThb.kind,
      feeThb.raw,
      feeUsd.val,
      feeUsd.kind,
      feeUsd.raw,
      maxCap.val,
      maxCap.stored,
      maxCap.kind,
      maxCap.raw,
      Array.isArray(doc.withdraw_regions)
        ? JSON.stringify(doc.withdraw_regions)
        : null,
      typeof doc.global_max_cap_mode === 'string'
        ? doc.global_max_cap_mode
        : null,
      gCapPct.val,
      gCapPct.kind,
      gCapPct.raw,
      gCapAmt.val,
      gCapAmt.kind,
      gCapAmt.raw,
      typeof doc.global_max_cap_currency === 'string'
        ? doc.global_max_cap_currency
        : null,
      gFee.val,
      gFee.kind,
      gFee.raw,
      gMin.val,
      gMin.kind,
      gMin.raw,
      typeof doc.global_withdraw_currency === 'string'
        ? doc.global_withdraw_currency
        : null,
      typeof doc.withdraw_processing_days_min === 'number'
        ? doc.withdraw_processing_days_min
        : null,
      typeof doc.withdraw_processing_days_max === 'number'
        ? doc.withdraw_processing_days_max
        : null,
      refPct.val,
      refPct.stored,
      refPct.kind,
      refPct.raw,
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
    ],
  );
}

const CONVERSION_TRACKED_KEYS = [
  'conversion_id',
  'merchant_id',
  'sale_amount',
  'source',
  'user_id',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'affiliate_remarks',
  'base_payout',
  'bonus_payout',
  'lifecycle_transition_version',
  'datetime_conversion',
  'conversion_status',
  'partner_status',
  'partner_approved_at',
  'partner_paid_at',
  'partner_reversal_open_at',
  'partner_reversal_count',
  'payout',
  'sale_amount',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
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
  'flagged',
  'flag_source',
  'flag_reason',
  'hold_release',
  'hold_keep',
  'order_number_keys',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'createdAt',
  'updatedAt',
] as const;

export async function replacePgConversions(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(pool, schema, 'conversions', rows, insertPgConversion);
}

export async function insertPgConversion(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const extra: Record<string, unknown> = {};
  if (typeof doc.__v === 'number') extra.__v = doc.__v;
  const { absentKeys, nullKeys } = presenceMarkers(
    doc,
    CONVERSION_TRACKED_KEYS,
  );

  const convId =
    typeof doc.conversion_id === 'number' && Number.isInteger(doc.conversion_id)
      ? String(doc.conversion_id)
      : typeof doc.conversion_id === 'string'
        ? stringHashId(doc.conversion_id)
        : stringHashId(id);
  const convIdKind =
    typeof doc.conversion_id === 'string'
      ? 'text'
      : doc.conversion_id === undefined
        ? 'absent'
        : null;
  const convIdRaw =
    typeof doc.conversion_id === 'string'
      ? JSON.stringify(doc.conversion_id)
      : null;

  const userHex = pgHexId(doc.user_id);
  const userIdKind =
    doc.user_id instanceof Types.ObjectId
      ? 'objectid'
      : typeof doc.user_id === 'string'
        ? 'text'
        : doc.user_id === null
          ? 'null'
          : null;
  const userIdRaw =
    doc.user_id !== undefined &&
    !(doc.user_id instanceof Types.ObjectId) &&
    doc.user_id !== null
      ? JSON.stringify(doc.user_id)
      : null;

  const dtIso = pgIso(doc.datetime_conversion);
  const dtKind =
    dtIso !== null
      ? null
      : typeof doc.datetime_conversion === 'string'
        ? 'string'
        : doc.datetime_conversion === null
          ? 'null'
          : null;
  const dtRaw =
    dtIso === null && doc.datetime_conversion !== undefined
      ? JSON.stringify(doc.datetime_conversion)
      : null;

  const orderKeys = Array.isArray(doc.order_number_keys)
    ? doc.order_number_keys.map(String)
    : null;

  const payoutNum = pgNumStr(doc.payout) ?? '0';
  const payoutKind = typeof doc.payout === 'string' ? 'text' : null;
  const payoutRaw =
    typeof doc.payout === 'string' ? JSON.stringify(doc.payout) : null;

  const saleNum = pgNumStr(doc.sale_amount) ?? '0';
  const saleKind = typeof doc.sale_amount === 'string' ? 'text' : null;
  const saleRaw =
    typeof doc.sale_amount === 'string'
      ? JSON.stringify(doc.sale_amount)
      : null;

  const offerIdNum =
    typeof doc.offer_id === 'number' && Number.isInteger(doc.offer_id)
      ? String(doc.offer_id)
      : '0';
  const offerIdRaw =
    doc.offer_id !== undefined &&
    !(typeof doc.offer_id === 'number' && Number.isInteger(doc.offer_id))
      ? JSON.stringify(doc.offer_id)
      : null;
  if (
    doc.catalog_offer_id !== undefined &&
    typeof doc.catalog_offer_id !== 'number'
  ) {
    extra.__raw = { catalog_offer_id: doc.catalog_offer_id };
  }
  const merchantIdNum =
    typeof doc.merchant_id === 'number' && Number.isInteger(doc.merchant_id)
      ? String(doc.merchant_id)
      : '0';

  const status =
    typeof doc.conversion_status === 'string'
      ? doc.conversion_status
      : 'pending';
  const statusRaw =
    typeof doc.conversion_status !== 'string' &&
    doc.conversion_status !== undefined
      ? JSON.stringify(doc.conversion_status)
      : null;

  await pool.query(
    `INSERT INTO "${schema}".conversions (
       id, id_kind, conversion_id, conversion_id_kind, conversion_id_raw,
       provider_conversion_id, provider_account,
       offer_id, offer_id_raw, offer_name, merchant_id, source, source_kind,
       catalog_offer_id, catalog_offer_source, catalog_max_cap, catalog_currency, catalog_policy_version,
       aff_sub1, adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
       order_number_keys,
       user_id, user_id_kind, user_id_raw, merged_from_user_id, attribution_source,
       conversion_status, conversion_status_raw,
       partner_status, partner_paid_at, partner_approved_at, partner_reversal_open_at, partner_reversal_count,
       datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
       upsize_window_matched, upsize_window_matched_is_null, upsize_max_cap_snapshot, upsize_snapshot_at,
       terms_fee_percent, terms_fee_percent_is_null, terms_max_cap, terms_member_rate, terms_snapshot_at,
       locked_cashback, locked_payout, locked_at,
       affiliate_remarks, rejection_reason_type, currency, original_currency,
       sale_amount, sale_amount_kind, sale_amount_raw,
       payout, payout_kind, payout_raw,
       base_payout, bonus_payout, raw, add_point,
       flagged, flagged_kind, flagged_raw, flag_source, flag_reason,
       hold_release, hold_keep,
       quest_synthetic_reward, reward_idempotency_key, reward_idempotency_effect_hash, reward_idempotency_actor_id,
       quest_payout_key,
       referral_bonus_payout_key, referral_bonus_source_conversion_id,
       referral_bonus_dispatch_status, referral_bonus_void_reason, referral_bonus_slot_freed_at,
       referral_bonus_settled_at,
       created_at, updated_at, updated_at_kind, updated_at_raw,
       stored_absent_keys, stored_null_keys, extra,
       aff_sub2, aff_sub3, aff_sub4, aff_sub5, lifecycle_transition_version
     ) VALUES (
       $1, 'objectid', $2::bigint, $3, $4::jsonb,
       $5, $6,
       $7::bigint, $8::jsonb, $9, $10::bigint, $11, $12,
       $13::bigint, $14, $15::numeric, $16, $17,
       $18, $19, $20, $21, $22, $23,
       $24::text[],
       $25, $26, $27::jsonb, $28, $29,
       $30, $31::jsonb,
       $32, $33::timestamptz, $34::timestamptz, $35::timestamptz, $36,
       COALESCE($37::timestamptz, '1970-01-01T00:00:00.000Z'::timestamptz), $38, $39::jsonb,
       $40, $41, $42::numeric, $43::timestamptz,
       $44::numeric, $45, $46::numeric, $47::numeric, $48::timestamptz,
       $49::numeric, $50::numeric, $51::timestamptz,
       $52, $53, $54, $55,
       $56::numeric, $57, $58::jsonb,
       $59::numeric, $60, $61::jsonb,
       $62::numeric, $63::numeric, $64::jsonb, $65,
       $66, $67, $68::jsonb, $69, $70,
       $71::jsonb, $72::jsonb,
       $73, $74, $75, $76,
       $77,
       $78, $79::bigint,
       $80, $81, $82::timestamptz,
       $83::timestamptz,
       $84::timestamptz, $85::timestamptz, $86, $87::jsonb,
       $88::text[], $89::text[], $90::jsonb,
       $91, $92, $93, $94, $95::bigint
     )`,
    [
      id,
      convId,
      convIdKind,
      convIdRaw,
      typeof doc.provider_conversion_id === 'string'
        ? doc.provider_conversion_id
        : null,
      typeof doc.provider_account === 'string' ? doc.provider_account : null,
      offerIdNum,
      offerIdRaw,
      typeof doc.offer_name === 'string' ? doc.offer_name : '',
      merchantIdNum,
      typeof doc.source === 'string' ? doc.source : null,
      doc.source === undefined ? 'absent' : doc.source === null ? 'null' : null,
      typeof doc.catalog_offer_id === 'number'
        ? String(doc.catalog_offer_id)
        : null,
      typeof doc.catalog_offer_source === 'string'
        ? doc.catalog_offer_source
        : null,
      pgNumStr(doc.catalog_max_cap),
      typeof doc.catalog_currency === 'string' ? doc.catalog_currency : null,
      typeof doc.catalog_policy_version === 'number'
        ? doc.catalog_policy_version
        : null,
      typeof doc.aff_sub1 === 'string' ? doc.aff_sub1 : null,
      typeof doc.adv_sub1 === 'string' ? doc.adv_sub1 : null,
      typeof doc.adv_sub2 === 'string' ? doc.adv_sub2 : null,
      typeof doc.adv_sub3 === 'string' ? doc.adv_sub3 : null,
      typeof doc.adv_sub4 === 'string' ? doc.adv_sub4 : null,
      typeof doc.adv_sub5 === 'string' ? doc.adv_sub5 : null,
      orderKeys,
      userHex,
      userIdKind,
      userIdRaw,
      pgHexId(doc.merged_from_user_id),
      typeof doc.attribution_source === 'string'
        ? doc.attribution_source
        : null,
      status,
      statusRaw,
      typeof doc.partner_status === 'string' ? doc.partner_status : null,
      pgIso(doc.partner_paid_at),
      pgIso(doc.partner_approved_at),
      pgIso(doc.partner_reversal_open_at),
      typeof doc.partner_reversal_count === 'number'
        ? doc.partner_reversal_count
        : null,
      dtIso,
      dtKind,
      dtRaw,
      typeof doc.upsize_window_matched === 'boolean'
        ? doc.upsize_window_matched
        : null,
      doc.upsize_window_matched === null ? true : null,
      pgNumStr(doc.upsize_max_cap_snapshot),
      pgIso(doc.upsize_snapshot_at),
      pgNumStr(doc.terms_fee_percent),
      doc.terms_fee_percent === null ? true : null,
      pgNumStr(doc.terms_max_cap),
      pgNumStr(doc.terms_member_rate),
      pgIso(doc.terms_snapshot_at),
      pgNumStr(doc.locked_cashback),
      pgNumStr(doc.locked_payout),
      pgIso(doc.locked_at),
      typeof doc.affiliate_remarks === 'string' ? doc.affiliate_remarks : null,
      typeof doc.rejection_reason_type === 'string'
        ? doc.rejection_reason_type
        : null,
      typeof doc.currency === 'string' ? doc.currency : 'THB',
      typeof doc.original_currency === 'string' ? doc.original_currency : null,
      saleNum,
      saleKind,
      saleRaw,
      payoutNum,
      payoutKind,
      payoutRaw,
      pgNumStr(doc.base_payout),
      pgNumStr(doc.bonus_payout),
      doc.raw && typeof doc.raw === 'object' ? JSON.stringify(doc.raw) : null,
      typeof doc.add_point === 'boolean' ? doc.add_point : null,
      typeof doc.flagged === 'boolean' ? doc.flagged : null,
      doc.flagged !== undefined && typeof doc.flagged !== 'boolean'
        ? typeof doc.flagged
        : null,
      doc.flagged !== undefined && typeof doc.flagged !== 'boolean'
        ? JSON.stringify(doc.flagged)
        : null,
      typeof doc.flag_source === 'string' ? doc.flag_source : null,
      typeof doc.flag_reason === 'string' ? doc.flag_reason : null,
      doc.hold_release ? JSON.stringify(doc.hold_release) : null,
      doc.hold_keep ? JSON.stringify(doc.hold_keep) : null,
      typeof doc.quest_synthetic_reward === 'boolean'
        ? doc.quest_synthetic_reward
        : null,
      typeof doc.reward_idempotency_key === 'string'
        ? doc.reward_idempotency_key
        : null,
      typeof doc.reward_idempotency_effect_hash === 'string'
        ? doc.reward_idempotency_effect_hash
        : null,
      typeof doc.reward_idempotency_actor_id === 'string'
        ? doc.reward_idempotency_actor_id
        : null,
      typeof doc.quest_payout_key === 'string' ? doc.quest_payout_key : null,
      typeof doc.referral_bonus_payout_key === 'string'
        ? doc.referral_bonus_payout_key
        : null,
      typeof doc.referral_bonus_source_conversion_id === 'number'
        ? String(doc.referral_bonus_source_conversion_id)
        : null,
      typeof doc.referral_bonus_dispatch_status === 'string'
        ? doc.referral_bonus_dispatch_status
        : null,
      typeof doc.referral_bonus_void_reason === 'string'
        ? doc.referral_bonus_void_reason
        : null,
      pgIso(doc.referral_bonus_slot_freed_at),
      pgIso(doc.referral_bonus_settled_at),
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
      doc.updatedAt === null ? 'null' : null,
      null,
      absentKeys.length > 0 ? absentKeys : null,
      nullKeys.length > 0 ? nullKeys : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      typeof doc.aff_sub2 === 'string' ? doc.aff_sub2 : null,
      typeof doc.aff_sub3 === 'string' ? doc.aff_sub3 : null,
      typeof doc.aff_sub4 === 'string' ? doc.aff_sub4 : null,
      typeof doc.aff_sub5 === 'string' ? doc.aff_sub5 : null,
      typeof doc.lifecycle_transition_version === 'number'
        ? String(doc.lifecycle_transition_version)
        : null,
    ],
  );
}

const WITHDRAW_TRACKED_KEYS = [
  'address',
  'account_number',
  'account_name',
  'bank_name',
  'status',
  'method',
  'tx_hash',
  'tx_hash_record',
  'user_id',
  'currency',
  'market',
  'mycashback_id',
  'mycashback_voided_at',
  'mycashback_void_reason',
  'parent_withdraw_id',
  'mycashback_companion_amount',
  'rate',
  'idempotency_key',
  'idempotency_effect_hash',
  'withdraw_mode',
  'chain',
  'coupon_id',
  'coupon_code',
  'account_closure_payout',
  'withdraw_fee_base',
  'withdraw_fee_discount',
  'withdraw_fee_final',
  'gogopass_fee_waiver',
  'gogopass_benefit_period_start',
  'gogopass_benefit_period_end',
  'gogopass_benefit_slot',
  'flagged',
  'flag_source',
  'flag_reason',
  'admin_flag_reason',
  'admin_flag_reason_flagged',
  'rejection_reason',
  'rejection_code',
  'paid_at',
  'paid_by',
  'approved_at',
  'approved_by',
  'returned_at',
  'returned_by',
  'return_reason',
  'return_evidence_file',
  'return_fixed_at',
  'createdAt',
  'updatedAt',
] as const;

export async function replacePgWithdraws(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(pool, schema, 'withdraws', rows, insertPgWithdraw);
}

export async function insertPgWithdraw(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const { absentKeys, nullKeys } = presenceMarkers(doc, WITHDRAW_TRACKED_KEYS);
  const raw: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};
  if (typeof doc.__v === 'number') extra.__v = doc.__v;

  const userHex = pgHexId(doc.user_id) ?? '000000000000000000000000';
  const userIdKind =
    doc.user_id instanceof Types.ObjectId
      ? 'objectid'
      : typeof doc.user_id === 'string'
        ? 'text'
        : null;
  const userIdRaw =
    doc.user_id !== undefined && !(doc.user_id instanceof Types.ObjectId)
      ? JSON.stringify(doc.user_id)
      : null;

  const parentHex = pgHexId(doc.parent_withdraw_id);
  const convIds = Array.isArray(doc.conversion_id)
    ? doc.conversion_id.map((x) => String(Math.trunc(Number(x))))
    : [];
  const mcbIds = Array.isArray(doc.mycashback_id)
    ? doc.mycashback_id.map((x) => pgHexId(x) ?? String(x))
    : null;

  await pool.query(
    `INSERT INTO "${schema}".withdraws (
       id, address, account_number, account_name, bank_name,
       amount_total, amount_net, percent_fee,
       status, status_kind, status_raw,
       method, tx_hash, tx_hash_record,
       user_id, user_id_kind, user_id_raw,
       conversion_id, currency, slip_file, market, market_is_null,
       mycashback_id, mycashback_voided_at, mycashback_void_reason,
       parent_withdraw_id, mycashback_companion_amount, rate,
       idempotency_key, idempotency_effect_hash,
       chain_record_state, chain_record_chain_id, chain_record_lease_until, chain_record_lease_owner,
       chain_record_confirmed_at, chain_record_broadcast_hash, chain_record_broadcast_at, chain_record_attempts,
       flagged, flag_reason, admin_flag_reason, flag_source, admin_flag_reason_flagged,
       rejection_reason,
       payout_correction_fields, payout_correction_note, payout_correction_requested_at,
       payout_correction_requested_by, payout_correction_expires_at, payout_correction_noticed_at,
       payout_correction_reminded_at, rejection_code, payout_correction_corrected_at,
       payout_correction_previous_account_number, payout_correction_previous_account_name, payout_correction_previous_bank_name,
       withdraw_mode, chain,
       authorization_expires_at, authorization_state, authorization_request_hash, authorization_signature,
       authorization_amount_atomic, authorization_conversion_hash, authorization_chain_id, authorization_contract, authorization_slot_active,
       paid_by, paid_at, approved_by, approved_at,
       withdraw_fee_base, withdraw_fee_discount, withdraw_fee_final,
       gogopass_fee_waiver, gogopass_benefit_period_start, gogopass_benefit_period_end, gogopass_benefit_slot,
       coupon_id, coupon_code, account_closure_payout,
       returned_at, returned_by, return_reason, return_evidence_file, return_fixed_at,
       sla_paused_at, sla_paused_bank_days,
       payout_address_differs_from_signin_wallet, payout_wallet_step_up_method, payout_wallet_cooldown_ends_at,
       created_at, updated_at, updated_at_kind, updated_at_raw,
       stored_absent_keys, stored_null_keys, extra
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::numeric, $7::numeric, $8::numeric,
       $9, $10, $11::jsonb,
       $12, $13, $14,
       $15, $16, $17::jsonb,
       $18::bigint[], $19, $20, $21, $22,
       $23::text[], $24::timestamptz, $25,
       $26, $27::numeric, $28::numeric,
       $29, $30,
       $31, $32::bigint, $33::timestamptz, $34,
       $35::timestamptz, $36, $37::timestamptz, $38,
       $39, $40, $41, $42, $43,
       $44,
       $45::text[], $46, $47::timestamptz,
       $48, $49::timestamptz, $50::timestamptz,
       $51::timestamptz, $52, $53::timestamptz,
       $54, $55, $56,
       $57, $58,
       $59::timestamptz, $60, $61, $62,
       $63, $64, $65::bigint, $66, $67,
       $68, $69::timestamptz, $70, $71::timestamptz,
       $72::numeric, $73::numeric, $74::numeric,
       $75::numeric, $76::timestamptz, $77::timestamptz, $78,
       $79, $80, $81,
       $82::timestamptz, $83, $84, $85, $86::timestamptz,
       $87::timestamptz, $88,
       $89, $90, $91::timestamptz,
       $92::timestamptz, $93::timestamptz, $94, $95::jsonb,
       $96::text[], $97::text[], $98::jsonb
     )`,
    [
      id,
      typeof doc.address === 'string' ? doc.address : null,
      typeof doc.account_number === 'string' ? doc.account_number : null,
      typeof doc.account_name === 'string' ? doc.account_name : null,
      typeof doc.bank_name === 'string' ? doc.bank_name : null,
      pgNumStr(doc.amount_total) ?? '0',
      pgNumStr(doc.amount_net) ?? '0',
      pgNumStr(doc.percent_fee) ?? '0',
      typeof doc.status === 'string' ? doc.status : 'pending',
      typeof doc.status !== 'string' ? typeof doc.status : null,
      typeof doc.status !== 'string' && doc.status !== undefined
        ? JSON.stringify(doc.status)
        : null,
      typeof doc.method === 'string' ? doc.method : 'bank_transfer',
      typeof doc.tx_hash === 'string' ? doc.tx_hash : null,
      typeof doc.tx_hash_record === 'string' ? doc.tx_hash_record : null,
      userHex,
      userIdKind,
      userIdRaw,
      convIds,
      typeof doc.currency === 'string' ? doc.currency : 'THB',
      typeof doc.slip_file === 'string' ? doc.slip_file : null,
      typeof doc.market === 'string' ? doc.market : null,
      doc.market === null ? true : null,
      mcbIds,
      pgIso(doc.mycashback_voided_at),
      typeof doc.mycashback_void_reason === 'string'
        ? doc.mycashback_void_reason
        : null,
      parentHex,
      pgNumStr(doc.mycashback_companion_amount),
      pgNumStr(doc.rate),
      typeof doc.idempotency_key === 'string' ? doc.idempotency_key : null,
      typeof doc.idempotency_effect_hash === 'string'
        ? doc.idempotency_effect_hash
        : null,
      typeof doc.chain_record_state === 'string'
        ? doc.chain_record_state
        : null,
      typeof doc.chain_record_chain_id === 'number'
        ? String(doc.chain_record_chain_id)
        : null,
      pgIso(doc.chain_record_lease_until),
      typeof doc.chain_record_lease_owner === 'string'
        ? doc.chain_record_lease_owner
        : null,
      pgIso(doc.chain_record_confirmed_at),
      typeof doc.chain_record_broadcast_hash === 'string'
        ? doc.chain_record_broadcast_hash
        : null,
      pgIso(doc.chain_record_broadcast_at),
      typeof doc.chain_record_attempts === 'number'
        ? doc.chain_record_attempts
        : null,
      typeof doc.flagged === 'boolean' ? doc.flagged : null,
      typeof doc.flag_reason === 'string' ? doc.flag_reason : null,
      typeof doc.admin_flag_reason === 'string' ? doc.admin_flag_reason : null,
      typeof doc.flag_source === 'string' ? doc.flag_source : null,
      typeof doc.admin_flag_reason_flagged === 'boolean'
        ? doc.admin_flag_reason_flagged
        : null,
      typeof doc.rejection_reason === 'string' ? doc.rejection_reason : null,
      Array.isArray(doc.payout_correction_fields)
        ? doc.payout_correction_fields.map(String)
        : null,
      typeof doc.payout_correction_note === 'string'
        ? doc.payout_correction_note
        : null,
      pgIso(doc.payout_correction_requested_at),
      typeof doc.payout_correction_requested_by === 'string'
        ? doc.payout_correction_requested_by
        : null,
      pgIso(doc.payout_correction_expires_at),
      pgIso(doc.payout_correction_noticed_at),
      pgIso(doc.payout_correction_reminded_at),
      typeof doc.rejection_code === 'string' ? doc.rejection_code : null,
      pgIso(doc.payout_correction_corrected_at),
      typeof doc.payout_correction_previous_account_number === 'string'
        ? doc.payout_correction_previous_account_number
        : null,
      typeof doc.payout_correction_previous_account_name === 'string'
        ? doc.payout_correction_previous_account_name
        : null,
      typeof doc.payout_correction_previous_bank_name === 'string'
        ? doc.payout_correction_previous_bank_name
        : null,
      typeof doc.withdraw_mode === 'string' ? doc.withdraw_mode : null,
      typeof doc.chain === 'string' ? doc.chain : null,
      pgIso(doc.authorization_expires_at),
      typeof doc.authorization_state === 'string'
        ? doc.authorization_state
        : null,
      typeof doc.authorization_request_hash === 'string'
        ? doc.authorization_request_hash
        : null,
      typeof doc.authorization_signature === 'string'
        ? doc.authorization_signature
        : null,
      typeof doc.authorization_amount_atomic === 'string'
        ? doc.authorization_amount_atomic
        : null,
      typeof doc.authorization_conversion_hash === 'string'
        ? doc.authorization_conversion_hash
        : null,
      typeof doc.authorization_chain_id === 'number'
        ? String(doc.authorization_chain_id)
        : null,
      typeof doc.authorization_contract === 'string'
        ? doc.authorization_contract
        : null,
      typeof doc.authorization_slot_active === 'boolean'
        ? doc.authorization_slot_active
        : null,
      typeof doc.paid_by === 'string' ? doc.paid_by : null,
      pgIso(doc.paid_at),
      typeof doc.approved_by === 'string' ? doc.approved_by : null,
      pgIso(doc.approved_at),
      pgNumStr(doc.withdraw_fee_base),
      pgNumStr(doc.withdraw_fee_discount),
      pgNumStr(doc.withdraw_fee_final),
      pgNumStr(doc.gogopass_fee_waiver),
      pgIso(doc.gogopass_benefit_period_start),
      pgIso(doc.gogopass_benefit_period_end),
      typeof doc.gogopass_benefit_slot === 'number'
        ? doc.gogopass_benefit_slot
        : null,
      pgHexId(doc.coupon_id),
      typeof doc.coupon_code === 'string' ? doc.coupon_code : null,
      typeof doc.account_closure_payout === 'boolean'
        ? doc.account_closure_payout
        : null,
      pgIso(doc.returned_at),
      typeof doc.returned_by === 'string' ? doc.returned_by : null,
      typeof doc.return_reason === 'string' ? doc.return_reason : null,
      typeof doc.return_evidence_file === 'string'
        ? doc.return_evidence_file
        : null,
      pgIso(doc.return_fixed_at),
      pgIso(doc.sla_paused_at),
      typeof doc.sla_paused_bank_days === 'number'
        ? doc.sla_paused_bank_days
        : null,
      typeof doc.payout_address_differs_from_signin_wallet === 'boolean'
        ? doc.payout_address_differs_from_signin_wallet
        : null,
      typeof doc.payout_wallet_step_up_method === 'string'
        ? doc.payout_wallet_step_up_method
        : null,
      pgIso(doc.payout_wallet_cooldown_ends_at),
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
      doc.updatedAt === null ? 'null' : null,
      null,
      absentKeys.length > 0 ? absentKeys : null,
      nullKeys.length > 0 ? nullKeys : null,
      Object.keys(raw).length > 0
        ? JSON.stringify({ ...extra, __raw: raw })
        : Object.keys(extra).length > 0
          ? JSON.stringify(extra)
          : null,
    ],
  );
}

export async function replacePgWalletAdjustments(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'wallet_adjustments',
    rows,
    insertPgWalletAdjustment,
  );
}

export async function insertPgWalletAdjustment(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const pr =
    doc.partner_reversal && typeof doc.partner_reversal === 'object'
      ? (doc.partner_reversal as PgRow)
      : null;
  const prConvObjId = pgHexId(pr?.conversion_object_id);
  const prConvId =
    pr?.conversion_id !== undefined && pr.conversion_id !== null
      ? String(pr.conversion_id)
      : null;
  const prFull =
    pr !== null &&
    typeof pr.kind === 'string' &&
    prConvObjId !== null &&
    prConvId !== null &&
    typeof pr.source === 'string' &&
    typeof pr.episode === 'number' &&
    typeof pr.partner_status === 'string' &&
    typeof pr.brand === 'string';
  const extra: Record<string, unknown> = {};
  if (pr && !prFull) {
    extra.partner_reversal = pr;
  }
  const prRaw = pr && !prFull ? JSON.stringify(pr) : null;
  const co =
    doc.compensation_order && typeof doc.compensation_order === 'object'
      ? (doc.compensation_order as PgRow)
      : null;

  await pool.query(
    `INSERT INTO "${schema}".wallet_adjustments (
       id, user_id, type, amount, currency, reason, reward_kind, reference,
       compensation_order_partner, compensation_order_shop_offer_id,
       compensation_order_shop_merchant_id, compensation_order_shop_name,
       compensation_order_order_number, compensation_order_order_number_key,
       not_for_order,
       partner_reversal_kind, partner_reversal_conversion_object_id,
       partner_reversal_conversion_id, partner_reversal_source,
       partner_reversal_episode, partner_reversal_partner_status,
       partner_reversal_reason_type, partner_reversal_brand,
       partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
       partner_reversal_final,
       partner_reversal_raw,
       admin_id, admin_name, idempotency_key, idempotency_effect_hash,
       scheduled_id, pay_at, late, created_at, updated_at, extra
     ) VALUES (
       $1, $2, $3, $4::numeric, $5, $6, $7, $8,
       $9, $10::bigint, $11::bigint, $12, $13, $14, $15,
       $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26,
       $27::jsonb,
       $28, $29, $30, $31, $32, $33::timestamptz, $34, $35::timestamptz, $36::timestamptz, $37::jsonb
     )`,
    [
      id,
      pgHexId(doc.user_id) ?? '000000000000000000000000',
      typeof doc.type === 'string' ? doc.type : 'credit',
      pgNumStr(doc.amount) ?? '0',
      typeof doc.currency === 'string' ? doc.currency : null,
      typeof doc.reason === 'string' ? doc.reason : '',
      typeof doc.reward_kind === 'string' ? doc.reward_kind : null,
      typeof doc.reference === 'string' ? doc.reference : null,
      typeof co?.partner === 'string' ? co.partner : null,
      typeof co?.shop_offer_id === 'number' ? String(co.shop_offer_id) : null,
      typeof co?.shop_merchant_id === 'number'
        ? String(co.shop_merchant_id)
        : null,
      typeof co?.shop_name === 'string' ? co.shop_name : null,
      typeof co?.order_number === 'string' ? co.order_number : null,
      typeof co?.order_number_key === 'string' ? co.order_number_key : null,
      typeof doc.not_for_order === 'boolean' ? doc.not_for_order : null,
      prFull && typeof pr?.kind === 'string' ? pr.kind : null,
      prFull ? prConvObjId : null,
      prFull ? prConvId : null,
      prFull && typeof pr?.source === 'string' ? pr.source : null,
      prFull && typeof pr?.episode === 'number' ? pr.episode : null,
      prFull && typeof pr?.partner_status === 'string'
        ? pr.partner_status
        : null,
      prFull && typeof pr?.reason_type === 'string' ? pr.reason_type : null,
      prFull && typeof pr?.brand === 'string' ? pr.brand : null,
      prFull && typeof pr?.subject === 'string' ? pr.subject : null,
      prFull ? pgHexId(pr?.bonus_conversion_object_id) : null,
      prFull && typeof pr?.final === 'boolean' ? pr.final : null,
      prRaw,
      typeof doc.admin_id === 'string' ? doc.admin_id : 'system',
      typeof doc.admin_name === 'string' ? doc.admin_name : 'System',
      typeof doc.idempotency_key === 'string'
        ? doc.idempotency_key
        : `key-${id}`,
      typeof doc.idempotency_effect_hash === 'string'
        ? doc.idempotency_effect_hash
        : 'hash',
      pgHexId(doc.scheduled_id),
      pgIso(doc.pay_at),
      typeof doc.late === 'boolean' ? doc.late : null,
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function replacePgWithdrawMethods(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'withdraw_methods',
    rows,
    insertPgWithdrawMethod,
  );
}

async function insertPgWithdrawMethod(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const { absentKeys, nullKeys } = presenceMarkers(doc, [
    'is_default',
    'needs_update_at',
    'needs_update_reason',
    'createdAt',
    'updatedAt',
  ]);
  const extra: Record<string, unknown> = {};
  if (typeof doc.__v === 'number') extra.__v = doc.__v;
  await pool.query(
    `INSERT INTO "${schema}".withdraw_methods (
       id, account_no, account_name, bank_name, bank_code, is_default,
       user_id, user_id_kind, needs_update_at, needs_update_reason,
       created_at, updated_at, stored_absent_keys, stored_null_keys, extra
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9::timestamptz, $10,
       $11::timestamptz, $12::timestamptz, $13::text[], $14::text[], $15::jsonb
     )`,
    [
      id,
      typeof doc.account_no === 'string' ? doc.account_no : '',
      typeof doc.account_name === 'string' ? doc.account_name : '',
      typeof doc.bank_name === 'string' ? doc.bank_name : '',
      typeof doc.bank_code === 'string' ? doc.bank_code : '',
      typeof doc.is_default === 'boolean' ? doc.is_default : null,
      pgHexId(doc.user_id) ?? '000000000000000000000000',
      doc.user_id instanceof Types.ObjectId ? 'objectid' : 'text',
      pgIso(doc.needs_update_at),
      typeof doc.needs_update_reason === 'string'
        ? doc.needs_update_reason
        : null,
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
      absentKeys.length > 0 ? absentKeys : null,
      nullKeys.length > 0 ? nullKeys : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function replacePgUserMyCashbacks(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await truncatePgTables(pool, schema, [
    'user_mycashback_balances',
    'user_mycashbacks',
  ]);
  for (const row of rows) {
    await insertPgUserMyCashback(pool, schema, row);
  }
}

async function insertPgUserMyCashback(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const hasBalance =
    Object.prototype.hasOwnProperty.call(doc, 'balance') &&
    Array.isArray(doc.balance);
  const hasBanned = Object.prototype.hasOwnProperty.call(doc, 'banned');
  await pool.query(
    `INSERT INTO "${schema}".user_mycashbacks (
       id, buyer_id, buyer_token, phone_number, email, publisher_id,
       balance_stored, binded, first_name, last_name,
       banned, banned_stored, banned_note,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10,
       $11, $12, $13,
       $14::timestamptz, $15::timestamptz
     )`,
    [
      id,
      typeof doc.buyerId === 'string' && doc.buyerId.length > 0
        ? doc.buyerId
        : `tmn.${id}`,
      typeof doc.buyerToken === 'string' ? doc.buyerToken : null,
      typeof doc.phoneNumber === 'string'
        ? doc.phoneNumber
        : typeof doc.phone_number === 'string'
          ? doc.phone_number
          : null,
      typeof doc.email === 'string' ? doc.email : null,
      pgHexId(doc.publisherId),
      hasBalance,
      typeof doc.binded === 'boolean' ? doc.binded : null,
      typeof doc.firstName === 'string'
        ? doc.firstName
        : typeof doc.first_name === 'string'
          ? doc.first_name
          : null,
      typeof doc.lastName === 'string'
        ? doc.lastName
        : typeof doc.last_name === 'string'
          ? doc.last_name
          : null,
      typeof doc.banned === 'boolean' ? doc.banned : null,
      hasBanned,
      typeof doc.banned_note === 'string' ? doc.banned_note : null,
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
    ],
  );
  if (hasBalance) {
    const entries = doc.balance as PgRow[];
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx] ?? {};
      await pool.query(
        `INSERT INTO "${schema}".user_mycashback_balances (
           user_mycashback_id, balance_stored, array_index, entry_id,
           amount, currency, last_updated, created_at, updated_at
         ) VALUES ($1, true, $2, $3, $4::numeric, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz)`,
        [
          id,
          idx,
          pgHexId(e._id),
          pgNumStr(e.amount),
          typeof e.currency === 'string' ? e.currency : null,
          pgIso(e.lastUpdated),
          pgIso(e.createdAt),
          pgIso(e.updatedAt),
        ],
      );
    }
  }
}

export async function replacePgMemberships(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(pool, schema, 'memberships', rows, insertPgMembership);
}

async function insertPgMembership(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const { nullKeys } = presenceMarkers(doc, [
    'end_date',
    'original_purchase_at',
    'provider_store',
    'will_renew',
    'benefits_terminated_at',
  ]);
  await pool.query(
    `INSERT INTO "${schema}".memberships (
       id, user_id, tier_id, tier_assignment_started_at,
       status, start_date, end_date, cancelled_at, cancellation_reason,
       source, provider_app_user_id, provider_entitlement_id, provider_product_id,
       provider_store, provider_environment, provider_status, will_renew,
       original_purchase_at, last_verified_at, provider_observed_at,
       benefits_terminated_at, provider_entitlement_periods,
       created_at, updated_at, stored_null_keys
     ) VALUES (
       $1, $2, $3, $4::timestamptz,
       $5, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9,
       $10, $11, $12, $13,
       $14, $15, $16, $17,
       $18::timestamptz, $19::timestamptz, $20::timestamptz,
       $21::timestamptz, $22::jsonb,
       $23::timestamptz, $24::timestamptz, $25::text[]
     )`,
    [
      id,
      pgHexId(doc.user_id),
      pgHexId(doc.tier_id),
      pgIso(doc.tier_assignment_started_at),
      typeof doc.status === 'string' ? doc.status : null,
      pgIso(doc.start_date),
      pgIso(doc.end_date),
      pgIso(doc.cancelled_at),
      typeof doc.cancellation_reason === 'string'
        ? doc.cancellation_reason
        : null,
      typeof doc.source === 'string' ? doc.source : null,
      typeof doc.provider_app_user_id === 'string'
        ? doc.provider_app_user_id
        : null,
      typeof doc.provider_entitlement_id === 'string'
        ? doc.provider_entitlement_id
        : null,
      typeof doc.provider_product_id === 'string'
        ? doc.provider_product_id
        : null,
      typeof doc.provider_store === 'string' ? doc.provider_store : null,
      typeof doc.provider_environment === 'string'
        ? doc.provider_environment
        : null,
      typeof doc.provider_status === 'string' ? doc.provider_status : null,
      typeof doc.will_renew === 'boolean' ? doc.will_renew : null,
      pgIso(doc.original_purchase_at),
      pgIso(doc.last_verified_at),
      pgIso(doc.provider_observed_at),
      pgIso(doc.benefits_terminated_at),
      Array.isArray(doc.provider_entitlement_periods)
        ? JSON.stringify(doc.provider_entitlement_periods)
        : null,
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
      nullKeys.length > 0 ? nullKeys : null,
    ],
  );
}

export async function replacePgGoGoPassRedemptions(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'gogopass_benefit_redemptions',
    rows,
    insertPgGoGoPassRedemption,
  );
}

export async function insertPgGoGoPassRedemption(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".gogopass_benefit_redemptions (
       id, user_id, membership_id, withdraw_id, benefit_key,
       period_start, period_end, slot,
       base_fee, discount_amount, final_fee, policy_version,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::timestamptz, $7::timestamptz, $8,
       $9::numeric, $10::numeric, $11::numeric, $12,
       $13::timestamptz, $14::timestamptz
     )`,
    [
      id,
      pgHexId(doc.user_id) ?? '000000000000000000000000',
      pgHexId(doc.membership_id) ?? '000000000000000000000000',
      pgHexId(doc.withdraw_id) ?? '000000000000000000000000',
      typeof doc.benefit_key === 'string'
        ? doc.benefit_key
        : 'withdraw_fee_waiver',
      pgIso(doc.period_start) ?? '2099-11-01T00:00:00.000Z',
      pgIso(doc.period_end) ?? '2099-12-01T00:00:00.000Z',
      typeof doc.slot === 'number' ? doc.slot : 1,
      pgNumStr(doc.base_fee) ?? '0',
      pgNumStr(doc.discount_amount) ?? '0',
      pgNumStr(doc.final_fee) ?? '0',
      typeof doc.policy_version === 'string' ? doc.policy_version : 'v1',
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
    ],
  );
}

export async function replacePgFeeCoupons(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'withdraw_fee_coupons',
    rows,
    insertPgFeeCoupon,
  );
}

async function insertPgFeeCoupon(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".withdraw_fee_coupons (
       id, code, name, description, discount_mode, discount_value, currency,
       start_at, end_at, disabled, quantity, quantity_used, unlimited_quantity,
       usage_per_user, applies_to, min_withdraw_amount, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6::numeric, $7,
       $8::timestamptz, $9::timestamptz, $10, $11, $12, $13,
       $14, $15::text[], $16::numeric, $17::timestamptz, $18::timestamptz
     )`,
    [
      id,
      typeof doc.code === 'string' ? doc.code : '',
      typeof doc.name === 'string' ? doc.name : '',
      typeof doc.description === 'string' ? doc.description : null,
      typeof doc.discount_mode === 'string' ? doc.discount_mode : 'fixed',
      pgNumStr(doc.discount_value) ?? '0',
      typeof doc.currency === 'string' ? doc.currency : 'THB',
      pgIso(doc.start_at) ?? '2099-01-01T00:00:00.000Z',
      pgIso(doc.end_at) ?? '2100-01-01T00:00:00.000Z',
      typeof doc.disabled === 'boolean' ? doc.disabled : null,
      typeof doc.quantity === 'number' ? doc.quantity : null,
      typeof doc.quantity_used === 'number' ? doc.quantity_used : 0,
      typeof doc.unlimited_quantity === 'boolean'
        ? doc.unlimited_quantity
        : null,
      typeof doc.usage_per_user === 'number' ? doc.usage_per_user : 1,
      Array.isArray(doc.applies_to) ? doc.applies_to.map(String) : null,
      pgNumStr(doc.min_withdraw_amount),
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
    ],
  );
}

export async function replacePgFeeCouponRedemptions(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'withdraw_fee_coupon_redemptions',
    rows,
    insertPgFeeCouponRedemption,
  );
}

async function insertPgFeeCouponRedemption(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".withdraw_fee_coupon_redemptions (
       id, coupon_id, user_id, withdraw_id, code_snapshot,
       base_fee, discount_amount, final_fee, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::numeric, $7::numeric, $8::numeric, $9::timestamptz, $10::timestamptz
     )`,
    [
      id,
      pgHexId(doc.coupon_id) ?? '000000000000000000000000',
      pgHexId(doc.user_id) ?? '000000000000000000000000',
      pgHexId(doc.withdraw_id) ?? '000000000000000000000000',
      typeof doc.code_snapshot === 'string' ? doc.code_snapshot : '',
      pgNumStr(doc.base_fee) ?? '0',
      pgNumStr(doc.discount_amount) ?? '0',
      pgNumStr(doc.final_fee) ?? '0',
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
    ],
  );
}

export async function replacePgMarketAvailability(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'market_availability',
    rows,
    async (p, s, doc) => {
      const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
      await p.query(
        `INSERT INTO "${s}".market_availability (
           id, market, launched, withdrawals_enabled, hold_reason, updated_at, updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7)`,
        [
          id,
          typeof doc.market === 'string' ? doc.market : 'TH',
          typeof doc.launched === 'boolean' ? doc.launched : null,
          typeof doc.withdrawals_enabled === 'boolean'
            ? doc.withdrawals_enabled
            : null,
          typeof doc.hold_reason === 'string' ? doc.hold_reason : null,
          pgIso(doc.updatedAt ?? doc.updated_at) ?? '2099-11-15T05:00:00.000Z',
          typeof doc.updated_by === 'string' ? doc.updated_by : 'recorded-test',
        ],
      );
    },
  );
}

export async function replacePgSchedulerLocks(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'scheduler_locks',
    rows,
    async (p, s, doc) => {
      await p.query(
        `INSERT INTO "${s}".scheduler_locks (
         id, owner_token, counter, expires_at, incarnation, fenced_writes
       ) VALUES ($1, $2, $3, $4::timestamptz, $5, $6)`,
        [
          String(doc._id ?? 'lock'),
          String(doc.owner_token ?? 'owner'),
          typeof doc.counter === 'number' ? doc.counter : 1,
          pgIso(doc.expires_at) ?? '2099-11-15T06:00:00.000Z',
          typeof doc.incarnation === 'string' ? doc.incarnation : null,
          typeof doc.fenced_writes === 'number' ? doc.fenced_writes : 0,
        ],
      );
    },
  );
}

export async function replacePgOffers(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(pool, schema, 'offers', rows, insertPgWithdrawOffer);
}

function stringHashId(text: string): string {
  let h = 1;
  for (let i = 0; i < text.length; i++) {
    h = (h * 131 + text.charCodeAt(i)) % 1_000_000_000;
  }
  return String(-Math.max(1, h));
}

async function insertPgWithdrawOffer(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const isIntOfferId =
    typeof doc.offer_id === 'number' && Number.isInteger(doc.offer_id);
  const offerIdNum = isIntOfferId
    ? String(doc.offer_id)
    : doc.offer_id !== undefined
      ? stringHashId(String(doc.offer_id))
      : null;
  const offerIdRaw =
    !isIntOfferId && doc.offer_id !== undefined
      ? JSON.stringify(doc.offer_id)
      : null;
  const { nullKeys } = presenceMarkers(doc, [
    'offer_id',
    'source',
    'max_cap',
    'upsize_max_cap',
    'upsize_start_date',
    'upsize_end_date',
    'upsize_start_time',
    'upsize_end_time',
  ]);
  const extra: Record<string, unknown> = {};
  if (typeof doc.logo_desktop === 'string')
    extra.logo_desktop = doc.logo_desktop;
  if (typeof doc.logo_mobile === 'string') extra.logo_mobile = doc.logo_mobile;
  if (typeof doc.logo_circle === 'string') extra.logo_circle = doc.logo_circle;

  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, offer_id_raw, merchant_id, source, offer_name, status,
       max_cap, upsize_max_cap, upsize_start_date, upsize_end_date,
       upsize_start_time, upsize_end_time,
       logo_desktop, logo_mobile, logo_circle,
       stored_null_keys, extra
     ) VALUES (
       $1, $2::bigint, $3::jsonb, $4::bigint, $5, $6, $7,
       $8::numeric, $9::numeric, $10, $11,
       $12, $13,
       $14, $15, $16,
       $17::text[], $18::jsonb
     )`,
    [
      id,
      offerIdNum,
      offerIdRaw,
      typeof doc.merchant_id === 'number' ? String(doc.merchant_id) : null,
      typeof doc.source === 'string' ? doc.source : null,
      typeof doc.offer_name === 'string' ? doc.offer_name : null,
      typeof doc.status === 'string' ? doc.status : null,
      pgNumStr(doc.max_cap),
      pgNumStr(doc.upsize_max_cap),
      typeof doc.upsize_start_date === 'string' ? doc.upsize_start_date : null,
      typeof doc.upsize_end_date === 'string' ? doc.upsize_end_date : null,
      typeof doc.upsize_start_time === 'string' ? doc.upsize_start_time : null,
      typeof doc.upsize_end_time === 'string' ? doc.upsize_end_time : null,
      typeof doc.logo_desktop === 'string' ? doc.logo_desktop : null,
      typeof doc.logo_mobile === 'string' ? doc.logo_mobile : null,
      typeof doc.logo_circle === 'string' ? doc.logo_circle : null,
      nullKeys.length > 0 ? nullKeys : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function replacePgQuests(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(pool, schema, 'quests', rows, insertPgWithdrawQuest);
}

async function insertPgWithdrawQuest(
  pool: Pool,
  schema: string,
  doc: PgRow,
): Promise<void> {
  const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
  const known = new Set([
    '_id',
    'name',
    'title',
    'reward_model',
    'quest_type',
    'status',
    'start_date',
    'end_date',
    'reward_status',
    'reward_distribution_mode',
    'reward_distribution_delay_days',
    'reward_distribution_scheduled_at',
    'legacy_payout_reconciliation_status',
    'legacy_payout_reconciliation_version',
    'legacy_payout_config_checksum',
    'legacy_rank_payout_completed_at',
    'rewards',
    'tasks',
    'createdAt',
    'updatedAt',
  ]);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!known.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  const startIso = pgIso(doc.start_date);
  const endIso = pgIso(doc.end_date);
  const ps =
    doc.provisional_scoring && typeof doc.provisional_scoring === 'object'
      ? (doc.provisional_scoring as PgRow)
      : null;

  await pool.query(
    `INSERT INTO "${schema}".quests (
       id, name, title, reward_model, quest_type, status,
       start_date, start_date_kind, end_date, end_date_kind,
       reward_status, reward_distribution_mode, reward_distribution_delay_days,
       reward_distribution_scheduled_at,
       legacy_payout_reconciliation_status, legacy_payout_reconciliation_version,
       legacy_payout_config_checksum, legacy_rank_payout_completed_at,
       rewards, tasks,
       provisional_scoring_policy, provisional_scoring_state,
       provisional_scoring_projection_version,
       provisional_scoring_window_start_at,
       provisional_scoring_window_end_exclusive_at,
       provisional_scoring_arrival_grace_end_at,
       provisional_scoring_frozen_at,
       extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7::timestamptz, $8, $9::timestamptz, $10,
       $11, $12, $13,
       $14::timestamptz,
       $15, $16,
       $17, $18::timestamptz,
       $19::jsonb, $20::jsonb,
       $21, $22, $23,
       $24::timestamptz, $25::timestamptz, $26::timestamptz, $27::timestamptz,
       $28::jsonb, $29::timestamptz, $30::timestamptz
     )`,
    [
      id,
      typeof doc.name === 'string' ? doc.name : null,
      typeof doc.title === 'string' ? doc.title : null,
      typeof doc.reward_model === 'string' ? doc.reward_model : null,
      typeof doc.quest_type === 'string' ? doc.quest_type : null,
      typeof doc.status === 'string' ? doc.status : null,
      startIso,
      startIso ? 'date' : null,
      endIso,
      endIso ? 'date' : null,
      typeof doc.reward_status === 'boolean' ? doc.reward_status : null,
      typeof doc.reward_distribution_mode === 'string'
        ? doc.reward_distribution_mode
        : null,
      typeof doc.reward_distribution_delay_days === 'number'
        ? doc.reward_distribution_delay_days
        : null,
      pgIso(doc.reward_distribution_scheduled_at),
      typeof doc.legacy_payout_reconciliation_status === 'string'
        ? doc.legacy_payout_reconciliation_status
        : null,
      typeof doc.legacy_payout_reconciliation_version === 'number'
        ? doc.legacy_payout_reconciliation_version
        : null,
      typeof doc.legacy_payout_config_checksum === 'string'
        ? doc.legacy_payout_config_checksum
        : null,
      pgIso(doc.legacy_rank_payout_completed_at),
      doc.rewards !== undefined ? JSON.stringify(doc.rewards) : null,
      doc.tasks !== undefined ? JSON.stringify(doc.tasks) : null,
      typeof ps?.policy === 'string' ? ps.policy : null,
      typeof ps?.state === 'string' ? ps.state : null,
      typeof ps?.projection_version === 'number' ? ps.projection_version : null,
      pgIso(ps?.window_start_at),
      pgIso(ps?.window_end_exclusive_at),
      pgIso(ps?.arrival_grace_end_at),
      pgIso(ps?.frozen_at),
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      pgIso(doc.createdAt),
      pgIso(doc.updatedAt),
    ],
  );
}

export async function replacePgLegacyRewardManifests(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'legacy_reward_manifests',
    rows,
    async (p, s, doc) => {
      const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
      await p.query(
        `INSERT INTO "${s}".legacy_reward_manifests (
           id, manifest_key, quest_id, reward_type, reconciliation_version,
           status, recipients, manifest_hash, quest_config_checksum,
           completed_at, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7::jsonb, $8, $9,
           $10::timestamptz, $11::timestamptz, $12::timestamptz
         )`,
        [
          id,
          String(doc.manifest_key ?? ''),
          pgHexId(doc.quest_id) ?? '000000000000000000000000',
          String(doc.reward_type ?? 'rank'),
          typeof doc.reconciliation_version === 'number'
            ? doc.reconciliation_version
            : 1,
          String(doc.status ?? 'ready'),
          JSON.stringify(Array.isArray(doc.recipients) ? doc.recipients : []),
          String(doc.manifest_hash ?? ''),
          String(doc.quest_config_checksum ?? ''),
          pgIso(doc.completed_at),
          pgIso(doc.createdAt),
          pgIso(doc.updatedAt),
        ],
      );
    },
  );
}

export async function replacePgRewardKeyRefusals(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'reward_key_refusals',
    rows,
    async (p, s, doc) => {
      const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
      await p.query(
        `INSERT INTO "${s}".reward_key_refusals (
           id, idempotency_key, user_id, actor_id, actor_label,
           code, source, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)`,
        [
          id,
          String(doc.idempotency_key ?? ''),
          pgHexId(doc.user_id) ?? '000000000000000000000000',
          String(doc.actor_id ?? ''),
          String(doc.actor_label ?? ''),
          String(doc.code ?? ''),
          String(doc.source ?? 'single'),
          pgIso(doc.createdAt) ?? '2099-11-10T05:00:00.000Z',
        ],
      );
    },
  );
}

export async function replacePgRewardKeyReleases(
  pool: Pool,
  schema: string,
  rows: readonly PgRow[],
): Promise<void> {
  await replacePgTable(
    pool,
    schema,
    'reward_key_releases',
    rows,
    async (p, s, doc) => {
      const id = pgHexId(doc._id) ?? new Types.ObjectId().toHexString();
      await p.query(
        `INSERT INTO "${s}".reward_key_releases (
           id, idempotency_key, user_id, refusal_code, asked_by_id,
           asked_by, released_by_id, released_by, reason,
           released_at, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10::timestamptz, $11::timestamptz, $12::timestamptz
         )`,
        [
          id,
          String(doc.idempotency_key ?? ''),
          pgHexId(doc.user_id) ?? '000000000000000000000000',
          String(doc.refusal_code ?? ''),
          String(doc.asked_by_id ?? ''),
          String(doc.asked_by ?? ''),
          String(doc.released_by_id ?? ''),
          String(doc.released_by ?? ''),
          String(doc.reason ?? ''),
          pgIso(doc.released_at) ?? '2099-11-10T05:00:00.000Z',
          pgIso(doc.createdAt),
          pgIso(doc.updatedAt),
        ],
      );
    },
  );
}

export function createPgTestDb(pool: Pool): {
  db: PgQueryExecutor;
  tx: DirectPgTransactionAdapter;
} {
  return {
    db: toPgExecutor(pool),
    tx: new DirectPgTransactionAdapter(pool),
  };
}
