import { randomBytes } from 'node:crypto';

import {
  pgRaw,
  pgSql,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  resolveMergedUserId,
  type MergeLinkRow,
} from 'src/user/merged-account';
import {
  conversionOfferJoin,
  isManualCatalogConversion,
  type OfferCapFields,
} from 'src/withdraw/conversion-offer-identity.util';
import { payoutRecordFromConversion } from 'src/withdraw/payout-record';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

export const DAY_MS = 86_400_000;
export const HEX_24_RE = /^[0-9a-f]{24}$/i;

export type PgRow = Record<string, unknown>;

export const CONVERSION_SELECT_COLUMNS = pgRaw(`
  id,
  conversion_id,
  conversion_id_kind,
  conversion_id_raw,
  provider_conversion_id,
  provider_account,
  offer_id,
  offer_id_raw,
  catalog_offer_id,
  catalog_offer_source,
  catalog_max_cap,
  catalog_currency,
  catalog_policy_version,
  offer_name,
  market,
  merchant_id,
  merchant_id_raw,
  source,
  source_kind,
  network_account,
  aff_sub1,
  aff_sub2,
  aff_sub3,
  aff_sub4,
  aff_sub5,
  tap_id,
  tap_id_raw,
  tap_occurred_at,
  tap_partner,
  tap_flow,
  tap_client_platform,
  tap_client_version,
  user_id,
  user_id_kind,
  user_id_raw,
  merged_from_user_id,
  attribution_source,
  activation_event_id,
  activation_event_id_kind,
  activation_event_id_raw,
  adv_sub1,
  adv_sub2,
  adv_sub3,
  adv_sub4,
  adv_sub5,
  order_number_keys,
  conversion_status,
  conversion_status_raw,
  partner_status,
  partner_paid_at,
  partner_approved_at,
  partner_reversal_open_at,
  partner_reversal_count,
  datetime_conversion,
  datetime_conversion_kind,
  datetime_conversion_raw,
  upsize_window_matched,
  upsize_window_matched_is_null,
  upsize_max_cap_snapshot,
  upsize_snapshot_at,
  terms_fee_percent,
  terms_fee_percent_is_null,
  terms_max_cap,
  terms_member_rate,
  terms_snapshot_at,
  locked_cashback,
  locked_cashback_kind,
  locked_cashback_raw,
  locked_payout,
  locked_at,
  affiliate_remarks,
  rejection_reason_type,
  currency,
  sale_amount,
  sale_amount_kind,
  sale_amount_raw,
  payout,
  payout_kind,
  payout_raw,
  base_payout,
  bonus_payout,
  original_currency,
  original_sale_amount,
  original_payout,
  original_base_payout,
  original_bonus_payout,
  ingest_fx_rate,
  ingest_fx_at,
  ingest_fx_pending,
  ingest_fx_source,
  ingest_fx_bot_day,
  ingest_fx_last_good,
  raw,
  add_point,
  add_point_raw,
  flagged,
  flagged_kind,
  flagged_raw,
  flag_reason,
  flag_reason_kind,
  flag_reason_raw,
  admin_flag_reason,
  flag_source,
  flag_source_kind,
  flag_source_raw,
  admin_flag_reason_flagged,
  hold_release,
  hold_keep,
  programme_cashback_held_at,
  cap_currency_held_at,
  lifecycle_transition_version,
  lifecycle_transition_id,
  lifecycle_occurred_at,
  lifecycle_ordering_key,
  lifecycle_payload_hash,
  quest_synthetic_reward,
  reward_idempotency_key,
  reward_idempotency_effect_hash,
  reward_idempotency_actor_id,
  admin_manual_effect_hash,
  quest_payout_key,
  referral_bonus_payout_key,
  referral_bonus_payout_key_kind,
  referral_bonus_payout_key_raw,
  referral_bonus_source_conversion_id,
  referral_bonus_source_conversion_id_kind,
  referral_bonus_source_conversion_id_raw,
  referral_bonus_settled_at,
  referral_bonus_void_reason,
  referral_bonus_slot_freed_at,
  referral_bonus_reversal_open_at,
  referral_bonus_reversal_count,
  referral_bonus_reversal_final_at,
  referral_bonus_dispatch_status,
  referral_bonus_dispatch_status_kind,
  referral_bonus_dispatch_status_raw,
  referral_bonus_dispatch_outcome,
  referral_bonus_dispatch_settled_at,
  referral_bonus_dispatch_attempts,
  referral_bonus_dispatch_last_error,
  referral_bonus_dispatch_next_attempt_at,
  referral_bonus_dispatch_percent,
  legacy_point_reconciliation_status,
  legacy_point_reconciliation_version,
  legacy_point_payout_key,
  legacy_point_amount,
  legacy_point_amount_is_null,
  legacy_point_reconciled_at,
  legacy_point_completed_at,
  legacy_point_reversal_key,
  legacy_point_reversed_at,
  legacy_point_balance_only,
  purchase_points_held_at,
  purchase_points_hold_reason,
  created_at,
  created_at_kind,
  created_at_raw,
  updated_at,
  updated_at_kind,
  updated_at_raw,
  stored_null_keys,
  stored_absent_keys,
  extra
`);

const DECIMAL_CONVERSION_COLUMNS = new Set<string>([
  'catalog_max_cap',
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
  'referral_bonus_dispatch_percent',
  'legacy_point_amount',
]);

const BIGINT_CONVERSION_COLUMNS = new Set<string>([
  'conversion_id',
  'offer_id',
  'catalog_offer_id',
  'merchant_id',
  'lifecycle_transition_version',
  'referral_bonus_source_conversion_id',
]);

const DATE_CONVERSION_COLUMNS = new Set<string>([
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
]);

const CONVERSION_KEY_RENAMES: Record<string, string> = {
  id: '_id',
  created_at: 'createdAt',
  updated_at: 'updatedAt',
};

const CONVERSION_INTERNAL_COLUMNS = new Set<string>([
  'conversion_id_kind',
  'conversion_id_raw',
  'offer_id_raw',
  'merchant_id_raw',
  'source_kind',
  'tap_id_raw',
  'user_id_kind',
  'user_id_raw',
  'activation_event_id_kind',
  'activation_event_id_raw',
  'conversion_status_raw',
  'datetime_conversion_kind',
  'datetime_conversion_raw',
  'upsize_window_matched_is_null',
  'terms_fee_percent_is_null',
  'locked_cashback_kind',
  'locked_cashback_raw',
  'sale_amount_kind',
  'sale_amount_raw',
  'payout_kind',
  'payout_raw',
  'add_point_raw',
  'flagged_kind',
  'flagged_raw',
  'flag_reason_kind',
  'flag_reason_raw',
  'flag_source_kind',
  'flag_source_raw',
  'referral_bonus_payout_key_kind',
  'referral_bonus_payout_key_raw',
  'referral_bonus_source_conversion_id_kind',
  'referral_bonus_source_conversion_id_raw',
  'referral_bonus_dispatch_status_kind',
  'referral_bonus_dispatch_status_raw',
  'legacy_point_amount_is_null',
  'created_at_kind',
  'created_at_raw',
  'updated_at_kind',
  'updated_at_raw',
  'stored_null_keys',
  'stored_absent_keys',
  'extra',
]);

export function parsePgNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function coerceDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function rawOverride(
  row: PgRow,
  kindCol: string | null,
  rawCol: string,
): { present: boolean; value: unknown } {
  if (kindCol && row[kindCol] === 'null') return { present: true, value: null };
  if (row[rawCol] !== null && row[rawCol] !== undefined) {
    if (kindCol && row[kindCol] === 'date' && typeof row[rawCol] === 'string') {
      const parsed = coerceDate(row[rawCol]);
      if (parsed) return { present: true, value: parsed };
    }
    return { present: true, value: row[rawCol] };
  }
  return { present: false, value: undefined };
}

/**
 * Reconstructs a conversion object from a PostgreSQL row with exact field
 * presence (`stored_absent_keys`, `stored_null_keys`, `*_kind`/`*_raw`, and
 * `extra`).
 */
export function rowToConversion(row: PgRow): PgRow {
  const nullKeys = new Set<string>(
    Array.isArray(row.stored_null_keys)
      ? (row.stored_null_keys as string[])
      : [],
  );
  const absentKeys = new Set<string>(
    Array.isArray(row.stored_absent_keys)
      ? (row.stored_absent_keys as string[])
      : [],
  );
  const extra =
    row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)
      ? (row.extra as PgRow)
      : null;

  const out: PgRow = {};

  for (const [col, val] of Object.entries(row)) {
    if (CONVERSION_INTERNAL_COLUMNS.has(col)) continue;
    const outKey = CONVERSION_KEY_RENAMES[col] ?? col;

    if (absentKeys.has(col) || absentKeys.has(outKey)) continue;

    if (col === 'upsize_window_matched' && row.upsize_window_matched_is_null) {
      out[outKey] = null;
      continue;
    }
    if (col === 'terms_fee_percent' && row.terms_fee_percent_is_null) {
      out[outKey] = null;
      continue;
    }
    if (col === 'legacy_point_amount' && row.legacy_point_amount_is_null) {
      out[outKey] = null;
      continue;
    }

    if (nullKeys.has(col) || nullKeys.has(outKey)) {
      out[outKey] = null;
      continue;
    }

    if (val === null || val === undefined) {
      // Check raw override columns even if base column is null (e.g. non-schema type)
      if (
        col === 'add_point' &&
        row.add_point_raw !== null &&
        row.add_point_raw !== undefined
      ) {
        out.add_point = row.add_point_raw;
      } else if (
        col === 'user_id' &&
        row.user_id_kind !== null &&
        row.user_id_kind !== undefined
      ) {
        const over = rawOverride(row, 'user_id_kind', 'user_id_raw');
        if (over.present) out.user_id = over.value;
      } else if (
        col === 'referral_bonus_dispatch_status' &&
        row.referral_bonus_dispatch_status_raw !== null &&
        row.referral_bonus_dispatch_status_raw !== undefined
      ) {
        out.referral_bonus_dispatch_status =
          row.referral_bonus_dispatch_status_raw;
      }
      continue;
    }

    // Raw override checks when non-standard types are stored alongside base column
    if (col === 'payout' && row.payout_kind && row.payout_kind !== 'number') {
      out.payout = row.payout_raw;
      continue;
    }
    if (
      col === 'sale_amount' &&
      row.sale_amount_kind &&
      row.sale_amount_kind !== 'number'
    ) {
      out.sale_amount = row.sale_amount_raw;
      continue;
    }
    if (
      col === 'conversion_id' &&
      row.conversion_id_kind &&
      row.conversion_id_kind !== 'number'
    ) {
      out.conversion_id = row.conversion_id_raw;
      continue;
    }
    if (
      col === 'datetime_conversion' &&
      row.datetime_conversion_kind &&
      row.datetime_conversion_kind !== 'date'
    ) {
      out.datetime_conversion = row.datetime_conversion_raw;
      continue;
    }
    if (
      col === 'created_at' &&
      row.created_at_kind &&
      row.created_at_kind !== 'date'
    ) {
      out.createdAt = row.created_at_raw;
      continue;
    }
    if (
      col === 'updated_at' &&
      row.updated_at_kind &&
      row.updated_at_kind !== 'date'
    ) {
      out.updatedAt = row.updated_at_raw;
      continue;
    }

    if (
      DECIMAL_CONVERSION_COLUMNS.has(col) ||
      BIGINT_CONVERSION_COLUMNS.has(col)
    ) {
      const n = parsePgNumber(val);
      out[outKey] = n ?? val;
      continue;
    }
    if (DATE_CONVERSION_COLUMNS.has(col)) {
      out[outKey] = coerceDate(val) ?? val;
      continue;
    }
    out[outKey] = val;
  }

  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      out[k] = v;
    }
  }

  return out;
}

export function rowToReferralPayout(row: PgRow): PgRow {
  const out: PgRow = {
    _id: String(row.id),
    referrer_id: String(row.referrer_id),
    referee_id: String(row.referee_id),
    source_conversion_id:
      parsePgNumber(row.source_conversion_id) ?? row.source_conversion_id,
    source_payout_key: row.source_payout_key,
    source_amount: parsePgNumber(row.source_amount) ?? row.source_amount,
    percent: parsePgNumber(row.percent) ?? row.percent,
    bonus_amount: parsePgNumber(row.bonus_amount) ?? row.bonus_amount,
    idempotency_key: row.idempotency_key,
  };
  if (
    row.source_net_cashback !== null &&
    row.source_net_cashback !== undefined
  ) {
    out.source_net_cashback = parsePgNumber(row.source_net_cashback);
  }
  if (row.voided_at !== null && row.voided_at !== undefined) {
    out.voided_at = coerceDate(row.voided_at);
  }
  if (row.paid_at !== null && row.paid_at !== undefined) {
    out.paid_at = coerceDate(row.paid_at);
  }
  if (row.created_at !== null && row.created_at !== undefined) {
    out.createdAt = coerceDate(row.created_at);
  }
  if (row.updated_at !== null && row.updated_at !== undefined) {
    out.updatedAt = coerceDate(row.updated_at);
  }
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out;
}

export function rowToWalletAdjustment(row: PgRow): PgRow {
  const nullKeys = new Set<string>(
    Array.isArray(row.stored_null_keys)
      ? (row.stored_null_keys as string[])
      : [],
  );
  const out: PgRow = {
    _id: String(row.id),
    user_id: String(row.user_id),
    type: row.type,
    amount: parsePgNumber(row.amount) ?? row.amount,
    reason: row.reason,
    admin_id: row.admin_id,
    admin_name: row.admin_name,
    idempotency_key: row.idempotency_key,
    idempotency_effect_hash: row.idempotency_effect_hash,
  };
  if (row.currency !== null && row.currency !== undefined) {
    out.currency = row.currency;
  } else if (nullKeys.has('currency')) {
    out.currency = null;
  }
  if (row.reward_kind !== null && row.reward_kind !== undefined) {
    out.reward_kind = row.reward_kind;
  }
  if (row.reference !== null && row.reference !== undefined) {
    out.reference = row.reference;
  }
  if (row.partner_reversal_kind) {
    const partnerReversal: PgRow = {
      kind: row.partner_reversal_kind,
      conversion_object_id: row.partner_reversal_conversion_object_id,
      conversion_id: row.partner_reversal_conversion_id,
      source: row.partner_reversal_source,
      episode:
        parsePgNumber(row.partner_reversal_episode) ??
        row.partner_reversal_episode,
      partner_status: row.partner_reversal_partner_status,
      brand: row.partner_reversal_brand,
    };
    if (
      row.partner_reversal_subject !== null &&
      row.partner_reversal_subject !== undefined
    ) {
      partnerReversal.subject = row.partner_reversal_subject;
    }
    if (
      row.partner_reversal_bonus_conversion_object_id !== null &&
      row.partner_reversal_bonus_conversion_object_id !== undefined
    ) {
      partnerReversal.bonus_conversion_object_id =
        row.partner_reversal_bonus_conversion_object_id;
    }
    if (
      row.partner_reversal_final !== null &&
      row.partner_reversal_final !== undefined
    ) {
      partnerReversal.final = row.partner_reversal_final;
    }
    if (
      row.partner_reversal_reason_type !== null &&
      row.partner_reversal_reason_type !== undefined
    ) {
      partnerReversal.reason_type = row.partner_reversal_reason_type;
    }
    out.partner_reversal = partnerReversal;
  } else if (row.partner_reversal_raw) {
    out.partner_reversal = row.partner_reversal_raw;
  }
  if (row.created_at !== null && row.created_at !== undefined) {
    out.createdAt = coerceDate(row.created_at);
  }
  if (row.updated_at !== null && row.updated_at !== undefined) {
    out.updatedAt = coerceDate(row.updated_at);
  }
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out;
}

export function buildApprovalOrPurchaseWindowClause(
  cutoffIso: string,
  nowIso: string,
): PgSqlFragment {
  return pgSql`(
    (
      c.lifecycle_occurred_at IS NOT NULL
      AND NOT ('lifecycle_occurred_at' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
      AND c.lifecycle_occurred_at >= ${cutoffIso}::timestamptz
      AND c.lifecycle_occurred_at < ${nowIso}::timestamptz
    )
    OR (
      c.lifecycle_occurred_at IS NULL
      AND NOT ('lifecycle_occurred_at' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
      AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_absent_keys, ARRAY[]::text[])))
      AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
      AND (c.datetime_conversion_kind IS NULL OR c.datetime_conversion_kind = 'date')
      AND c.datetime_conversion >= ${cutoffIso}::timestamptz
      AND c.datetime_conversion < ${nowIso}::timestamptz
    )
  )`;
}

function buildPurchaseDateWindowClause(
  fromIso: string,
  untilIso: string,
): PgSqlFragment {
  return pgSql`(
    NOT ('datetime_conversion' = ANY(COALESCE(c.stored_absent_keys, ARRAY[]::text[])))
    AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_null_keys, ARRAY[]::text[])))
    AND (c.datetime_conversion_kind IS NULL OR c.datetime_conversion_kind = 'date')
    AND c.datetime_conversion >= ${fromIso}::timestamptz
    AND c.datetime_conversion < ${untilIso}::timestamptz
  )`;
}

export function buildPurchaseScanWindowClause(
  scan:
    | { window: 'purchase_date'; from: Date; until: Date }
    | { window: 'approval'; now: Date; windowDays: number },
): PgSqlFragment {
  if (scan.window === 'purchase_date') {
    return buildPurchaseDateWindowClause(
      scan.from.toISOString(),
      scan.until.toISOString(),
    );
  }
  const days = Math.max(1, Math.floor(scan.windowDays));
  const cutoffIso = new Date(scan.now.getTime() - days * DAY_MS).toISOString();
  const nowIso = scan.now.toISOString();
  return buildApprovalOrPurchaseWindowClause(cutoffIso, nowIso);
}

async function loadMergeLinkRowPg(
  db: PgQueryExecutor,
  usersTable: PgRawSql,
  userId: string,
): Promise<MergeLinkRow | null> {
  const row = await db.queryOne<{
    id: string;
    merged_into_user_id: string | null;
    merged_into_user_id_raw: unknown;
    stored_null_keys: string[] | null;
  }>(
    pgSql`SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
          FROM ${usersTable}
          WHERE id = ${userId.toLowerCase()}
          LIMIT 1`,
  );
  if (!row) return null;
  const nullKeys = new Set(row.stored_null_keys ?? []);
  let pointer: unknown = row.merged_into_user_id;
  if (nullKeys.has('merged_into_user_id')) {
    pointer = null;
  } else if (
    row.merged_into_user_id_raw !== null &&
    row.merged_into_user_id_raw !== undefined
  ) {
    pointer = row.merged_into_user_id_raw;
  } else if (pointer === null) {
    pointer = undefined;
  }
  return {
    _id: row.id,
    merged_into_user_id: pointer,
  };
}

export async function resolveRefereePg(
  db: PgQueryExecutor,
  usersTable: PgRawSql,
  refereeUserId: string,
): Promise<{
  referrerId: string | null;
  joinedAt: Date | null;
  bonusStamp: boolean | null;
  refereeKeptId: string;
}> {
  const row = await db.queryOne<{
    id: string;
    referred_by: string | null;
    referred_by_raw: unknown;
    created_at: Date | string | null;
    created_at_raw: unknown;
    referral_bonus_eligible: boolean | null;
    merged_into_user_id: string | null;
    merged_into_user_id_raw: unknown;
    stored_null_keys: string[] | null;
    extra: PgRow | null;
  }>(
    pgSql`SELECT id, referred_by, referred_by_raw, created_at, created_at_raw,
                 referral_bonus_eligible, merged_into_user_id,
                 merged_into_user_id_raw, stored_null_keys, extra
          FROM ${usersTable}
          WHERE id = ${refereeUserId.toLowerCase()}
          LIMIT 1`,
  );
  const rawReferredBy =
    row?.referred_by_raw !== null && row?.referred_by_raw !== undefined
      ? row.referred_by_raw
      : row?.referred_by;
  const trimmed = typeof rawReferredBy === 'string' ? rawReferredBy.trim() : '';

  const loader = async (id: { toHexString(): string }) =>
    loadMergeLinkRowPg(db, usersTable, id.toHexString());

  let referrerId: string | null = null;
  if (trimmed) {
    if (HEX_24_RE.test(trimmed)) {
      const kept = await resolveMergedUserId(trimmed, loader);
      referrerId = kept.toHexString();
    } else {
      referrerId = trimmed;
    }
  }

  let refereeKeptId = refereeUserId;
  const hasPointer =
    row &&
    (row.merged_into_user_id !== null ||
      (row.merged_into_user_id_raw !== null &&
        row.merged_into_user_id_raw !== undefined));
  if (hasPointer) {
    const kept = await resolveMergedUserId(refereeUserId, loader);
    refereeKeptId = kept.toHexString();
  }

  const joinedAt =
    coerceDate(
      row?.extra?.createdAt ?? row?.created_at_raw ?? row?.created_at,
    ) ?? null;

  return {
    referrerId,
    joinedAt,
    bonusStamp:
      typeof row?.referral_bonus_eligible === 'boolean'
        ? row.referral_bonus_eligible
        : null,
    refereeKeptId,
  };
}

export async function upsertPayoutRecordFromConversionPg(
  db: PgQueryExecutor,
  conversionsTable: PgRawSql,
  payoutRecordsTable: PgRawSql,
  payoutKey: string,
): Promise<void> {
  if (process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED !== '1') return;
  try {
    const convRow = await db.queryOne<PgRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
            FROM ${conversionsTable}
            WHERE referral_bonus_payout_key = ${payoutKey}
            LIMIT 1`,
    );
    if (!convRow) return;
    const conv = rowToConversion(convRow);
    const built = payoutRecordFromConversion(conv as never);
    if (!built.ok) return;
    const draft = built.draft;
    const nowIso = new Date().toISOString();
    const id = randomBytes(12).toString('hex');
    const amountStr =
      typeof draft.amount === 'object' &&
      draft.amount !== null &&
      'toString' in draft.amount
        ? (draft.amount as { toString(): string }).toString()
        : String(draft.amount);
    const occurredAtIso =
      coerceDate(draft.occurred_at)?.toISOString() ?? nowIso;
    const originId = String(draft.origin_id).toLowerCase();
    const userId = String(draft.user_id).toLowerCase();
    const sourceConvId =
      draft.source_conversion_id !== undefined &&
      draft.source_conversion_id !== null
        ? String(draft.source_conversion_id)
        : null;

    await db.execute(
      pgSql`INSERT INTO ${payoutRecordsTable} (
              id, record_type, kind, user_id, amount, currency, status,
              occurred_at, origin_collection, origin_id, origin_key,
              source_conversion_id, first_synced_at, last_synced_at
            ) VALUES (
              ${id}, ${draft.record_type}, ${draft.kind}, ${userId},
              ${amountStr}::numeric, ${draft.currency}, ${draft.status},
              ${occurredAtIso}::timestamptz, ${draft.origin_collection},
              ${originId}, ${draft.origin_key ?? null},
              ${sourceConvId}::bigint, ${nowIso}::timestamptz, ${nowIso}::timestamptz
            )
            ON CONFLICT (origin_collection, origin_id) DO UPDATE SET
              status = EXCLUDED.status,
              kind = EXCLUDED.kind,
              last_synced_at = EXCLUDED.last_synced_at`,
    );
  } catch {
    // Dual write is best-effort and never breaks the source write (e.g., if
    // referral payout record invariants aren't met yet).
  }
}

export async function upsertPayoutRecordByConversionIdPg(
  db: PgQueryExecutor,
  conversionsTable: PgRawSql,
  payoutRecordsTable: PgRawSql,
  conversionIdHex: string,
): Promise<void> {
  if (process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED !== '1') return;
  try {
    const convRow = await db.queryOne<PgRow>(
      pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
            FROM ${conversionsTable}
            WHERE id = ${conversionIdHex.toLowerCase()}
            LIMIT 1`,
    );
    if (!convRow) return;
    const conv = rowToConversion(convRow);
    const built = payoutRecordFromConversion(conv as never);
    if (!built.ok) return;
    const draft = built.draft;
    const nowIso = new Date().toISOString();
    const id = randomBytes(12).toString('hex');
    const amountStr =
      typeof draft.amount === 'object' &&
      draft.amount !== null &&
      'toString' in draft.amount
        ? (draft.amount as { toString(): string }).toString()
        : String(draft.amount);
    const occurredAtIso =
      coerceDate(draft.occurred_at)?.toISOString() ?? nowIso;
    const originId = String(draft.origin_id).toLowerCase();
    const userId = String(draft.user_id).toLowerCase();
    const sourceConvId =
      draft.source_conversion_id !== undefined &&
      draft.source_conversion_id !== null
        ? String(draft.source_conversion_id)
        : null;

    await db.execute(
      pgSql`INSERT INTO ${payoutRecordsTable} (
              id, record_type, kind, user_id, amount, currency, status,
              occurred_at, origin_collection, origin_id, origin_key,
              source_conversion_id, first_synced_at, last_synced_at
            ) VALUES (
              ${id}, ${draft.record_type}, ${draft.kind}, ${userId},
              ${amountStr}::numeric, ${draft.currency}, ${draft.status},
              ${occurredAtIso}::timestamptz, ${draft.origin_collection},
              ${originId}, ${draft.origin_key ?? null},
              ${sourceConvId}::bigint, ${nowIso}::timestamptz, ${nowIso}::timestamptz
            )
            ON CONFLICT (origin_collection, origin_id) DO UPDATE SET
              status = EXCLUDED.status,
              kind = EXCLUDED.kind,
              last_synced_at = EXCLUDED.last_synced_at`,
    );
  } catch {
    // Best-effort dual write.
  }
}

export async function loadOfferMaxCapIndexPg(
  db: PgQueryExecutor,
  offersTable: PgRawSql,
  conversions: readonly Record<string, unknown>[],
): Promise<Map<string, OfferCapFields>> {
  const joins = new Map<string, { source: string; offerId: number }>();
  for (const conversion of conversions) {
    if (isManualCatalogConversion(conversion)) continue;
    const join = conversionOfferJoin(conversion);
    if (join && !joins.has(join.key)) {
      const source =
        typeof conversion.source === 'string' && conversion.source.trim()
          ? conversion.source.trim().toLowerCase()
          : 'involve';
      joins.set(join.key, { source, offerId: join.offerId });
    }
  }
  const index = new Map<string, OfferCapFields>();
  if (joins.size === 0) return index;

  const uniqueSources = [...new Set([...joins.values()].map((j) => j.source))];
  const uniqueOfferIds = [
    ...new Set([...joins.values()].map((j) => String(j.offerId))),
  ];

  const rows = await db.query<{
    source: string | null;
    offer_id: string | number | null;
    max_cap: string | number | null;
    upsize_start_date: string | null;
    upsize_end_date: string | null;
    upsize_start_time: string | null;
    upsize_end_time: string | null;
    upsize_max_cap: string | number | null;
  }>(
    pgSql`SELECT source, offer_id, max_cap,
                 upsize_start_date, upsize_end_date,
                 upsize_start_time, upsize_end_time,
                 upsize_max_cap
          FROM ${offersTable}
          WHERE source = ANY(${uniqueSources}::text[])
            AND offer_id = ANY(${uniqueOfferIds}::bigint[])`,
  );

  for (const row of rows) {
    if (row.offer_id === null || row.offer_id === undefined) continue;
    const join = conversionOfferJoin({
      source: row.source,
      offer_id: parsePgNumber(row.offer_id) ?? row.offer_id,
    });
    if (!join || !joins.has(join.key)) continue;

    const caps: OfferCapFields = {};
    const maxCap = parsePgNumber(row.max_cap);
    if (maxCap !== null) caps.max_cap = maxCap;
    const upsizeMaxCap = parsePgNumber(row.upsize_max_cap);
    if (upsizeMaxCap !== null) caps.upsize_max_cap = upsizeMaxCap;
    if (row.upsize_start_date !== null)
      caps.upsize_start_date = row.upsize_start_date;
    if (row.upsize_end_date !== null)
      caps.upsize_end_date = row.upsize_end_date;
    if (row.upsize_start_time !== null)
      caps.upsize_start_time = row.upsize_start_time;
    if (row.upsize_end_time !== null)
      caps.upsize_end_time = row.upsize_end_time;
    index.set(join.key, caps);
  }
  return index;
}

export async function readFriendOrdersByPayoutKeyPg(
  db: PgQueryExecutor,
  conversionsTable: PgRawSql,
  payoutKeys: readonly string[],
): Promise<Map<string, PgRow[]>> {
  const byKey = new Map<string, PgRow[]>();
  const unique = [...new Set(payoutKeys.filter(Boolean))];
  if (unique.length === 0) return byKey;

  const rows = await db.query<PgRow>(
    pgSql`SELECT ${CONVERSION_SELECT_COLUMNS}
          FROM ${conversionsTable}
          WHERE legacy_point_payout_key = ANY(${unique}::text[])`,
  );
  for (const rawRow of rows) {
    const doc = rowToConversion(rawRow);
    const key = doc.legacy_point_payout_key;
    const convId = parsePgNumber(doc.conversion_id);
    if (typeof key !== 'string' || !key || convId === null) continue;
    const pairKey = JSON.stringify([convId, key]);
    const bucket = byKey.get(pairKey) ?? [];
    bucket.push(doc);
    byKey.set(pairKey, bucket);
  }
  return byKey;
}

export function excludeSyntheticPayoutConversionsClause(): PgSqlFragment {
  return pgSql`(
    (c.quest_synthetic_reward IS NOT TRUE)
    AND c.offer_name NOT IN (${QUEST_REWARD_OFFER_NAME}, ${REFERRAL_BONUS_OFFER_NAME})
  )`;
}
