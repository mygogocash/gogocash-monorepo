import { Types, type ClientSession, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';
import {
  approvedConversionStatusMongoMatch,
  RELEASABLE_QUARANTINE_REASONS,
} from 'src/common/conversion-status';
import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  wrapPgPool,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { MANUAL_OFFER_ACTIVATION_SOURCE } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  encodeConversionInsertColumns,
  rawDbRowToStored,
} from 'src/quest-task-engine/conversion-lifecycle.postgres.adapter';
import {
  newObjectIdHex,
  parseUtcDate,
  toObjectId,
  toObjectIdHex,
  utcDateBind,
  utcDateOrNullBind,
  utcIsoSelect,
} from 'src/quest-task-engine/quest-task-engine.postgres.helpers';
import type { User } from 'src/user/schemas/user.schema';
import type { BrandTermsVersionReader } from 'src/withdraw/brand-terms-versions';
import {
  type CashbackLockStage,
  lockConfirmedCashbackAndLog,
} from 'src/withdraw/cashback-lock';
import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  type OfferMaxCapReader,
} from 'src/withdraw/conversion-offer-identity.util';
import type {
  ConversionTermsStorePort,
  FeeStructureRow,
  MemberRateOfferRow,
  StoredConversionAddress,
  TermsStampRow,
  TermsStampSnapshot,
  UpsizeStampRow,
  UpsizeStampSnapshot,
} from 'src/withdraw/conversion-terms-store.port';
import {
  applyPartnerReversal,
  type PartnerReversalVerdict,
} from 'src/withdraw/partner-reversal-line';
import {
  PURCHASE_TERMS_SNAPSHOT_FIELDS,
  stampPurchaseTermsSnapshot,
  type PurchaseTermsOutcome,
} from 'src/withdraw/purchase-terms-snapshot';
import { UPSIZE_MAX_CAP_FIELDS } from 'src/withdraw/upsize-max-cap';
import {
  stampUpsizeMaxCapSnapshot,
  type UpsizeSnapshotOutcome,
} from 'src/withdraw/upsize-max-cap-snapshot';
import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import { CLAIM_ATTACH_RAW_FIELDS } from './claim-attach-unattributed';
import {
  type CashbackLockLogger,
  type CatalogueIdentity,
  type CatalogueMerchant,
  ConversionIngestPort,
  type FirstMint,
  type HoldKeepNoteWrite,
  type HoldKeepWrite,
  type MintIdentity,
  type MintNetwork,
  type OrderCompensation,
  type PartnerReversalNotice,
  type ProviderShopOutcome,
  RELEASE_RECORD_FIELDS,
  type ReleaseRefusalStamp,
  type StoredActivationRow,
  type StoredConversionRow,
} from './conversion-ingest.port';
import {
  HOLD_KEEP_FIELD,
  NOT_KEPT_FILTER,
  type HoldKeepNoteChange,
  type HoldKeepRecord,
} from './hold-keep-record';
import { HOLD_RELEASE_FIELD } from './hold-release-receipt';
import {
  PROVIDER_SHOP_FIELDS,
  providerShopFieldsOf,
} from './involve-shopee-shop';
import {
  CAP_CURRENCY_HOLD_FIELD,
  PROGRAMME_HOLD_FIELD,
  QUARANTINE_STATUS,
} from './postback-attribution';

type Row = Record<string, unknown>;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

const PREDECESSOR_PATHS: readonly string[] = [
  'conversion_status',
  'flag_reason',
  'user_id',
  'aff_sub1',
  HOLD_RELEASE_FIELD,
  HOLD_KEEP_FIELD,
  'raw.hold_kept_at',
  PROGRAMME_HOLD_FIELD,
  CAP_CURRENCY_HOLD_FIELD,
  ...RELEASE_RECORD_FIELDS.map((field) => `raw.${field}`),
  'raw.compensation_adjustment_id',
  'raw.compensated_at',
  ...ORDER_NUMBER_KEY_FIELDS,
];

const PINNED_FX_PATHS: readonly string[] = [
  'ingest_fx_rate',
  'original_currency',
  'ingest_fx_pending',
  'flagged',
  'flag_reason',
  'payout',
  'sale_amount',
  'base_payout',
  'bonus_payout',
];

const MANUAL_ATTRIBUTION_PATHS: readonly string[] = [
  'offer_id',
  'merchant_id',
  'user_id',
  'aff_sub1',
  'activation_event_id',
  'attribution_source',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
];

const CLAIM_ATTACH_PATHS: readonly string[] = [
  'attribution_source',
  'user_id',
  ...CLAIM_ATTACH_RAW_FIELDS.map((field) => `raw.${field}`),
];

const UPSIZE_ROW_PATHS: readonly string[] = [
  ...CONVERSION_CAP_IDENTITY_FIELDS,
  'upsize_snapshot_at',
];

const TERMS_ROW_PATHS: readonly string[] = [
  'createdAt',
  'offer_name',
  'quest_synthetic_reward',
  'catalog_currency',
  'catalog_policy_version',
  'original_currency',
  'currency',
  ...CONVERSION_CAP_IDENTITY_FIELDS,
  ...PURCHASE_TERMS_SNAPSHOT_FIELDS,
];

const LOCK_READ_PATHS: readonly string[] = [
  'conversion_status',
  'source',
  'offer_name',
  'quest_synthetic_reward',
  'datetime_conversion',
  'partner_status',
  'partner_paid_at',
  'partner_approved_at',
  'partner_reversal_open_at',
  'ingest_fx_pending',
  'payout',
  'terms_fee_percent',
  'terms_max_cap',
  'locked_cashback',
];

function tryHex(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const raw = (value as { toHexString: () => unknown }).toHexString();
    if (typeof raw === 'string' && OBJECT_ID_HEX.test(raw)) {
      return raw.toLowerCase();
    }
  }
  return null;
}

const CONVERSION_DATE_COLUMNS = [
  'tap_occurred_at',
  'partner_paid_at',
  'partner_approved_at',
  'partner_reversal_open_at',
  'datetime_conversion',
  'upsize_snapshot_at',
  'terms_snapshot_at',
  'locked_at',
  'ingest_fx_at',
  'programme_cashback_held_at',
  'cap_currency_held_at',
  'lifecycle_occurred_at',
  'referral_bonus_settled_at',
  'referral_bonus_slot_freed_at',
  'referral_bonus_reversal_open_at',
  'referral_bonus_reversal_final_at',
  'referral_bonus_dispatch_settled_at',
  'referral_bonus_dispatch_next_attempt_at',
  'legacy_point_reconciled_at',
  'legacy_point_completed_at',
  'legacy_point_reversed_at',
  'purchase_points_held_at',
  'created_at',
  'updated_at',
] as const;

const CONVERSION_NUMERIC_COLUMNS = [
  'conversion_id',
  'offer_id',
  'catalog_offer_id',
  'catalog_max_cap',
  'merchant_id',
  'upsize_max_cap_snapshot',
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  'locked_cashback',
  'locked_payout',
  'sale_amount',
  'payout',
  'base_payout',
  'bonus_payout',
  'original_sale_amount',
  'original_payout',
  'original_base_payout',
  'original_bonus_payout',
  'ingest_fx_rate',
  'lifecycle_transition_version',
  'referral_bonus_source_conversion_id',
  'referral_bonus_dispatch_percent',
  'legacy_point_amount',
] as const;

const CONVERSION_PLAIN_COLUMNS = [
  'id',
  'provider_conversion_id',
  'provider_account',
  'catalog_offer_source',
  'catalog_currency',
  'catalog_policy_version',
  'offer_name',
  'market',
  'source',
  'network_account',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'tap_id',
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
  PROVIDER_SHOP_FIELDS[0],
  PROVIDER_SHOP_FIELDS[1],
  PROVIDER_SHOP_FIELDS[2],
  'conversion_status',
  'partner_status',
  'partner_reversal_count',
  'upsize_window_matched',
  'affiliate_remarks',
  'rejection_reason_type',
  'currency',
  'original_currency',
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
  'lifecycle_transition_id',
  'lifecycle_ordering_key',
  'lifecycle_payload_hash',
  'quest_synthetic_reward',
  'reward_idempotency_key',
  'reward_idempotency_effect_hash',
  'reward_idempotency_actor_id',
  'admin_manual_effect_hash',
  'quest_payout_key',
  'referral_bonus_payout_key',
  'referral_bonus_void_reason',
  'referral_bonus_reversal_count',
  'referral_bonus_dispatch_status',
  'referral_bonus_dispatch_outcome',
  'referral_bonus_dispatch_attempts',
  'referral_bonus_dispatch_last_error',
  'legacy_point_reconciliation_status',
  'legacy_point_reconciliation_version',
  'legacy_point_payout_key',
  'legacy_point_reversal_key',
  'legacy_point_balance_only',
  'purchase_points_hold_reason',
  'version',
  'stored_null_keys',
  'user_id_kind',
  'user_id_raw',
  'tap_id_raw',
  'offer_id_raw',
  'conversion_id_kind',
  'conversion_id_raw',
  'datetime_conversion_kind',
  'datetime_conversion_raw',
  'payout_kind',
  'payout_raw',
  'locked_cashback_kind',
  'locked_cashback_raw',
  'merchant_id_raw',
  'add_point_raw',
  'sale_amount_kind',
  'sale_amount_raw',
  'conversion_status_raw',
  'created_at_kind',
  'created_at_raw',
  'stored_absent_keys',
  'legacy_point_amount_is_null',
  'raw_key_order',
  'extra',
  'activation_event_id_kind',
  'activation_event_id_raw',
  'id_kind',
  'source_kind',
  'upsize_window_matched_is_null',
  'terms_fee_percent_is_null',
  'flagged_kind',
  'flagged_raw',
  'flag_source_kind',
  'flag_source_raw',
  'flag_reason_kind',
  'flag_reason_raw',
  'referral_bonus_payout_key_kind',
  'referral_bonus_payout_key_raw',
  'referral_bonus_source_conversion_id_kind',
  'referral_bonus_source_conversion_id_raw',
  'updated_at_kind',
  'updated_at_raw',
  'referral_bonus_dispatch_status_kind',
  'referral_bonus_dispatch_status_raw',
] as const;

function conversionSelectColumns(): PgSqlFragment {
  return pgJoin(
    [
      ...CONVERSION_PLAIN_COLUMNS.map((c) => pgSql`${pgRaw(c)}`),
      ...CONVERSION_NUMERIC_COLUMNS.map(
        (c) => pgSql`${pgRaw(c)}::text AS ${pgRaw(c)}`,
      ),
      ...CONVERSION_DATE_COLUMNS.map((c) => utcIsoSelect(c, c)),
    ],
    ', ',
  );
}

function decodeConversion(raw: Row): Row {
  const stored = rawDbRowToStored(raw);
  const extraObj =
    raw.extra && typeof raw.extra === 'object' ? (raw.extra as Row) : null;
  const reviveFieldAt = (obj: unknown, reviveTopAt: boolean) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    const rec = obj as Row;
    if (reviveTopAt && typeof rec.at === 'string') {
      const d = new Date(rec.at);
      if (Number.isFinite(d.getTime())) rec.at = d;
    }
    if (rec.note_change && typeof rec.note_change === 'object') {
      const nc = rec.note_change as Row;
      if (typeof nc.at === 'string') {
        const d = new Date(nc.at);
        if (Number.isFinite(d.getTime())) nc.at = d;
      }
    }
  };
  reviveFieldAt(stored.hold_keep, !extraObj?.__pg_hold_keep_at_is_string);
  reviveFieldAt(stored.hold_release, true);
  delete stored.__pg_hold_keep_at_is_string;
  return stored;
}

/**
 * Projects `paths` (including `raw.*`) matching MongoDB `.select()` semantics:
 * always includes `_id`, includes `head` as `{}` when `stored[head]` is an
 * object whose selected members are absent, and omits `head` when absent on `stored`.
 */
function selectPaths(stored: Row, paths: readonly string[]): Row {
  const out: Row = { _id: stored._id };
  for (const path of paths) {
    const dot = path.indexOf('.');
    if (dot < 0) {
      if (path in stored) out[path] = stored[path];
      continue;
    }
    const head = path.slice(0, dot);
    const member = path.slice(dot + 1);
    const nested = stored[head];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const target = ((out[head] as Row | undefined) ??= {});
      if (member in (nested as Row)) {
        target[member] = (nested as Row)[member];
      }
    }
  }
  return out;
}

function encodeJsonValue(v: unknown): unknown {
  if (v instanceof Types.ObjectId) {
    return { __type: 'ObjectId', hex: v.toHexString() };
  }
  if (v instanceof Date) {
    return { __type: 'Date', iso: v.toISOString() };
  }
  if (Array.isArray(v)) return v.map(encodeJsonValue);
  if (v && typeof v === 'object') {
    const out: Row = {};
    for (const [k, val] of Object.entries(v as Row)) {
      if (val !== undefined) out[k] = encodeJsonValue(val);
    }
    return out;
  }
  return v;
}

function decodeJsonValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decodeJsonValue);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const obj = v as Row;
    if (obj.__type === 'ObjectId' && typeof obj.hex === 'string') {
      return toObjectId(obj.hex);
    }
    if (obj.__type === 'Date' && typeof obj.iso === 'string') {
      return new Date(obj.iso);
    }
    const out: Row = {};
    for (const [k, val] of Object.entries(obj)) {
      out[k] = decodeJsonValue(val);
    }
    return out;
  }
  return v;
}

function sameScalar(a: unknown, b: unknown): boolean {
  const ah = tryHex(a);
  const bh = tryHex(b);
  if (ah && bh) return ah === bh;
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  return a === b;
}

export function matchesMongoFilter(row: Row, filter: unknown): boolean {
  if (!filter || typeof filter !== 'object') return true;
  for (const [key, expected] of Object.entries(filter as Row)) {
    if (key === '$or') {
      if (!(expected as unknown[]).some((b) => matchesMongoFilter(row, b))) {
        return false;
      }
      continue;
    }
    if (key === '$and') {
      if (!(expected as unknown[]).every((b) => matchesMongoFilter(row, b))) {
        return false;
      }
      continue;
    }
    const value = pathValue(row, key);
    if (
      expected &&
      typeof expected === 'object' &&
      !(expected instanceof Date) &&
      typeof (expected as { equals?: unknown }).equals !== 'function' &&
      !Array.isArray(expected)
    ) {
      const ops = expected as Row;
      if ('$eq' in ops && !sameScalar(value, ops.$eq)) return false;
      if ('$ne' in ops && sameScalar(value, ops.$ne)) return false;
      if (
        '$in' in ops &&
        !(ops.$in as unknown[]).some((item) => sameScalar(value, item))
      ) {
        return false;
      }
      if (
        '$gt' in ops &&
        !(
          (value instanceof Date ? value.getTime() : Number(value)) >
          (ops.$gt instanceof Date ? ops.$gt.getTime() : Number(ops.$gt))
        )
      ) {
        return false;
      }
      if ('$gte' in ops) {
        const left = value instanceof Date ? value.getTime() : Number(value);
        const right =
          ops.$gte instanceof Date ? ops.$gte.getTime() : Number(ops.$gte);
        if (!(left >= right)) return false;
      }
      if ('$exists' in ops && (value !== undefined) !== Boolean(ops.$exists)) {
        return false;
      }
      if ('$type' in ops && ops.$type === 'object') {
        if (
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value) ||
          value instanceof Date
        ) {
          return false;
        }
      }
      continue;
    }
    if (expected === null) {
      if (value !== null && value !== undefined) return false;
      continue;
    }
    if (!sameScalar(value, expected)) return false;
  }
  return true;
}

function pathValue(row: Row, path: string): unknown {
  if (!path.includes('.')) return row[path];
  let cur: unknown = row;
  for (const part of path.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Row)[part];
  }
  return cur;
}

function setNestedPath(target: Row, path: string, value: unknown): void {
  const parts = path.split('.');
  let cur: Row = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]!;
    const existing = cur[part];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cur[part] = {};
    } else {
      cur[part] = { ...(existing as Row) };
    }
    cur = cur[part] as Row;
  }
  cur[parts[parts.length - 1]!] = value;
}

function unsetNestedPath(target: Row, path: string): void {
  const parts = path.split('.');
  let cur: Row = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const existing = cur[parts[i]!];
    if (!existing || typeof existing !== 'object') return;
    cur = existing as Row;
  }
  delete cur[parts[parts.length - 1]!];
}

function applyConversionMongoUpdate(before: Row, update: Row): Row {
  const next: Row = {
    ...before,
    ...(before.raw && typeof before.raw === 'object'
      ? { raw: { ...(before.raw as Row) } }
      : {}),
  };
  const set = (update.$set ?? {}) as Row;
  for (const [k, v] of Object.entries(set)) {
    setNestedPath(next, k, v);
  }
  const inc = (update.$inc ?? {}) as Row;
  for (const [k, v] of Object.entries(inc)) {
    const prev = pathValue(next, k);
    setNestedPath(next, k, Number(prev ?? 0) + Number(v));
  }
  const unset = (update.$unset ?? {}) as Row;
  for (const k of Object.keys(unset)) {
    unsetNestedPath(next, k);
  }
  return next;
}

function conversionIdSql(conversionId: unknown): PgSqlFragment {
  if (conversionId === null || conversionId === undefined) {
    return pgSql`conversion_id IS NULL`;
  }
  if (typeof conversionId === 'number' && Number.isSafeInteger(conversionId)) {
    return pgSql`conversion_id = ${String(conversionId)}::bigint`;
  }
  if (typeof conversionId === 'bigint') {
    return pgSql`conversion_id = ${conversionId.toString()}::bigint`;
  }
  return pgSql`conversion_id = ${String(conversionId)}::bigint`;
}

function addressSqlClauses(address: Record<string, unknown>): PgSqlFragment[] {
  const clauses: PgSqlFragment[] = [];
  if ('_id' in address) {
    clauses.push(pgSql`id = ${toObjectIdHex(address._id)}`);
  }
  if ('conversion_id' in address) {
    clauses.push(conversionIdSql(address.conversion_id));
  }
  if ('source' in address) {
    if (address.source === null) {
      clauses.push(pgSql`source IS NULL`);
    } else {
      clauses.push(pgSql`source = ${String(address.source)}`);
    }
  }
  if ('provider_account' in address) {
    clauses.push(pgSql`provider_account = ${String(address.provider_account)}`);
  }
  if ('provider_conversion_id' in address) {
    clauses.push(
      pgSql`provider_conversion_id = ${String(address.provider_conversion_id)}`,
    );
  }
  return clauses;
}

function mintSourceSql(network: MintNetwork): PgSqlFragment {
  if (network === 'involve') {
    return pgSql`(source = 'involve' OR source = ${XTRA_CLICK_SOURCE} OR (source IS NULL AND source_kind IS NULL))`;
  }
  return pgSql`source = ${network}`;
}

function executorForTx(
  pool: PgConnection,
  tx: TransactionToken | ClientSession | null | undefined,
): PgQueryExecutor {
  if (
    tx &&
    typeof tx === 'object' &&
    (tx as { kind?: unknown }).kind === 'transaction-token'
  ) {
    return postgresExecutorOf(tx as TransactionToken);
  }
  return toPgExecutor(pool);
}

// ---------- Harness / Seed helpers for PG19 contract spec ----------

export async function storePgOfferRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
): Promise<void> {
  const table = pgTable('offers', schema);
  for (const row of rows) {
    const id = row._id ? toObjectIdHex(row._id) : newObjectIdHex();
    const nullKeys: string[] = [];
    for (const k of [
      'source',
      'offer_id',
      'merchant_id',
      'provider_offer_id',
      'provider_merchant_id',
      'max_cap',
      'commission_store',
      'upsize_max_cap',
    ]) {
      if (k in row && row[k] === null) nullKeys.push(k);
    }
    const offerIdNum =
      typeof row.offer_id === 'number'
        ? row.offer_id
        : row.offer_id !== undefined && row.offer_id !== null
          ? Number(row.offer_id)
          : null;
    const providerOfferIdNum =
      typeof row.provider_offer_id === 'number'
        ? row.provider_offer_id
        : row.provider_offer_id !== undefined && row.provider_offer_id !== null
          ? Number(row.provider_offer_id)
          : null;
    const hasComm =
      'commission_store' in row &&
      row.commission_store !== undefined &&
      row.commission_store !== null;
    const commNum =
      hasComm &&
      typeof row.commission_store === 'number' &&
      Number.isFinite(row.commission_store)
        ? row.commission_store
        : null;
    const commKind = hasComm && commNum === null ? 'raw' : null;
    const commRaw =
      commKind === 'raw' ? JSON.stringify(row.commission_store) : null;
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, offer_id, merchant_id, source, offer_name, max_cap,
        commission_store, commission_store_kind, commission_store_raw,
        provider_offer_id, provider_merchant_id,
        upsize_max_cap, upsize_start_date, upsize_end_date,
        upsize_start_time, upsize_end_time, upsize_special_commission,
        upsize_all_product_types, upsize_product_types,
        cashback_allowed,
        stored_null_keys
      ) VALUES (
        ${id},
        ${offerIdNum},
        ${row.merchant_id !== undefined && row.merchant_id !== null ? Number(row.merchant_id) : null},
        ${row.source !== undefined && row.source !== null ? String(row.source) : null},
        ${row.offer_name !== undefined && row.offer_name !== null ? String(row.offer_name) : null},
        ${row.max_cap !== undefined && row.max_cap !== null ? Number(row.max_cap) : null}::numeric,
        ${commNum}::numeric,
        ${commKind},
        ${commRaw}::jsonb,
        ${providerOfferIdNum},
        ${row.provider_merchant_id !== undefined && row.provider_merchant_id !== null ? Number(row.provider_merchant_id) : null},
        ${row.upsize_max_cap !== undefined && row.upsize_max_cap !== null ? Number(row.upsize_max_cap) : null}::numeric,
        ${row.upsize_start_date !== undefined && row.upsize_start_date !== null ? String(row.upsize_start_date) : null},
        ${row.upsize_end_date !== undefined && row.upsize_end_date !== null ? String(row.upsize_end_date) : null},
        ${row.upsize_start_time !== undefined && row.upsize_start_time !== null ? String(row.upsize_start_time) : null},
        ${row.upsize_end_time !== undefined && row.upsize_end_time !== null ? String(row.upsize_end_time) : null},
        ${row.upsize_special_commission !== undefined && row.upsize_special_commission !== null ? Number(row.upsize_special_commission) : null}::numeric,
        ${row.upsize_all_product_types !== undefined && row.upsize_all_product_types !== null ? Boolean(row.upsize_all_product_types) : null},
        ${row.upsize_product_types !== undefined && row.upsize_product_types !== null ? JSON.stringify(row.upsize_product_types) : null}::jsonb,
        ${row.cashback_allowed !== undefined && row.cashback_allowed !== null ? Boolean(row.cashback_allowed) : null},
        ${nullKeys.length > 0 ? nullKeys : null}::text[]
      )
    `);
  }
}

export async function storePgLinkRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
): Promise<void> {
  const table = pgTable('deeplinks', schema);
  for (const row of rows) {
    const id = row._id ? toObjectIdHex(row._id) : newObjectIdHex();
    const sourceKind = !('source' in row)
      ? null
      : row.source === null
        ? 'null'
        : typeof row.source === 'number'
          ? 'number'
          : 'string';
    const userHex = tryHex(row.user_id);
    const userKind = !('user_id' in row)
      ? null
      : row.user_id === null
        ? 'null'
        : userHex
          ? 'objectid'
          : 'string';
    const clickKind = !('click_date' in row)
      ? null
      : row.click_date === null
        ? 'null'
        : Array.isArray(row.click_date)
          ? 'array'
          : row.click_date instanceof Date
            ? 'date'
            : 'string';
    const extra: Row = {};
    if ('createdAt' in row && row.createdAt === null) {
      extra.__created_at_is_null = true;
    }
    const createdAtDate =
      row.createdAt instanceof Date
        ? row.createdAt
        : typeof row.createdAt === 'string'
          ? (() => {
              const parsed = new Date(row.createdAt);
              return Number.isNaN(parsed.getTime()) ? null : parsed;
            })()
          : null;
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
        deeplink, source, source_kind, click_date_kind,
        created_at, updated_at, extra
      ) VALUES (
        ${id},
        ${row.offer_id !== undefined && row.offer_id !== null ? Number(row.offer_id) : null},
        ${row.offer_id !== undefined && row.offer_id !== null ? 'number' : null},
        ${row.merchant_id !== undefined && row.merchant_id !== null ? Number(row.merchant_id) : null},
        ${userHex ?? (row.user_id !== undefined && row.user_id !== null ? String(row.user_id) : null)},
        ${userKind},
        ${row.deeplink !== undefined && row.deeplink !== null ? String(row.deeplink) : null},
        ${typeof row.source === 'string' ? row.source : null},
        ${sourceKind},
        ${clickKind},
        ${createdAtDate ? utcDateBind(createdAtDate) : pgSql`NULL::timestamptz`},
        ${row.updatedAt instanceof Date ? utcDateBind(row.updatedAt) : pgSql`NULL::timestamptz`},
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }
}

function encodeConversionWithStringDates(
  doc: Row,
  syntheticConversionId: bigint,
): { columns: string[]; values: PgSqlFragment[] } {
  const createdAtRawStr =
    'createdAt' in doc && typeof doc.createdAt === 'string'
      ? doc.createdAt
      : null;
  const sanitized: Row =
    createdAtRawStr !== null
      ? Object.fromEntries(
          Object.entries(doc).filter(([k]) => k !== 'createdAt'),
        )
      : doc;
  const { columns, values } = encodeConversionInsertColumns(
    sanitized,
    syntheticConversionId,
    true,
  );
  if (createdAtRawStr !== null) {
    columns.push('created_at_kind', 'created_at_raw');
    values.push(
      pgSql`${'text'}`,
      pgSql`${JSON.stringify(createdAtRawStr)}::jsonb`,
    );
  }
  return { columns, values };
}

export async function storePgConversionRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
  seqCounter: { current: bigint },
): Promise<void> {
  const table = pgTable('conversions', schema);
  for (const row of rows) {
    seqCounter.current -= 1n;
    const { columns, values } = encodeConversionWithStringDates(
      row,
      seqCounter.current,
    );
    const holdKeepAtIsString =
      row.hold_keep !== undefined &&
      row.hold_keep !== null &&
      typeof row.hold_keep === 'object' &&
      typeof (row.hold_keep as Row).at === 'string';
    await exec.execute(pgSql`
      INSERT INTO ${table} (${pgJoin(
        columns.map((c) => pgSql`${pgRaw(c)}`),
        ', ',
      )})
      VALUES (${pgJoin(values, ', ')})
    `);
    if (holdKeepAtIsString) {
      const idHex = toObjectIdHex(row._id);
      await exec.execute(pgSql`
        UPDATE ${table}
        SET extra = COALESCE(extra, '{}'::jsonb) || '{"__pg_hold_keep_at_is_string":true}'::jsonb
        WHERE id = ${idHex}
      `);
    }
  }
}

export async function readPgConversionRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
): Promise<Row[]> {
  const rows = await exec.query<Row>(pgSql`
    SELECT ${conversionSelectColumns()}
    FROM ${pgTable('conversions', schema)}
    ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
  `);
  return rows.map((r) => decodeConversion(r));
}

export async function storePgActivationRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
): Promise<void> {
  const table = pgTable('gogosense_activation_events', schema);
  const allowedNullFields = new Set([
    'detection_event_id',
    'offer_id',
    'provider_offer_id',
    'source',
  ]);
  for (const row of rows) {
    const id = row._id ? toObjectIdHex(row._id) : newObjectIdHex();
    const userHex = tryHex(row.user_id);
    const userIdStr =
      row.user_id !== undefined && row.user_id !== null
        ? (userHex ?? String(row.user_id))
        : null;
    const userIdKind =
      row.user_id === undefined || row.user_id === null
        ? null
        : typeof row.user_id === 'string'
          ? 'string'
          : 'objectid';
    const expiresKind = !('expires_at' in row)
      ? null
      : row.expires_at === null
        ? 'null'
        : row.expires_at instanceof Date
          ? 'date'
          : 'text';
    const nullFields: string[] = [];
    const extraNullKeys: string[] = [];
    for (const k of [
      'detection_event_id',
      'offer_id',
      'provider_offer_id',
      'source',
      'provider_merchant_id',
      'catalog_offer_id',
      'catalog_offer_source',
      'catalog_max_cap',
      'catalog_currency',
      'catalog_policy_version',
      'tracking_days',
      'confirm_days',
      'retention_days',
      'network_merchant_id',
      'merchant_id',
      'deeplink',
    ]) {
      if (k in row && row[k] === null) {
        if (allowedNullFields.has(k)) nullFields.push(k);
        else extraNullKeys.push(k);
      }
    }
    const extra: Row = {};
    if (extraNullKeys.length > 0) extra.__null_keys = extraNullKeys;
    if (typeof row.expires_at === 'string') {
      // string stored in expires_at_text
    }
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, user_id, user_id_kind, detection_event_id, merchant_id,
        offer_id, network_merchant_id, provider_offer_id, provider_merchant_id,
        catalog_offer_id, catalog_offer_source, catalog_max_cap, catalog_currency,
        catalog_policy_version, tracking_days, confirm_days, retention_days,
        source, deeplink, expires_at, expires_at_kind, expires_at_text,
        null_fields, extra, created_at, updated_at
      ) VALUES (
        ${id},
        ${userIdStr},
        ${userIdKind},
        ${row.detection_event_id !== undefined && row.detection_event_id !== null ? String(row.detection_event_id) : null},
        ${row.merchant_id !== undefined && row.merchant_id !== null ? String(row.merchant_id) : null},
        ${row.offer_id !== undefined && row.offer_id !== null ? Number(row.offer_id) : null},
        ${row.network_merchant_id !== undefined && row.network_merchant_id !== null ? Number(row.network_merchant_id) : null},
        ${row.provider_offer_id !== undefined && row.provider_offer_id !== null ? Number(row.provider_offer_id) : null},
        ${row.provider_merchant_id !== undefined && row.provider_merchant_id !== null ? Number(row.provider_merchant_id) : null},
        ${row.catalog_offer_id !== undefined && row.catalog_offer_id !== null ? Number(row.catalog_offer_id) : null},
        ${row.catalog_offer_source !== undefined && row.catalog_offer_source !== null ? String(row.catalog_offer_source) : null},
        ${row.catalog_max_cap !== undefined && row.catalog_max_cap !== null ? Number(row.catalog_max_cap) : null}::numeric,
        ${row.catalog_currency !== undefined && row.catalog_currency !== null ? String(row.catalog_currency) : null},
        ${row.catalog_policy_version !== undefined && row.catalog_policy_version !== null ? Number(row.catalog_policy_version) : null},
        ${row.tracking_days !== undefined && row.tracking_days !== null ? Number(row.tracking_days) : null},
        ${row.confirm_days !== undefined && row.confirm_days !== null ? Number(row.confirm_days) : null},
        ${row.retention_days !== undefined && row.retention_days !== null ? Number(row.retention_days) : null},
        ${row.source !== undefined && row.source !== null ? String(row.source) : null},
        ${row.deeplink !== undefined && row.deeplink !== null ? String(row.deeplink) : null},
        ${row.expires_at instanceof Date ? utcDateBind(row.expires_at) : pgSql`NULL::timestamptz`},
        ${expiresKind},
        ${typeof row.expires_at === 'string' ? row.expires_at : null},
        ${nullFields.length > 0 ? nullFields : null}::text[],
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb,
        ${utcDateOrNullBind(row.createdAt as Date | undefined)},
        ${utcDateOrNullBind(row.updatedAt as Date | undefined)}
      )
    `);
  }
}

function decodeActivationRow(r: Row): Row {
  const out: Row = { _id: toObjectId(String(r.id)) };
  const nullSet = new Set<string>(
    Array.isArray(r.null_fields) ? (r.null_fields as string[]) : [],
  );
  const extra = r.extra && typeof r.extra === 'object' ? (r.extra as Row) : {};
  if (Array.isArray(extra.__null_keys)) {
    for (const k of extra.__null_keys as string[]) nullSet.add(k);
  }
  if (r.user_id !== null && r.user_id !== undefined) {
    out.user_id =
      r.user_id_kind === 'objectid'
        ? toObjectId(String(r.user_id))
        : String(r.user_id);
  }
  const fields: Record<string, unknown> = {
    detection_event_id: r.detection_event_id ?? null,
    merchant_id: r.merchant_id ?? null,
    offer_id: r.offer_id !== null ? Number(r.offer_id) : null,
    network_merchant_id:
      r.network_merchant_id !== null ? Number(r.network_merchant_id) : null,
    provider_offer_id:
      r.provider_offer_id !== null ? Number(r.provider_offer_id) : null,
    provider_merchant_id:
      r.provider_merchant_id !== null ? Number(r.provider_merchant_id) : null,
    catalog_offer_id:
      r.catalog_offer_id !== null ? Number(r.catalog_offer_id) : null,
    catalog_offer_source: r.catalog_offer_source ?? null,
    catalog_max_cap:
      r.catalog_max_cap !== null ? Number(r.catalog_max_cap) : null,
    catalog_currency: r.catalog_currency ?? null,
    catalog_policy_version:
      r.catalog_policy_version !== null
        ? Number(r.catalog_policy_version)
        : null,
    tracking_days: r.tracking_days !== null ? Number(r.tracking_days) : null,
    confirm_days: r.confirm_days !== null ? Number(r.confirm_days) : null,
    retention_days: r.retention_days !== null ? Number(r.retention_days) : null,
    source: r.source ?? null,
    deeplink: r.deeplink ?? null,
  };
  for (const [k, val] of Object.entries(fields)) {
    if (val !== null && val !== undefined) out[k] = val;
    else if (nullSet.has(k)) out[k] = null;
  }
  if (r.expires_at_kind === 'date' && r.expires_at !== null) {
    out.expires_at = parseUtcDate(r.expires_at);
  } else if (r.expires_at_kind === 'text' && r.expires_at_text !== null) {
    out.expires_at = r.expires_at_text;
  } else if (r.expires_at_kind === 'null') {
    out.expires_at = null;
  }
  const ca = parseUtcDate(r.created_at);
  if (ca) out.createdAt = ca;
  const ua = parseUtcDate(r.updated_at);
  if (ua) out.updatedAt = ua;
  return out;
}

export async function storePgWalletAdjustmentRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
): Promise<void> {
  const table = pgTable('wallet_adjustments', schema);
  for (const row of rows) {
    const id = row._id ? toObjectIdHex(row._id) : newObjectIdHex();
    const compOrder =
      row.compensation_order && typeof row.compensation_order === 'object'
        ? (row.compensation_order as Row)
        : null;
    const compOrderComplete =
      compOrder !== null &&
      typeof compOrder.partner === 'string' &&
      typeof compOrder.offer_id === 'number' &&
      typeof compOrder.merchant_id === 'number' &&
      typeof compOrder.shop === 'string' &&
      typeof compOrder.order_number === 'string' &&
      typeof compOrder.order_number_key === 'string';
    const pr =
      row.partner_reversal && typeof row.partner_reversal === 'object'
        ? (row.partner_reversal as Row)
        : null;
    const prComplete =
      pr !== null &&
      typeof pr.kind === 'string' &&
      typeof pr.conversion_object_id === 'string' &&
      typeof pr.conversion_id === 'string' &&
      typeof pr.source === 'string' &&
      typeof pr.episode === 'number' &&
      typeof pr.partner_status === 'string' &&
      typeof pr.brand === 'string';
    const absentKeys: string[] = [];
    if (!('idempotency_effect_hash' in row)) {
      absentKeys.push('idempotency_effect_hash');
    }
    const extra: Row = {};
    if (!('currency' in row)) absentKeys.push('currency');
    if (!('createdAt' in row)) absentKeys.push('createdAt');
    const createdAtKind = !('createdAt' in row)
      ? null
      : row.createdAt === null
        ? 'null'
        : typeof row.createdAt === 'string'
          ? 'text'
          : 'date';
    const createdAtRaw =
      typeof row.createdAt === 'string' ? JSON.stringify(row.createdAt) : null;
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, user_id, type, amount, currency, reason, reward_kind, reference,
        compensation_order_partner, compensation_order_shop_offer_id,
        compensation_order_shop_merchant_id, compensation_order_shop_name,
        compensation_order_order_number, compensation_order_order_number_key,
        compensation_order_raw,
        partner_reversal_kind, partner_reversal_conversion_object_id,
        partner_reversal_conversion_id, partner_reversal_source,
        partner_reversal_episode, partner_reversal_partner_status,
        partner_reversal_reason_type, partner_reversal_brand,
        partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
        partner_reversal_final, partner_reversal_raw,
        admin_id, admin_name, idempotency_key, idempotency_effect_hash,
        created_at, created_at_kind, created_at_raw, updated_at, stored_absent_keys, extra
      ) VALUES (
        ${id},
        ${toObjectIdHex(row.user_id)},
        ${String(row.type)},
        ${Number(row.amount)}::numeric,
        ${row.currency !== undefined && row.currency !== null ? String(row.currency) : null},
        ${String(row.reason)},
        ${row.reward_kind !== undefined && row.reward_kind !== null ? String(row.reward_kind) : null},
        ${row.reference !== undefined && row.reference !== null ? String(row.reference) : null},
        ${compOrderComplete ? String(compOrder.partner) : null},
        ${compOrderComplete ? Number(compOrder.offer_id) : null},
        ${compOrderComplete ? Number(compOrder.merchant_id) : null},
        ${compOrderComplete ? String(compOrder.shop) : null},
        ${compOrderComplete ? String(compOrder.order_number) : null},
        ${compOrderComplete ? String(compOrder.order_number_key) : null},
        ${compOrder && !compOrderComplete ? JSON.stringify(encodeJsonValue(compOrder)) : null}::jsonb,
        ${prComplete ? String(pr.kind) : null},
        ${prComplete ? String(pr.conversion_object_id) : null},
        ${prComplete ? String(pr.conversion_id) : null},
        ${prComplete ? String(pr.source) : null},
        ${prComplete ? Number(pr.episode) : null},
        ${prComplete ? String(pr.partner_status) : null},
        ${prComplete && pr.reason_type !== undefined && pr.reason_type !== null ? String(pr.reason_type) : null},
        ${prComplete ? String(pr.brand) : null},
        ${prComplete && pr.subject !== undefined && pr.subject !== null ? String(pr.subject) : null},
        ${prComplete && pr.bonus_conversion_object_id !== undefined && pr.bonus_conversion_object_id !== null ? String(pr.bonus_conversion_object_id) : null},
        ${prComplete && pr.final !== undefined && pr.final !== null ? Boolean(pr.final) : null},
        ${pr && !prComplete ? JSON.stringify(encodeJsonValue(pr)) : null}::jsonb,
        ${String(row.admin_id)},
        ${String(row.admin_name)},
        ${String(row.idempotency_key)},
        ${row.idempotency_effect_hash !== undefined && row.idempotency_effect_hash !== null ? String(row.idempotency_effect_hash) : ''},
        ${row.createdAt instanceof Date ? utcDateBind(row.createdAt) : pgSql`NULL::timestamptz`},
        ${createdAtKind},
        ${createdAtRaw}::jsonb,
        ${utcDateOrNullBind(row.updatedAt as Date | undefined)},
        ${absentKeys.length > 0 ? absentKeys : null}::text[],
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }
}

function decodeWalletAdjustmentRow(r: Row): Row {
  const absent = new Set<string>(
    Array.isArray(r.stored_absent_keys)
      ? (r.stored_absent_keys as string[])
      : [],
  );
  const out: Row = {
    _id: toObjectId(String(r.id)),
    user_id: toObjectId(String(r.user_id)),
    type: String(r.type),
    amount: Number(r.amount),
    reason: String(r.reason),
    admin_id: String(r.admin_id),
    admin_name: String(r.admin_name),
    idempotency_key: String(r.idempotency_key),
  };
  if (
    !absent.has('currency') &&
    r.currency !== null &&
    r.currency !== undefined
  ) {
    out.currency = String(r.currency);
  }
  if (r.reward_kind !== null && r.reward_kind !== undefined) {
    out.reward_kind = String(r.reward_kind);
  }
  if (r.reference !== null && r.reference !== undefined) {
    out.reference = String(r.reference);
  }
  if (
    !absent.has('idempotency_effect_hash') &&
    r.idempotency_effect_hash !== null &&
    r.idempotency_effect_hash !== undefined
  ) {
    out.idempotency_effect_hash = String(r.idempotency_effect_hash);
  }
  if (r.compensation_order_raw) {
    out.compensation_order = decodeJsonValue(r.compensation_order_raw);
  } else if (r.compensation_order_partner !== null) {
    out.compensation_order = {
      partner: r.compensation_order_partner,
      offer_id: Number(r.compensation_order_shop_offer_id),
      merchant_id: Number(r.compensation_order_shop_merchant_id),
      shop: r.compensation_order_shop_name,
      order_number: r.compensation_order_order_number,
      order_number_key: r.compensation_order_order_number_key,
    };
  }
  if (r.partner_reversal_raw) {
    out.partner_reversal = decodeJsonValue(r.partner_reversal_raw);
  } else if (r.partner_reversal_kind !== null) {
    const pr: Row = {
      kind: r.partner_reversal_kind,
      conversion_object_id: r.partner_reversal_conversion_object_id,
      conversion_id: r.partner_reversal_conversion_id,
      source: r.partner_reversal_source,
      episode: Number(r.partner_reversal_episode),
      partner_status: r.partner_reversal_partner_status,
      brand: r.partner_reversal_brand,
    };
    if (r.partner_reversal_reason_type !== null) {
      pr.reason_type = r.partner_reversal_reason_type;
    }
    if (r.partner_reversal_subject !== null) {
      pr.subject = r.partner_reversal_subject;
    }
    if (r.partner_reversal_bonus_conversion_object_id !== null) {
      pr.bonus_conversion_object_id =
        r.partner_reversal_bonus_conversion_object_id;
    }
    if (r.partner_reversal_final !== null) {
      pr.final = Boolean(r.partner_reversal_final);
    }
    out.partner_reversal = pr;
  }
  const ca = parseUtcDate(r.created_at);
  if (ca) out.createdAt = ca;
  const ua = parseUtcDate(r.updated_at);
  if (ua) out.updatedAt = ua;
  return out;
}

/** The `wallet_adjustments` rows `where` keeps, decoded, oldest first. */
async function selectPgWalletAdjustmentRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  where: PgSqlFragment,
): Promise<Row[]> {
  const rows = await exec.query<Row>(pgSql`
    SELECT id, user_id, type, amount::text AS amount, currency, reason,
           reward_kind, reference,
           compensation_order_partner, compensation_order_shop_offer_id::text,
           compensation_order_shop_merchant_id::text, compensation_order_shop_name,
           compensation_order_order_number, compensation_order_order_number_key,
           compensation_order_raw,
           partner_reversal_kind, partner_reversal_conversion_object_id,
           partner_reversal_conversion_id, partner_reversal_source,
           partner_reversal_episode, partner_reversal_partner_status,
           partner_reversal_reason_type, partner_reversal_brand,
           partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
           partner_reversal_final, partner_reversal_raw,
           admin_id, admin_name, idempotency_key, idempotency_effect_hash,
           ${utcIsoSelect('created_at', 'created_at')},
           ${utcIsoSelect('updated_at', 'updated_at')},
           stored_absent_keys, extra
    FROM ${pgTable('wallet_adjustments', schema)}
    ${where}
    ORDER BY created_at ASC NULLS FIRST, id COLLATE "C" ASC
  `);
  return rows.map(decodeWalletAdjustmentRow);
}

export async function readPgWalletAdjustmentRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
): Promise<Row[]> {
  return selectPgWalletAdjustmentRows(exec, schema, pgSql``);
}

/**
 * A member id of a line lookup (an ObjectId, or its 24-hex text) as the
 * column stores it, in lowercase hex, or null. `matchesMongoFilter` compares
 * both by their hex, in any letter case.
 */
function lineMemberHex(value: unknown): string | null {
  return value instanceof Types.ObjectId ||
    (typeof value === 'string' && OBJECT_ID_HEX.test(value))
    ? tryHex(value)
    : null;
}

/**
 * The member ids and the key of a line lookup: `{ user_id, idempotency_key }`
 * with `user_id` one member or `{ $in: [members] }`, the only filters the
 * partner reversal line rule sends (withdraw/partner-reversal-line.ts). Any
 * other filter throws, so a lookup never falls back to reading the whole
 * table. So does a key the keyed read would not answer as
 * `matchesMongoFilter` does: an empty one, which the unique index leaves out,
 * or a 24-hex one, which `matchesMongoFilter` compares in any letter case.
 */
function walletAdjustmentLineKeyOf(filter: unknown): {
  userIds: string[];
  key: string;
} {
  const unsupported = (): Error =>
    new Error(
      'wallet_adjustments line lookup: the filter must be { user_id, idempotency_key } with a non-empty key',
    );
  if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
    throw unsupported();
  }
  const { user_id: member, idempotency_key: key, ...rest } = filter as Row;
  if (
    Object.keys(rest).length > 0 ||
    typeof key !== 'string' ||
    key === '' ||
    OBJECT_ID_HEX.test(key)
  ) {
    throw unsupported();
  }
  const single = lineMemberHex(member);
  if (single !== null) return { userIds: [single], key };
  if (member !== null && typeof member === 'object' && !Array.isArray(member)) {
    const { $in: members, ...ops } = member as Row;
    if (Object.keys(ops).length === 0 && Array.isArray(members)) {
      const userIds = members.map(lineMemberHex);
      if (userIds.every((id): id is string => id !== null)) {
        return { userIds, key };
      }
    }
  }
  throw unsupported();
}

/**
 * `walletAdjustmentModel.findOne(filter)` for the partner reversal line rule:
 * the first line, oldest first, that `filter` matches. It reads only the
 * lines of the filter's members under its key (at most one per member, by
 * `uniq_wallet_adjustment_user_command`), not the whole table, and matches
 * them again with `matchesMongoFilter`, so the same line answers as when the
 * whole table was read.
 */
export async function findPgWalletAdjustmentLine(
  exec: PgQueryExecutor,
  schema: string | undefined,
  filter: Row,
): Promise<Row | null> {
  const { userIds, key } = walletAdjustmentLineKeyOf(filter);
  // `idempotency_key > ''` repeats the unique index's predicate, so the
  // planner can use that index with the key sent as a parameter.
  const rows = await selectPgWalletAdjustmentRows(
    exec,
    schema,
    pgSql`
      WHERE user_id = ANY(${userIds}::text[])
        AND idempotency_key = ${key}
        AND idempotency_key > ''
    `,
  );
  return rows.find((row) => matchesMongoFilter(row, filter)) ?? null;
}

export async function storePgMemberRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
): Promise<void> {
  const table = pgTable('users', schema);
  for (const row of rows) {
    const id = row._id ? toObjectIdHex(row._id) : newObjectIdHex();
    const mergedHex =
      row.merged_into_user_id !== undefined && row.merged_into_user_id !== null
        ? tryHex(row.merged_into_user_id)
        : null;
    const hasMergedRaw =
      row.merged_into_user_id !== undefined &&
      row.merged_into_user_id !== null &&
      !mergedHex;
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, id_firebase, merged_into_user_id, merged_into_user_id_raw
      ) VALUES (
        ${id},
        ${String(row.id_firebase ?? id)},
        ${mergedHex},
        ${hasMergedRaw ? JSON.stringify(encodeJsonValue(row.merged_into_user_id)) : null}::jsonb
      )
    `);
  }
}

export async function storePgFeeStructureRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
): Promise<void> {
  const table = pgTable('fee_rates', schema);
  for (const row of rows) {
    const id = row._id ? toObjectIdHex(row._id) : newObjectIdHex();
    const hasSys = 'system' in row;
    const sysStored = hasSys ? true : null;
    const sysVal = typeof row.system === 'number' ? row.system : null;
    const sysKind = !hasSys
      ? null
      : row.system === null
        ? 'null'
        : typeof row.system === 'number'
          ? 'number'
          : 'text';
    const sysRaw =
      hasSys && row.system !== null && typeof row.system !== 'number'
        ? JSON.stringify(row.system)
        : null;

    const hasCap = 'max_cap' in row;
    const capStored = hasCap ? true : null;
    const capVal = typeof row.max_cap === 'number' ? row.max_cap : null;
    const capKind = !hasCap
      ? null
      : row.max_cap === null
        ? 'null'
        : typeof row.max_cap === 'number'
          ? 'number'
          : 'text';
    const capRaw =
      hasCap && row.max_cap !== null && typeof row.max_cap !== 'number'
        ? JSON.stringify(row.max_cap)
        : null;

    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, system, system_stored, system_kind, system_raw,
        max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
        extra
      ) VALUES (
        ${id},
        ${sysVal},
        ${sysStored},
        ${sysKind},
        ${sysRaw}::jsonb,
        ${capVal}::numeric,
        ${capStored},
        ${capKind},
        ${capRaw}::jsonb,
        '{}'::jsonb
      )
    `);
  }
}

export async function storePgTermsVersionRows(
  exec: PgQueryExecutor,
  schema: string | undefined,
  rows: Row[],
): Promise<void> {
  const table = pgTable('brand_terms_versions', schema);
  for (const row of rows) {
    const id = row._id ? toObjectIdHex(row._id) : newObjectIdHex();
    const hasEff = 'effective_from' in row;
    const effKind = !hasEff
      ? null
      : row.effective_from === null
        ? 'null'
        : row.effective_from instanceof Date
          ? 'date'
          : typeof row.effective_from === 'number'
            ? 'number'
            : 'string';
    const hasOfferId = 'offer_id' in row;
    const offerIdKind = !hasOfferId
      ? null
      : row.offer_id === null
        ? 'null'
        : typeof row.offer_id === 'number'
          ? 'number'
          : 'string';
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, scope, effective_from, effective_from_kind, effective_from_raw,
        before, after, actor_id, actor_id_is_null,
        fee_rate_id, offer_ref, offer_source, offer_id, offer_id_kind, offer_id_text,
        recorded_at
      ) VALUES (
        ${id},
        ${row.scope !== undefined && row.scope !== null ? String(row.scope) : null},
        ${row.effective_from instanceof Date ? utcDateBind(row.effective_from) : pgSql`NULL::timestamptz`},
        ${effKind},
        ${row.effective_from !== undefined && row.effective_from !== null && !(row.effective_from instanceof Date) ? JSON.stringify(row.effective_from) : null}::jsonb,
        ${row.before !== undefined && row.before !== null ? JSON.stringify(row.before) : null}::jsonb,
        ${row.after !== undefined && row.after !== null ? JSON.stringify(row.after) : null}::jsonb,
        ${row.actor_id !== undefined && row.actor_id !== null ? String(row.actor_id) : null},
        ${'actor_id' in row && row.actor_id === null ? true : null},
        ${row.fee_rate_id ? toObjectIdHex(row.fee_rate_id) : null},
        ${row.offer_ref ? toObjectIdHex(row.offer_ref) : null},
        ${row.offer_source !== undefined && row.offer_source !== null ? String(row.offer_source) : null},
        ${typeof row.offer_id === 'number' ? row.offer_id : null}::numeric,
        ${offerIdKind},
        ${typeof row.offer_id === 'string' ? row.offer_id : null},
        ${utcDateOrNullBind(row.recorded_at as Date | undefined)}
      )
    `);
  }
}

/**
 * `ConversionIngestPort` on PostgreSQL through direct `pg` (`pg-sql.ts`, Wave 3E).
 */
export class PostgresConversionIngestAdapter extends ConversionIngestPort {
  private readonly offersTable: PgRawSql;
  private readonly deeplinksTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly activationsTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly termsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly termsSchema?: string;

  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
    termsHistoryPool?: PgConnection,
    termsHistorySchema?: string,
  ) {
    super();
    this.offersTable = pgTable('offers', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.activationsTable = pgTable('gogosense_activation_events', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.termsSchema = termsHistorySchema ?? schema;
    this.termsTable = pgTable('brand_terms_versions', this.termsSchema);
    this.usersTable = pgTable('users', schema);
    this.termsPool = termsHistoryPool ?? pool;
  }

  private readonly termsPool: PgConnection;

  private get db(): PgQueryExecutor {
    return toPgExecutor(this.pool);
  }

  private async runTx<T>(
    fn: (exec: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    if ('connect' in this.pool && typeof this.pool.connect === 'function') {
      return wrapPgPool(
        this.pool as unknown as Pick<Pool, 'connect' | 'query'>,
      ).runInPoolTransaction(fn);
    }
    return fn(this.db);
  }

  private async writeConversionRow(
    exec: PgQueryExecutor,
    before: Row,
    after: Row,
    preserveUpdatedAt = false,
  ): Promise<void> {
    const withTimestamps: Row = { ...after };
    if (!preserveUpdatedAt) {
      withTimestamps.updatedAt = new Date();
    } else if ('updatedAt' in before) {
      withTimestamps.updatedAt = before.updatedAt;
    }
    const { columns, values } = encodeConversionWithStringDates(
      withTimestamps,
      0n,
    );
    const idHex = toObjectIdHex(before._id);
    const colSet = new Set(columns);
    const assignments: PgSqlFragment[] = [];
    for (let i = 0; i < columns.length; i += 1) {
      const col = columns[i]!;
      if (col === 'id' || col === 'seq') continue;
      assignments.push(pgSql`${pgRaw(col)} = ${values[i]!}`);
    }
    for (const resetCol of [
      'stored_null_keys',
      'stored_absent_keys',
      'raw_key_order',
      'extra',
      'partner_reversal_open_at',
      'partner_reversal_count',
      'partner_status',
      'partner_paid_at',
      'partner_approved_at',
      'locked_cashback',
      'locked_payout',
      'locked_at',
    ]) {
      if (!colSet.has(resetCol)) {
        assignments.push(pgSql`${pgRaw(resetCol)} = NULL`);
      }
    }
    const holdKeepAtIsString =
      withTimestamps.hold_keep !== undefined &&
      withTimestamps.hold_keep !== null &&
      typeof withTimestamps.hold_keep === 'object' &&
      typeof (withTimestamps.hold_keep as Row).at === 'string';
    await exec.execute(pgSql`
      UPDATE ${this.conversionsTable}
      SET ${pgJoin(assignments, ', ')}
      WHERE id = ${idHex}
    `);
    if (holdKeepAtIsString) {
      await exec.execute(pgSql`
        UPDATE ${this.conversionsTable}
        SET extra = COALESCE(extra, '{}'::jsonb) || '{"__pg_hold_keep_at_is_string":true}'::jsonb
        WHERE id = ${idHex}
      `);
    }
  }

  async involveOfferMerchant(
    offerId: number,
  ): Promise<CatalogueMerchant | null> {
    const row = await this.db.queryOne<{
      merchant_id: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT merchant_id::text AS merchant_id, stored_null_keys
      FROM ${this.offersTable}
      WHERE offer_id = ${offerId}
        AND (offer_id_kind IS NULL OR offer_id_kind = 'number')
        AND source = 'involve'
        AND (source_kind IS NULL OR source_kind = 'string')
      LIMIT 1
    `);
    if (!row) return null;
    if (row.merchant_id !== null) {
      return { merchant_id: Number(row.merchant_id) };
    }
    if (row.stored_null_keys?.includes('merchant_id')) {
      return { merchant_id: null };
    }
    return {};
  }

  async relinkedInvolveOfferMerchant(
    partnerId: number,
  ): Promise<CatalogueMerchant | null> {
    const row = await this.db.queryOne<{
      merchant_id: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT merchant_id::text AS merchant_id, stored_null_keys
      FROM ${this.offersTable}
      WHERE source = 'involve'
        AND (source_kind IS NULL OR source_kind = 'string')
        AND (
          (provider_offer_id = ${partnerId} AND (provider_offer_id_kind IS NULL OR provider_offer_id_kind = 'number'))
          OR (provider_merchant_id = ${partnerId} AND (provider_merchant_id_kind IS NULL OR provider_merchant_id_kind = 'number'))
        )
      LIMIT 1
    `);
    if (!row) return null;
    if (row.merchant_id !== null) {
      return { merchant_id: Number(row.merchant_id) };
    }
    if (row.stored_null_keys?.includes('merchant_id')) {
      return { merchant_id: null };
    }
    return {};
  }

  async legacyOfferMerchant(
    offerId: number,
  ): Promise<CatalogueMerchant | null> {
    const row = await this.db.queryOne<{
      merchant_id: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT merchant_id::text AS merchant_id, stored_null_keys
      FROM ${this.offersTable}
      WHERE offer_id = ${offerId}
        AND (offer_id_kind IS NULL OR offer_id_kind = 'number')
        AND source IS NULL
        AND source_kind IS NULL
        AND (stored_null_keys IS NULL OR NOT ('source' = ANY(stored_null_keys)))
      LIMIT 1
    `);
    if (!row) return null;
    if (row.merchant_id !== null) {
      return { merchant_id: Number(row.merchant_id) };
    }
    if (row.stored_null_keys?.includes('merchant_id')) {
      return { merchant_id: null };
    }
    return {};
  }

  async hasManualProviderBinding(
    providerOfferId: number,
    providerMerchantId: number | null,
  ): Promise<boolean> {
    const merchantClause =
      providerMerchantId !== null
        ? pgSql`AND provider_merchant_id = ${providerMerchantId} AND (provider_merchant_id_kind IS NULL OR provider_merchant_id_kind = 'number')`
        : pgRaw('');
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.offersTable}
      WHERE source = 'manual'
        AND (source_kind IS NULL OR source_kind = 'string')
        AND provider_offer_id = ${providerOfferId}
        AND (provider_offer_id_kind IS NULL OR provider_offer_id_kind = 'number')
        ${merchantClause}
      LIMIT 1
    `);
    return row !== null;
  }

  async relinkedInvolveCatalogueIdentity(
    partnerId: number,
  ): Promise<CatalogueIdentity | null> {
    const row = await this.db.queryOne<{
      offer_id: string | null;
      merchant_id: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT offer_id::text AS offer_id, merchant_id::text AS merchant_id, stored_null_keys
      FROM ${this.offersTable}
      WHERE (
        (source = 'involve' AND (source_kind IS NULL OR source_kind = 'string'))
        OR (source IS NULL AND (source_kind IS NULL OR source_kind = 'null'))
      )
        AND (
          (provider_offer_id = ${partnerId} AND (provider_offer_id_kind IS NULL OR provider_offer_id_kind = 'number'))
          OR (provider_merchant_id = ${partnerId} AND (provider_merchant_id_kind IS NULL OR provider_merchant_id_kind = 'number'))
        )
      LIMIT 1
    `);
    if (!row) return null;
    const out: Row = {};
    if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
    else if (row.stored_null_keys?.includes('offer_id')) out.offer_id = null;
    if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
    else if (row.stored_null_keys?.includes('merchant_id')) {
      out.merchant_id = null;
    }
    return out as CatalogueIdentity;
  }

  async hasMint(
    memberId: string,
    network: MintNetwork,
    identity: MintIdentity,
  ): Promise<boolean> {
    const memberHex = new Types.ObjectId(memberId).toHexString();
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.deeplinksTable}
      WHERE ${mintSourceSql(network)}
        AND user_id = ${memberHex}
        AND user_id_kind = 'objectid'
        AND offer_id = ${identity.offer_id}
        AND merchant_id = ${identity.merchant_id}
      LIMIT 1
    `);
    return row !== null;
  }

  async firstMint(
    memberId: string,
    network: MintNetwork,
    identity: MintIdentity,
  ): Promise<FirstMint | null> {
    const memberHex = new Types.ObjectId(memberId).toHexString();
    const row = await this.db.queryOne<{
      created_at: string | null;
      extra: Row | null;
    }>(pgSql`
      SELECT ${utcIsoSelect('created_at', 'created_at')}, extra
      FROM ${this.deeplinksTable}
      WHERE ${mintSourceSql(network)}
        AND user_id = ${memberHex}
        AND user_id_kind = 'objectid'
        AND offer_id = ${identity.offer_id}
        AND merchant_id = ${identity.merchant_id}
      ORDER BY created_at ASC NULLS FIRST, seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    if (!row) return null;
    const d = parseUtcDate(row.created_at);
    if (d) return { createdAt: d };
    if (row.extra?.__created_at_is_null) return { createdAt: null };
    return {};
  }

  async mintIds(
    memberId: string,
    network: MintNetwork,
    identities: readonly MintIdentity[],
  ): Promise<string[]> {
    const memberHex = new Types.ObjectId(memberId).toHexString();
    if (identities.length === 0) {
      await this.db.query(
        pgSql`SELECT id FROM ${this.deeplinksTable} WHERE 1 = 0`,
      );
      return [];
    }
    const idPairs = pgJoin(
      identities.map(
        (id) =>
          pgSql`(offer_id = ${id.offer_id} AND merchant_id = ${id.merchant_id})`,
      ),
      ' OR ',
    );
    const rows = await this.db.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.deeplinksTable}
      WHERE ${mintSourceSql(network)}
        AND user_id = ${memberHex}
        AND user_id_kind = 'objectid'
        AND (${idPairs})
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
    `);
    return rows.map((r) => String(r.id));
  }

  async networkOrderRow(
    source: string,
    providerConversionId: string,
    candidateIds: readonly number[],
  ): Promise<StoredConversionRow | null> {
    if (candidateIds.length === 0) return null;
    const raw = await this.db.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE conversion_id = ANY(${candidateIds.map((c) => String(c))}::bigint[])
        AND source = ${source}
        AND provider_conversion_id = ${providerConversionId}
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    if (!raw) return null;
    const stored = decodeConversion(raw);
    return selectPaths(stored, ['conversion_id']);
  }

  async postbackPredecessor(
    conversionId: unknown,
    source: string,
    providerConversionId: string | null,
  ): Promise<StoredConversionRow | null> {
    const sourceClause =
      source === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${source}`;
    const provClause =
      providerConversionId !== null
        ? pgSql`AND provider_conversion_id = ${providerConversionId}`
        : pgRaw('');
    const raw = await this.db.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${conversionIdSql(conversionId)}
        AND ${sourceClause}
        ${provClause}
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    return raw ? selectPaths(decodeConversion(raw), PREDECESSOR_PATHS) : null;
  }

  async pinnedFxRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    const raw = await this.db.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${conversionIdSql(conversionId)}
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    return raw ? selectPaths(decodeConversion(raw), PINNED_FX_PATHS) : null;
  }

  async manualAttributionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    const raw = await this.db.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${conversionIdSql(conversionId)}
        AND (
          source = 'involve'
          OR (
            source IS NULL
            AND (stored_null_keys IS NULL OR NOT ('source' = ANY(stored_null_keys)))
            AND source_kind IS NULL
          )
        )
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    return raw
      ? selectPaths(decodeConversion(raw), MANUAL_ATTRIBUTION_PATHS)
      : null;
  }

  async conversionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    const raw = await this.db.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${conversionIdSql(conversionId)}
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    return raw ? decodeConversion(raw) : null;
  }

  async involveConversionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    const raw = await this.db.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${conversionIdSql(conversionId)}
        AND (source = 'involve' OR source IS NULL)
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    return raw ? decodeConversion(raw) : null;
  }

  async conversionRowCount(conversionId: unknown): Promise<number> {
    const row = await this.db.queryOne<{ cnt: number }>(pgSql`
      SELECT COUNT(*)::int AS cnt
      FROM ${this.conversionsTable}
      WHERE ${conversionIdSql(conversionId)}
    `);
    return row?.cnt ?? 0;
  }

  async claimAttachRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    const raw = await this.db.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${conversionIdSql(conversionId)}
        AND (source = 'involve' OR source IS NULL)
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
    `);
    return raw ? selectPaths(decodeConversion(raw), CLAIM_ATTACH_PATHS) : null;
  }

  async stampPartnerStatus(
    conversionId: unknown,
    network: string,
    word: string,
  ): Promise<void> {
    const sourceClause =
      network === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${network}`;
    await this.runTx(async (exec) => {
      const raws = await exec.query<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
          AND ${sourceClause}
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        FOR UPDATE
      `);
      for (const raw of raws) {
        const stored = decodeConversion(raw);
        if (stored.conversion_status === QUARANTINE_STATUS) continue;
        if (stored.partner_status === word) continue;
        await this.writeConversionRow(
          exec,
          stored,
          applyConversionMongoUpdate(stored, {
            $set: { partner_status: word },
          }),
        );
        return;
      }
    });
  }

  async stampPartnerPaidTime(conversionId: unknown, at: Date): Promise<void> {
    await this.runTx(async (exec) => {
      const raws = await exec.query<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
          AND (source = 'involve' OR source IS NULL)
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        FOR UPDATE
      `);
      for (const raw of raws) {
        const stored = decodeConversion(raw);
        if (stored.conversion_status === QUARANTINE_STATUS) continue;
        if (
          stored.partner_paid_at !== undefined &&
          stored.partner_paid_at !== null
        ) {
          continue;
        }
        await this.writeConversionRow(
          exec,
          stored,
          applyConversionMongoUpdate(stored, { $set: { partner_paid_at: at } }),
        );
        return;
      }
    });
  }

  async stampApprovedTime(
    conversionId: unknown,
    network: string,
    at: Date,
    createdFrom: Date | null,
  ): Promise<void> {
    const approvedStatuses = new Set(approvedConversionStatusMongoMatch().$in);
    const sourceClause =
      network === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${network}`;
    await this.runTx(async (exec) => {
      const raws = await exec.query<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
          AND ${sourceClause}
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        FOR UPDATE
      `);
      for (const raw of raws) {
        const stored = decodeConversion(raw);
        if (!approvedStatuses.has(String(stored.conversion_status ?? ''))) {
          continue;
        }
        if (
          stored.partner_approved_at !== undefined &&
          stored.partner_approved_at !== null
        ) {
          continue;
        }
        if (createdFrom) {
          const ca = stored.createdAt;
          if (!(ca instanceof Date) || ca.getTime() < createdFrom.getTime()) {
            continue;
          }
        }
        await this.writeConversionRow(
          exec,
          stored,
          applyConversionMongoUpdate(stored, {
            $set: { partner_approved_at: at },
          }),
        );
        return;
      }
    });
  }

  async stampReleaseRefusal(
    conversionId: unknown,
    refusal: ReleaseRefusalStamp,
  ): Promise<void> {
    await this.runTx(async (exec) => {
      const raw = await exec.queryOne<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        LIMIT 1
        FOR UPDATE
      `);
      if (!raw) return;
      const stored = decodeConversion(raw);
      await this.writeConversionRow(
        exec,
        stored,
        applyConversionMongoUpdate(stored, {
          $set: {
            'raw.release_refused_at': refusal.at.toISOString(),
            'raw.release_refused_reason': refusal.reason,
            'raw.release_refused_by': refusal.by,
          },
        }),
      );
    });
  }

  async stampProviderShop(
    conversion: StoredConversionRow,
  ): Promise<ProviderShopOutcome> {
    const fields = providerShopFieldsOf(conversion);
    const conversionId = conversion.conversion_id;
    if (!fields || conversionId === undefined || conversionId === null) {
      return 'skipped';
    }
    const shopIdField = PROVIDER_SHOP_FIELDS[0];
    return this.runTx(async (exec) => {
      const raws = await exec.query<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
          AND (source = 'involve' OR source IS NULL)
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        FOR UPDATE
      `);
      for (const raw of raws) {
        const stored = decodeConversion(raw);
        if (stored[shopIdField] !== undefined && stored[shopIdField] !== null) {
          continue;
        }
        await this.writeConversionRow(
          exec,
          stored,
          applyConversionMongoUpdate(stored, { $set: fields as Row }),
          true,
        );
        return 'stamped';
      }
      return 'already_set';
    });
  }

  async orderCompensation(
    memberId: string,
    orderNumberKeys: readonly string[],
  ): Promise<OrderCompensation | null> {
    const memberHex = new Types.ObjectId(memberId).toHexString();
    if (orderNumberKeys.length === 0) {
      await this.db.query(
        pgSql`SELECT id FROM ${this.walletAdjustmentsTable} WHERE 1 = 0`,
      );
      return null;
    }
    const row = await this.db.queryOne<{
      id: string;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      stored_absent_keys: string[] | null;
    }>(pgSql`
      SELECT id, ${utcIsoSelect('created_at', 'created_at')},
             created_at_kind, created_at_raw, stored_absent_keys
      FROM ${this.walletAdjustmentsTable}
      WHERE user_id = ${memberHex}
        AND type = 'credit'
        AND reward_kind = 'compensation'
        AND compensation_order_order_number_key = ANY(${[...orderNumberKeys]}::text[])
      ORDER BY created_at ASC NULLS FIRST, id COLLATE "C" ASC
      LIMIT 1
    `);
    if (!row) return null;
    const absent = new Set<string>(
      Array.isArray(row.stored_absent_keys) ? row.stored_absent_keys : [],
    );
    if (row.created_at_kind === 'null') {
      return {
        _id: String(row.id),
        createdAt: null as unknown as Date,
      };
    }
    if (row.created_at_kind === 'text') {
      return {
        _id: String(row.id),
        createdAt: row.created_at_raw as unknown as Date,
      };
    }
    if (absent.has('createdAt')) {
      return { _id: String(row.id) };
    }
    const createdAt = parseUtcDate(row.created_at);
    return {
      _id: String(row.id),
      ...(createdAt ? { createdAt } : {}),
    };
  }

  async ownedManualOfferActivation(
    activationId: string,
    memberId: string,
    providerOfferId: number,
    now: Date,
  ): Promise<StoredActivationRow | null> {
    const actHex = new Types.ObjectId(activationId).toHexString();
    const row = await this.db.queryOne<Row>(pgSql`
      SELECT id, user_id, user_id_kind, detection_event_id, merchant_id,
             offer_id, network_merchant_id, provider_offer_id, provider_merchant_id,
             catalog_offer_id::text, catalog_offer_source,
             catalog_max_cap::text, catalog_currency,
             catalog_policy_version::text, tracking_days, confirm_days,
             retention_days, source, deeplink,
             ${utcIsoSelect('expires_at', 'expires_at')},
             expires_at_kind, expires_at_text,
             null_fields, extra,
             ${utcIsoSelect('created_at', 'created_at')},
             ${utcIsoSelect('updated_at', 'updated_at')}
      FROM ${this.activationsTable}
      WHERE id = ${actHex}
        AND user_id = ${memberId}
        AND user_id_kind = 'string'
        AND source = ${MANUAL_OFFER_ACTIVATION_SOURCE}
        AND provider_offer_id = ${providerOfferId}
        AND expires_at > ${utcDateBind(now)}
      LIMIT 1
    `);
    return row ? (decodeActivationRow(row) as StoredActivationRow) : null;
  }

  async activationEvent(
    activationId: string,
  ): Promise<StoredActivationRow | null> {
    const actHex = new Types.ObjectId(activationId).toHexString();
    const row = await this.db.queryOne<Row>(pgSql`
      SELECT id, user_id, user_id_kind, detection_event_id, merchant_id,
             offer_id, network_merchant_id, provider_offer_id, provider_merchant_id,
             catalog_offer_id::text, catalog_offer_source,
             catalog_max_cap::text, catalog_currency,
             catalog_policy_version::text, tracking_days, confirm_days,
             retention_days, source, deeplink,
             ${utcIsoSelect('expires_at', 'expires_at')},
             expires_at_kind, expires_at_text,
             null_fields, extra,
             ${utcIsoSelect('created_at', 'created_at')},
             ${utcIsoSelect('updated_at', 'updated_at')}
      FROM ${this.activationsTable}
      WHERE id = ${actHex}
      LIMIT 1
    `);
    return row ? (decodeActivationRow(row) as StoredActivationRow) : null;
  }

  async upsertLegacyConversion(
    conversionId: unknown,
    row: StoredConversionRow,
  ): Promise<void> {
    await this.runTx(async (exec) => {
      const existing = await exec.queryOne<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        LIMIT 1
        FOR UPDATE
      `);
      if (existing) {
        const before = decodeConversion(existing);
        await this.writeConversionRow(
          exec,
          before,
          applyConversionMongoUpdate(before, { $set: row }),
        );
        return;
      }
      const now = new Date();
      const doc: Row = {
        conversion_id: conversionId,
        createdAt: now,
        updatedAt: now,
        ...row,
      };
      const { columns, values } = encodeConversionInsertColumns(doc, 0n, true);
      await exec.execute(pgSql`
        INSERT INTO ${this.conversionsTable} (${pgJoin(
          columns.map((c) => pgSql`${pgRaw(c)}`),
          ', ',
        )})
        VALUES (${pgJoin(values, ', ')})
      `);
    });
  }

  private async findOneConversionByAddress(
    address: Record<string, unknown>,
    exec: PgQueryExecutor = this.db,
    forUpdate = false,
  ): Promise<Row | null> {
    const clauses = addressSqlClauses(address);
    if (clauses.length === 0) return null;
    const lock = forUpdate ? pgRaw('FOR UPDATE') : pgRaw('');
    const raw = await exec.queryOne<Row>(pgSql`
      SELECT ${conversionSelectColumns()}
      FROM ${this.conversionsTable}
      WHERE ${pgJoin(clauses, ' AND ')}
      ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
      LIMIT 1
      ${lock}
    `);
    return raw ? decodeConversion(raw) : null;
  }

  private termsStore(): ConversionTermsStorePort {
    const store: ConversionTermsStorePort = {
      readUpsizeRow: async (
        address: StoredConversionAddress,
      ): Promise<UpsizeStampRow | null> => {
        const row = await this.findOneConversionByAddress(address);
        return row
          ? (selectPaths(row, UPSIZE_ROW_PATHS) as UpsizeStampRow)
          : null;
      },
      stampUpsizeOnce: async (
        id: unknown,
        snapshot: UpsizeStampSnapshot,
      ): Promise<boolean> => {
        const idHex = toObjectIdHex(id);
        return this.runTx(async (exec) => {
          const before = await this.findOneConversionByAddress(
            { _id: idHex },
            exec,
            true,
          );
          if (!before || before.upsize_window_matched !== undefined) {
            return false;
          }
          await this.writeConversionRow(
            exec,
            before,
            applyConversionMongoUpdate(before, { $set: snapshot as Row }),
          );
          return true;
        });
      },
      readTermsRow: async (
        address: StoredConversionAddress,
      ): Promise<TermsStampRow | null> => {
        const row = await this.findOneConversionByAddress(address);
        return row
          ? (selectPaths(row, TERMS_ROW_PATHS) as TermsStampRow)
          : null;
      },
      feeStructure: async (): Promise<FeeStructureRow | null> => {
        const row = await this.db.queryOne<Row>(pgSql`
          SELECT id, system, system_stored, system_kind, system_raw,
                 max_cap::text AS max_cap, max_cap_stored, max_cap_kind, max_cap_raw
          FROM ${this.feeRatesTable}
          LIMIT 1
        `);
        if (!row) return null;
        const out: Row = { _id: toObjectId(String(row.id)) };
        if (row.system_stored) {
          if (row.system_kind === 'null') out.system = null;
          else if (row.system_kind === 'text') out.system = row.system_raw;
          else if (row.system !== null) out.system = Number(row.system);
        }
        if (row.max_cap_stored) {
          if (row.max_cap_kind === 'null') out.max_cap = null;
          else if (row.max_cap_kind === 'text') out.max_cap = row.max_cap_raw;
          else if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
        }
        return out as FeeStructureRow;
      },
      memberRateRows: async (
        offerId: number,
      ): Promise<MemberRateOfferRow[]> => {
        const rows = await this.db.query<Row>(pgSql`
          SELECT id, offer_id::text AS offer_id, source,
                 commission_store::text AS commission_store,
                 commission_store_kind, commission_store_raw,
                 stored_null_keys
          FROM ${this.offersTable}
          WHERE offer_id = ${offerId}
        `);
        return rows.map((r) => {
          const nulls = new Set<string>(
            Array.isArray(r.stored_null_keys)
              ? (r.stored_null_keys as string[])
              : [],
          );
          const item: Row = { _id: toObjectId(String(r.id)) };
          if (r.offer_id !== null) item.offer_id = Number(r.offer_id);
          if (r.source !== null) item.source = String(r.source);
          else if (nulls.has('source')) item.source = null;
          if (r.commission_store_kind === 'raw') {
            item.commission_store = r.commission_store_raw;
          } else if (r.commission_store !== null) {
            item.commission_store = Number(r.commission_store);
          } else if (nulls.has('commission_store')) {
            item.commission_store = null;
          }
          return item as MemberRateOfferRow;
        });
      },
      stampTermsOnce: async (
        id: unknown,
        snapshot: TermsStampSnapshot,
      ): Promise<boolean> => {
        const idHex = toObjectIdHex(id);
        return this.runTx(async (exec) => {
          const before = await this.findOneConversionByAddress(
            { _id: idHex },
            exec,
            true,
          );
          if (!before || before.terms_fee_percent !== undefined) {
            return false;
          }
          await this.writeConversionRow(
            exec,
            before,
            applyConversionMongoUpdate(before, { $set: snapshot as Row }),
          );
          return true;
        });
      },
    };
    return store;
  }

  private offerMaxCapReader(): OfferMaxCapReader {
    return {
      find: (filter) => ({
        lean: async () => {
          const offerIn = (filter.offer_id as { $in?: unknown[] } | undefined)
            ?.$in;
          const ids = Array.isArray(offerIn)
            ? offerIn.map((n) => String(Number(n)))
            : [];
          if (ids.length === 0) return [];
          const rows = await this.db.query<Row>(pgSql`
              SELECT id, offer_id::text AS offer_id, offer_id_kind,
                     source, source_kind,
                     max_cap::text AS max_cap, max_cap_kind, max_cap_raw,
                     upsize_start_date, upsize_end_date, upsize_start_time,
                     upsize_end_time,
                     upsize_special_commission::text AS upsize_special_commission,
                     upsize_special_commission_kind, upsize_special_commission_raw,
                     upsize_max_cap::text AS upsize_max_cap,
                     upsize_max_cap_kind, upsize_max_cap_raw, upsize_max_cap_is_null,
                     upsize_all_product_types, upsize_product_types,
                     stored_null_keys
              FROM ${this.offersTable}
              WHERE offer_id = ANY(${ids}::bigint[])
                AND (offer_id_kind IS NULL OR offer_id_kind = 'number')
            `);
          return rows.map((r) => {
            const nulls = new Set<string>(
              Array.isArray(r.stored_null_keys)
                ? (r.stored_null_keys as string[])
                : [],
            );
            const out: Row = { _id: toObjectId(String(r.id)) };
            if (r.offer_id !== null) out.offer_id = Number(r.offer_id);
            if (r.source_kind === 'null' || nulls.has('source')) {
              out.source = null;
            } else if (r.source !== null) {
              out.source = String(r.source);
            }
            if (r.max_cap_kind === 'null' || nulls.has('max_cap')) {
              out.max_cap = null;
            } else if (r.max_cap_kind === 'raw') {
              out.max_cap = r.max_cap_raw;
            } else if (r.max_cap !== null) {
              out.max_cap = Number(r.max_cap);
            }
            if (
              r.upsize_special_commission_kind === 'null' ||
              nulls.has('upsize_special_commission')
            ) {
              out.upsize_special_commission = null;
            } else if (r.upsize_special_commission_kind === 'raw') {
              out.upsize_special_commission = r.upsize_special_commission_raw;
            } else if (r.upsize_special_commission !== null) {
              out.upsize_special_commission = Number(
                r.upsize_special_commission,
              );
            }
            for (const field of UPSIZE_MAX_CAP_FIELDS) {
              if (field === 'upsize_max_cap') {
                if (
                  r.upsize_max_cap_is_null ||
                  r.upsize_max_cap_kind === 'null' ||
                  nulls.has('upsize_max_cap')
                ) {
                  out.upsize_max_cap = null;
                } else if (r.upsize_max_cap_kind === 'raw') {
                  out.upsize_max_cap = r.upsize_max_cap_raw;
                } else if (r.upsize_max_cap !== null) {
                  out.upsize_max_cap = Number(r.upsize_max_cap);
                }
                continue;
              }
              const v = r[field];
              if (v !== null && v !== undefined) {
                out[field] = v;
              } else if (nulls.has(field)) {
                out[field] = null;
              }
            }
            return out;
          });
        },
      }),
    };
  }

  private termsHistoryReader(): BrandTermsVersionReader {
    const exec = toPgExecutor(this.termsPool);
    const table = this.termsTable;
    return {
      findOne(filter) {
        return {
          async lean() {
            const scope = String(filter.scope ?? '');
            const gt = (filter.effective_from as { $gt?: Date } | undefined)
              ?.$gt;
            const clauses: PgSqlFragment[] = [pgSql`scope = ${scope}`];
            if (gt instanceof Date) {
              clauses.push(
                pgSql`effective_from_kind = 'date' AND effective_from > ${utcDateBind(gt)}`,
              );
            }
            if ('offer_source' in filter && filter.offer_source !== undefined) {
              clauses.push(
                pgSql`offer_source = ${String(filter.offer_source)}`,
              );
            }
            if ('offer_id' in filter && filter.offer_id !== undefined) {
              clauses.push(
                pgSql`offer_id = ${Number(filter.offer_id)}::numeric`,
              );
            }
            const row = await exec.queryOne<{
              id: string;
              effective_from: string | null;
              before: Row | null;
            }>(pgSql`
              SELECT id, ${utcIsoSelect('effective_from', 'effective_from')}, before
              FROM ${table}
              WHERE ${pgJoin(clauses, ' AND ')}
              ORDER BY effective_from ASC, id COLLATE "C" ASC
              LIMIT 1
            `);
            if (!row) return null;
            const out: Row = { _id: toObjectId(String(row.id)) };
            if (row.before !== null) out.before = row.before;
            const ef = parseUtcDate(row.effective_from);
            if (ef) out.effective_from = ef;
            return out;
          },
        };
      },
    };
  }

  async stampUpsizeSnapshot(
    conversion: StoredConversionRow,
    enforceFrom: Date | null,
  ): Promise<UpsizeSnapshotOutcome> {
    return stampUpsizeMaxCapSnapshot(
      {
        store: this.termsStore(),
        offerModel: this.offerMaxCapReader(),
        enforceFrom,
      },
      conversion,
    );
  }

  async stampPurchaseTerms(
    conversion: StoredConversionRow,
    firstStoredFrom: Date,
    warn: (message: string) => void,
  ): Promise<PurchaseTermsOutcome> {
    return stampPurchaseTermsSnapshot(
      {
        store: this.termsStore(),
        offerModel: this.offerMaxCapReader(),
        termsVersionModel: this.termsHistoryReader(),
        warn,
      },
      conversion,
      { firstStoredFrom },
    );
  }

  hasActivationEvents(): boolean {
    return true;
  }

  async lockConfirmedCashback(
    conversion: StoredConversionRow,
    stage: CashbackLockStage,
    logger: CashbackLockLogger,
    failClosed: boolean,
    tx?: TransactionToken | null,
  ): Promise<void> {
    const txExec =
      tx &&
      typeof tx === 'object' &&
      (tx as { kind?: unknown }).kind === 'transaction-token'
        ? executorForTx(this.pool, tx)
        : null;
    const conversionModel = {
      findOne: (filter: Row) => ({
        lean: async () => {
          const row = await this.findOneConversionByAddress(
            filter,
            txExec ?? undefined,
          );
          return row ? selectPaths(row, LOCK_READ_PATHS) : null;
        },
      }),
      updateOne: async (filter: Row, update: Row) => {
        const applyUpdate = async (exec: PgQueryExecutor) => {
          const idVal = filter._id;
          const before = await this.findOneConversionByAddress(
            idVal !== undefined ? { _id: idVal } : filter,
            exec,
            true,
          );
          if (!before || !matchesMongoFilter(before, filter)) {
            return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
          }
          await this.writeConversionRow(
            exec,
            before,
            applyConversionMongoUpdate(before, update),
          );
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
        };
        return txExec ? applyUpdate(txExec) : this.runTx(applyUpdate);
      },
    };
    const feeRateModel = {
      findOne: () => ({
        lean: () => this.termsStore().feeStructure(),
      }),
    };
    await lockConfirmedCashbackAndLog(
      {
        conversionModel: conversionModel as never,
        feeRateModel: feeRateModel as never,
      },
      conversion,
      stage,
      logger,
      { failClosed },
    );
  }

  async applyPartnerReversal(
    conversion: StoredConversionRow,
    notice: PartnerReversalNotice,
    tx?: TransactionToken | null,
  ): Promise<PartnerReversalVerdict> {
    const txExec =
      tx &&
      typeof tx === 'object' &&
      (tx as { kind?: unknown }).kind === 'transaction-token'
        ? executorForTx(this.pool, tx)
        : null;
    const dbExec = txExec ?? this.db;
    const conversionModel = {
      findOne: (filter: Row) => ({
        lean: async () =>
          this.findOneConversionByAddress(filter, txExec ?? undefined),
      }),
      updateOne: async (filter: Row, update: Row) => {
        const applyUpdate = async (exec: PgQueryExecutor) => {
          const before = await this.findOneConversionByAddress(
            filter._id !== undefined ? { _id: filter._id } : filter,
            exec,
            true,
          );
          if (!before || !matchesMongoFilter(before, filter)) {
            return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
          }
          await this.writeConversionRow(
            exec,
            before,
            applyConversionMongoUpdate(before, update),
          );
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
        };
        return txExec ? applyUpdate(txExec) : this.runTx(applyUpdate);
      },
    };
    const feeRateModel = {
      findOne: () => ({
        lean: () => this.termsStore().feeStructure(),
      }),
    };
    const walletAdjustmentModel = {
      findOne: (filter: Row) => ({
        lean: () => findPgWalletAdjustmentLine(dbExec, this.schema, filter),
      }),
      create: async (docs: Row | Row[]) => {
        const list = Array.isArray(docs) ? docs : [docs];
        const withTimes = list.map((d) => ({
          createdAt: d.createdAt ?? new Date(),
          updatedAt: d.updatedAt ?? new Date(),
          ...d,
        }));
        try {
          await storePgWalletAdjustmentRows(dbExec, this.schema, withTimes);
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            // Inside a PG transaction, 23505 aborts the transaction; rethrow so
            // ConversionLifecycleService's hookDuplicate retry runs on a fresh tx.
            if (txExec) throw error;
            throw Object.assign(
              new Error(
                error instanceof Error ? error.message : 'duplicate key error',
              ),
              // partner-reversal-line.ts checks Mongo duplicate-key error code on walletAdjustmentModel.create
              { code: 10_000 + 1_000 },
            );
          }
          throw error;
        }
        return withTimes;
      },
    };
    const userModel = {
      findById: (id: unknown) => {
        const load = async () => {
          const idHex = toObjectIdHex(id);
          const row = await dbExec.queryOne<{
            id: string;
            merged_into_user_id: string | null;
            merged_into_user_id_raw: unknown;
            stored_null_keys: string[] | null;
          }>(pgSql`
              SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
              FROM ${this.usersTable}
              WHERE id = ${idHex}
              LIMIT 1
            `);
          if (!row) return null;
          const out: Row = { _id: toObjectId(row.id) };
          if (row.stored_null_keys?.includes('merged_into_user_id')) {
            out.merged_into_user_id = null;
          } else if (
            row.merged_into_user_id_raw !== null &&
            row.merged_into_user_id_raw !== undefined
          ) {
            out.merged_into_user_id = decodeJsonValue(
              row.merged_into_user_id_raw,
            );
          } else if (row.merged_into_user_id) {
            out.merged_into_user_id = toObjectId(row.merged_into_user_id);
          }
          return out;
        };
        const promise = load();
        const queryLike = Object.assign(promise, {
          lean: () => promise,
          select: () => queryLike,
          session: () => queryLike,
        });
        return queryLike;
      },
    } as unknown as Pick<Model<User>, 'findById'>;

    return applyPartnerReversal(
      {
        conversionModel: conversionModel as never,
        offerModel: this.offerMaxCapReader() as never,
        feeRateModel: feeRateModel as never,
        walletAdjustmentModel: walletAdjustmentModel as never,
        userModel,
      },
      conversion,
      notice,
    );
  }

  async recordHoldKeep(
    conversionId: unknown,
    keep: HoldKeepWrite,
    tx: TransactionToken | ClientSession | null,
  ): Promise<boolean> {
    const keepFilter = {
      conversion_status: QUARANTINE_STATUS,
      flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
      [HOLD_RELEASE_FIELD]: { $exists: false },
      ...NOT_KEPT_FILTER,
    };
    const execute = async (exec: PgQueryExecutor): Promise<boolean> => {
      const raws = await exec.query<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        FOR UPDATE
      `);
      for (const raw of raws) {
        const stored = decodeConversion(raw);
        if (!matchesMongoFilter(stored, keepFilter)) continue;
        const record: HoldKeepRecord = {
          at: keep.now,
          by: keep.keptBy,
          note: keep.note,
        };
        await this.writeConversionRow(
          exec,
          stored,
          applyConversionMongoUpdate(stored, {
            $set: {
              [HOLD_KEEP_FIELD]: record,
              'raw.hold_kept_at': keep.now.toISOString(),
              'raw.hold_kept_by': keep.keptBy,
              'raw.hold_kept_note': keep.note,
            },
          }),
        );
        return true;
      }
      return false;
    };
    if (
      tx &&
      typeof tx === 'object' &&
      (tx as { kind?: unknown }).kind === 'transaction-token'
    ) {
      return execute(executorForTx(this.pool, tx));
    }
    return this.runTx(execute);
  }

  async recordHoldKeepNote(
    conversionId: unknown,
    change: HoldKeepNoteWrite,
    tx: TransactionToken | ClientSession | null,
  ): Promise<boolean> {
    const noteChange: HoldKeepNoteChange = {
      note: change.note,
      by: change.by,
      at: change.now,
    };
    const filter = change.legacy
      ? {
          conversion_status: QUARANTINE_STATUS,
          flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
          [HOLD_RELEASE_FIELD]: { $exists: false },
          [HOLD_KEEP_FIELD]: { $exists: false },
          'raw.hold_kept_at': { $exists: true },
        }
      : {
          conversion_status: QUARANTINE_STATUS,
          flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
          [HOLD_RELEASE_FIELD]: { $exists: false },
          [HOLD_KEEP_FIELD]: { $type: 'object' },
          [`${HOLD_KEEP_FIELD}.version`]:
            change.version === 0 ? { $exists: false } : change.version,
        };
    const update = change.legacy
      ? {
          $set: {
            [HOLD_KEEP_FIELD]: {
              ...change.legacy,
              note_change: noteChange,
              version: 1,
            },
          },
        }
      : {
          $set: {
            [`${HOLD_KEEP_FIELD}.note_change`]: noteChange,
            [`${HOLD_KEEP_FIELD}.version`]: change.version + 1,
          },
        };
    const execute = async (exec: PgQueryExecutor): Promise<boolean> => {
      const raws = await exec.query<Row>(pgSql`
        SELECT ${conversionSelectColumns()}
        FROM ${this.conversionsTable}
        WHERE ${conversionIdSql(conversionId)}
        ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
        FOR UPDATE
      `);
      for (const raw of raws) {
        const stored = decodeConversion(raw);
        if (!matchesMongoFilter(stored, filter)) continue;
        await this.writeConversionRow(
          exec,
          stored,
          applyConversionMongoUpdate(stored, update),
        );
        return true;
      }
      return false;
    };
    if (
      tx &&
      typeof tx === 'object' &&
      (tx as { kind?: unknown }).kind === 'transaction-token'
    ) {
      return execute(executorForTx(this.pool, tx));
    }
    return this.runTx(execute);
  }
}
