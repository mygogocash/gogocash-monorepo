import { Types } from 'mongoose';

import { DEFAULT_MARKET } from 'src/utils/market';
import { escapeRegexLiteral } from 'src/common/escape-regex';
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
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { MISSING_ORDER_PARTNER_ANSWER_DAYS } from 'src/offer/missing-order-claim-window';
import { MERCHANT_ORDER_ADV_SUB_FIELDS } from 'src/quest-task-engine/merchant-order-claim';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import {
  MissingOrdersPort,
  type MissingOrderActivationRow,
  type MissingOrderCashbackOfferKey,
  type MissingOrderCashbackOfferRow,
  type MissingOrderClaimCriteria,
  type MissingOrderClaimOrder,
  type MissingOrderClaimRow,
  type MissingOrderConversionRow,
  type MissingOrderFailedTapRow,
  type MissingOrderFeeRateRow,
  type MissingOrderLinkTapRow,
  type MissingOrderMemberMarketRow,
  type MissingOrderNote,
  type MissingOrderOfferNameRow,
  type MissingOrderOpenClaimRow,
  type MissingOrderPartnerRecordFields,
  type MissingOrderResolutionRow,
  type MissingOrderStatusCount,
  type MissingOrderSubmission,
  type MissingOrderTapLogRow,
  type MissingOrderTraceOfferRow,
  type MissingOrderWindow,
} from './missing-orders.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const OPEN_CLAIM_LIMIT_GUARD = 5_000;
const CLAIM_LIST_LIMIT_GUARD = 5_000;
const TAP_LIMIT_GUARD = 5_000;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function toUtcDate(value: string, label: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp for ${label}: ${value}`);
  }
  return parsed;
}

function toFiniteNumber(value: unknown, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for ${label}: ${String(value)}`);
  }
  return parsed;
}

function requireObjectIdHex(value: unknown, label: string): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  if (value && typeof value === 'object' && '_id' in value) {
    return requireObjectIdHex((value as { _id: unknown })._id, label);
  }
  throw new Error(`Invalid ObjectId hex for ${label}: ${String(value)}`);
}

const CLAIM_COLUMNS_SQL = pgRaw(
  `id,
   user_id, user_id_kind, user_id_raw,
   offer_id, offer_id_kind, offer_id_raw,
   customer_snapshot, offer_snapshot,
   order_id,
   ${utcCol('purchase_date')}, purchase_date_kind, purchase_date_raw,
   order_amount, currency, remarks,
   evidence_refs, evidence_refs_kind, evidence_refs_raw,
   notes,
   assigned_to, resolution_note, rejection_reason, rejection_reason_type,
   ${utcCol('resolved_at')},
   schema_version,
   legacy_collection, legacy_id, dedupe_key, migration_checksum,
   ${utcCol('source_updated_at')},
   ${utcCol('migrated_at')},
   seed_marker, seed_record_key, attachments,
   order_id_legacy, purchase_date_legacy, note,
   tap_id, tap_id_kind, tap_id_raw,
   ${utcCol('tap_occurred_at')},
   tap_partner, tap_flow, tap_client_platform, tap_client_version,
   status, amount,
   ${utcCol('partner_submitted_at')}, partner_submitted_at_kind, partner_submitted_at_raw,
   partner_submitted_by, partner_submitted_by_name, partner_submitted_to,
   partner_record_conversion_ids, partner_record_conversion_ids_kind, partner_record_conversion_ids_raw,
   partner_record_status,
   ${utcCol('partner_record_linked_at')},
   resolved_by,
   ${utcCol('created_at')}, created_at_kind, created_at_raw,
   ${utcCol('updated_at')},
   extra`,
);

type RawClaimRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  offer_id: string | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  customer_snapshot: unknown;
  offer_snapshot: unknown;
  order_id: string | null;
  purchase_date: string | null;
  purchase_date_kind: string | null;
  purchase_date_raw: unknown;
  order_amount: string | null;
  currency: string | null;
  remarks: string | null;
  evidence_refs: string[] | null;
  evidence_refs_kind: string | null;
  evidence_refs_raw: unknown;
  notes: unknown;
  assigned_to: string | null;
  resolution_note: string | null;
  rejection_reason: string | null;
  rejection_reason_type: string | null;
  resolved_at: string | null;
  schema_version: number | null;
  legacy_collection: string | null;
  legacy_id: string | null;
  dedupe_key: string | null;
  migration_checksum: string | null;
  source_updated_at: string | null;
  migrated_at: string | null;
  seed_marker: string | null;
  seed_record_key: string | null;
  attachments: string[] | null;
  order_id_legacy: string | null;
  purchase_date_legacy: string | null;
  note: string | null;
  tap_id: string | null;
  tap_id_kind: string | null;
  tap_id_raw: unknown;
  tap_occurred_at: string | null;
  tap_partner: string | null;
  tap_flow: string | null;
  tap_client_platform: string | null;
  tap_client_version: string | null;
  status: string | null;
  amount: string | null;
  partner_submitted_at: string | null;
  partner_submitted_at_kind: string | null;
  partner_submitted_at_raw: unknown;
  partner_submitted_by: string | null;
  partner_submitted_by_name: string | null;
  partner_submitted_to: string | null;
  partner_record_conversion_ids: string[] | null;
  partner_record_conversion_ids_kind: string | null;
  partner_record_conversion_ids_raw: unknown;
  partner_record_status: string | null;
  partner_record_linked_at: string | null;
  resolved_by: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  extra?: unknown;
};

function decodeIdShape(
  value: string | null,
  kind: string | null,
  raw: unknown,
): unknown {
  if (kind === 'objectid' || kind === 'string') return value;
  if (kind === 'null') return null;
  if (kind === 'json') return raw;
  return undefined;
}

function decodeDateShape(
  value: string | null,
  kind: string | null,
  raw: unknown,
  label: string,
): unknown {
  if (kind === 'date' && value !== null) return toUtcDate(value, label);
  if (kind === 'null') return null;
  if (kind === 'text' || kind === 'number') return raw;
  return undefined;
}

function decodeArrayShape(
  value: string[] | null,
  kind: string | null,
  raw: unknown,
): unknown {
  if (kind === 'array') return value ?? [];
  if (kind === 'null') return null;
  if (kind === 'json') return raw;
  return undefined;
}

function decodeNotes(rawNotes: unknown): unknown {
  if (!Array.isArray(rawNotes)) return rawNotes;
  return rawNotes.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry;
    }
    const copy: Record<string, unknown> = {
      ...(entry as Record<string, unknown>),
    };
    if (typeof copy.created_at === 'string') {
      copy.created_at = toUtcDate(copy.created_at, 'note.created_at');
    }
    return copy;
  });
}

function assignIfDefined(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== undefined) out[key] = value;
}

function rowToClaimRow(raw: RawClaimRow): MissingOrderClaimRow {
  const out: Record<string, unknown> = {
    _id: raw.id,
  };

  assignIfDefined(
    out,
    'user_id',
    decodeIdShape(raw.user_id, raw.user_id_kind, raw.user_id_raw),
  );
  assignIfDefined(
    out,
    'offer_id',
    decodeIdShape(raw.offer_id, raw.offer_id_kind, raw.offer_id_raw),
  );
  if (raw.customer_snapshot !== null) {
    out.customer_snapshot = raw.customer_snapshot;
  }
  if (raw.offer_snapshot !== null) {
    out.offer_snapshot = raw.offer_snapshot;
  }
  if (raw.order_id !== null) out.order_id = raw.order_id;
  assignIfDefined(
    out,
    'purchase_date',
    decodeDateShape(
      raw.purchase_date,
      raw.purchase_date_kind,
      raw.purchase_date_raw,
      'purchase_date',
    ),
  );
  if (raw.order_amount !== null) {
    out.order_amount = toFiniteNumber(raw.order_amount, 'order_amount');
  }
  if (raw.currency !== null) out.currency = raw.currency;
  if (raw.remarks !== null) out.remarks = raw.remarks;
  assignIfDefined(
    out,
    'evidence_refs',
    decodeArrayShape(
      raw.evidence_refs,
      raw.evidence_refs_kind,
      raw.evidence_refs_raw,
    ),
  );
  if (raw.notes !== null) out.notes = decodeNotes(raw.notes);
  if (raw.assigned_to !== null) out.assigned_to = raw.assigned_to;
  if (raw.resolution_note !== null) out.resolution_note = raw.resolution_note;
  if (raw.rejection_reason !== null) {
    out.rejection_reason = raw.rejection_reason;
  }
  if (raw.rejection_reason_type !== null) {
    out.rejection_reason_type = raw.rejection_reason_type;
  }
  if (raw.resolved_at !== null) {
    out.resolved_at = toUtcDate(raw.resolved_at, 'resolved_at');
  }
  if (raw.schema_version !== null) out.schema_version = raw.schema_version;
  if (raw.legacy_collection !== null) {
    out.legacy_collection = raw.legacy_collection;
  }
  if (raw.legacy_id !== null) out.legacy_id = raw.legacy_id;
  if (raw.dedupe_key !== null) out.dedupe_key = raw.dedupe_key;
  if (raw.migration_checksum !== null) {
    out.migration_checksum = raw.migration_checksum;
  }
  if (raw.source_updated_at !== null) {
    out.source_updated_at = toUtcDate(
      raw.source_updated_at,
      'source_updated_at',
    );
  }
  if (raw.migrated_at !== null) {
    out.migrated_at = toUtcDate(raw.migrated_at, 'migrated_at');
  }
  if (raw.seed_marker !== null) out.seed_marker = raw.seed_marker;
  if (raw.seed_record_key !== null) out.seed_record_key = raw.seed_record_key;
  if (raw.attachments !== null) out.attachments = raw.attachments;
  if (raw.order_id_legacy !== null) out.orderId = raw.order_id_legacy;
  if (raw.purchase_date_legacy !== null) {
    out.purchaseDate = raw.purchase_date_legacy;
  }
  if (raw.note !== null) out.note = raw.note;
  assignIfDefined(
    out,
    'tap_id',
    decodeIdShape(raw.tap_id, raw.tap_id_kind, raw.tap_id_raw),
  );
  if (raw.tap_occurred_at !== null) {
    out.tap_occurred_at = toUtcDate(raw.tap_occurred_at, 'tap_occurred_at');
  }
  if (raw.tap_partner !== null) out.tap_partner = raw.tap_partner;
  if (raw.tap_flow !== null) out.tap_flow = raw.tap_flow;
  if (raw.tap_client_platform !== null) {
    out.tap_client_platform = raw.tap_client_platform;
  }
  if (raw.tap_client_version !== null) {
    out.tap_client_version = raw.tap_client_version;
  }
  if (raw.status !== null) out.status = raw.status;
  if (raw.amount !== null) out.amount = raw.amount;
  assignIfDefined(
    out,
    'partner_submitted_at',
    decodeDateShape(
      raw.partner_submitted_at,
      raw.partner_submitted_at_kind,
      raw.partner_submitted_at_raw,
      'partner_submitted_at',
    ),
  );
  if (raw.partner_submitted_by !== null) {
    out.partner_submitted_by = raw.partner_submitted_by;
  }
  if (raw.partner_submitted_by_name !== null) {
    out.partner_submitted_by_name = raw.partner_submitted_by_name;
  }
  if (raw.partner_submitted_to !== null) {
    out.partner_submitted_to = raw.partner_submitted_to;
  }
  assignIfDefined(
    out,
    'partner_record_conversion_ids',
    decodeArrayShape(
      raw.partner_record_conversion_ids,
      raw.partner_record_conversion_ids_kind,
      raw.partner_record_conversion_ids_raw,
    ),
  );
  if (raw.partner_record_status !== null) {
    out.partner_record_status = raw.partner_record_status;
  }
  if (raw.partner_record_linked_at !== null) {
    out.partner_record_linked_at = toUtcDate(
      raw.partner_record_linked_at,
      'partner_record_linked_at',
    );
  }
  if (raw.resolved_by !== null) out.resolved_by = raw.resolved_by;
  assignIfDefined(
    out,
    'createdAt',
    decodeDateShape(
      raw.created_at,
      raw.created_at_kind,
      raw.created_at_raw,
      'createdAt',
    ),
  );
  if (raw.updated_at !== null) {
    out.updatedAt = toUtcDate(raw.updated_at, 'updatedAt');
  }
  if (raw.extra && typeof raw.extra === 'object' && !Array.isArray(raw.extra)) {
    const extraObj = raw.extra as Record<string, unknown>;
    if (typeof extraObj.created_at === 'string') {
      out.created_at = toUtcDate(extraObj.created_at, 'created_at');
    }
  }

  return out as MissingOrderClaimRow;
}

function buildClaimWhereSql(
  criteria: MissingOrderClaimCriteria,
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];

  if (criteria.member !== undefined) {
    const hex = requireObjectIdHex(criteria.member, 'criteria.member');
    clauses.push(pgSql`user_id = ${hex} AND user_id_kind = 'objectid'`);
  } else if (criteria.memberIds !== undefined) {
    const ids = criteria.memberIds.map((id) =>
      requireObjectIdHex(id, 'criteria.memberIds'),
    );
    clauses.push(
      pgSql`user_id = ANY(${ids}::text[]) AND user_id_kind = 'objectid'`,
    );
  }

  if (criteria.offerId !== undefined) {
    const offerHex = requireObjectIdHex(criteria.offerId, 'criteria.offerId');
    clauses.push(pgSql`offer_id = ${offerHex} AND offer_id_kind = 'objectid'`);
  }

  if (criteria.partner !== undefined) {
    clauses.push(
      pgSql`(offer_snapshot ->> 'source') COLLATE "C" = ${criteria.partner}`,
    );
  }

  if (criteria.statuses !== undefined) {
    const statuses = [...criteria.statuses];
    clauses.push(pgSql`status = ANY(${statuses}::text[])`);
  }

  if (criteria.unansweredAsOf !== undefined) {
    const bound = new Date(
      criteria.unansweredAsOf.getTime() -
        MISSING_ORDER_PARTNER_ANSWER_DAYS * DAY_MS,
    );
    clauses.push(pgSql`
      partner_submitted_at_kind = 'date'
      AND partner_submitted_at <= ${bound.toISOString()}::timestamptz
      AND partner_record_status IS NULL
    `);
  }

  if (criteria.search !== undefined) {
    const text = criteria.search.text;
    const orBranches: PgSqlFragment[] = [
      pgSql`(order_id IS NOT NULL AND STRPOS(LOWER(order_id), LOWER(${text})) > 0)`,
      pgSql`((customer_snapshot ->> 'name') IS NOT NULL AND STRPOS(LOWER(customer_snapshot ->> 'name'), LOWER(${text})) > 0)`,
      pgSql`((customer_snapshot ->> 'email') IS NOT NULL AND STRPOS(LOWER(customer_snapshot ->> 'email'), LOWER(${text})) > 0)`,
      pgSql`((offer_snapshot ->> 'name') IS NOT NULL AND STRPOS(LOWER(offer_snapshot ->> 'name'), LOWER(${text})) > 0)`,
    ];
    if (criteria.search.memberId !== undefined) {
      const searchMemberHex = requireObjectIdHex(
        criteria.search.memberId,
        'criteria.search.memberId',
      );
      orBranches.push(
        pgSql`(user_id = ${searchMemberHex} AND user_id_kind = 'objectid')`,
      );
    }
    clauses.push(pgSql`(${pgJoin(orBranches, ' OR ')})`);
  }

  if (criteria.filedFrom !== undefined) {
    clauses.push(
      pgSql`created_at_kind = 'date' AND created_at >= ${criteria.filedFrom.toISOString()}::timestamptz`,
    );
  }

  if (criteria.filedTo !== undefined) {
    clauses.push(
      pgSql`created_at_kind = 'date' AND created_at <= ${criteria.filedTo.toISOString()}::timestamptz`,
    );
  }

  if (clauses.length === 0) return pgSql`TRUE`;
  return pgJoin(clauses, ' AND ');
}

function buildMemberStatsWhereSql(
  memberIds: readonly string[] | null,
): PgSqlFragment {
  if (memberIds === null) return pgSql`TRUE`;
  const ids = memberIds.map((id) => requireObjectIdHex(id, 'memberIds'));
  return pgSql`user_id = ANY(${ids}::text[]) AND user_id_kind = 'objectid'`;
}

function buildMarketScopeSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (countrySet === 'all') return pgSql`TRUE`;
  const codes = [
    ...new Set(countrySet.map((c) => c.trim().toUpperCase())),
  ].filter((c) => c.length > 0);
  if (codes.length === 0) return pgSql`FALSE`;
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(UPPER(market) = ANY(${codes}::text[]) OR market IS NULL)`;
  }
  return pgSql`UPPER(market) = ANY(${codes}::text[])`;
}

const TRACE_OFFER_COLUMNS_SQL = pgRaw(
  `id,
   offer_id,
   source,
   offer_name,
   offer_name_display,
   provider_offer_id,
   affiliate_network_id,
   brand_id,
   tracking_period_mode,
   tracking_mode,
   tracking_days::text AS tracking_days,
   validation_terms::text AS validation_terms`,
);

type RawTraceOfferRow = {
  id: string;
  offer_id: string | number | null;
  source: string | null;
  offer_name: string | null;
  offer_name_display: string | null;
  provider_offer_id: string | number | null;
  affiliate_network_id: string | null;
  brand_id: string | null;
  tracking_period_mode: string | null;
  tracking_mode: string | null;
  tracking_days: string | null;
  validation_terms: string | null;
};

function rowToTraceOfferRow(raw: RawTraceOfferRow): MissingOrderTraceOfferRow {
  const out: Record<string, unknown> = { _id: raw.id };
  if (raw.offer_id !== null) {
    out.offer_id = toFiniteNumber(raw.offer_id, 'offer.offer_id');
  }
  if (raw.source !== null) out.source = raw.source;
  if (raw.offer_name !== null) out.offer_name = raw.offer_name;
  if (raw.offer_name_display !== null) {
    out.offer_name_display = raw.offer_name_display;
  }
  if (raw.provider_offer_id !== null) {
    out.provider_offer_id = toFiniteNumber(
      raw.provider_offer_id,
      'offer.provider_offer_id',
    );
  }
  if (raw.affiliate_network_id !== null) {
    out.affiliate_network_id = raw.affiliate_network_id;
  }
  if (raw.brand_id !== null) out.brand_id = raw.brand_id;
  if (raw.tracking_period_mode !== null) {
    out.tracking_period_mode = raw.tracking_period_mode;
  }
  if (raw.tracking_mode !== null) out.tracking_mode = raw.tracking_mode;
  if (raw.tracking_days !== null) {
    out.tracking_days = toFiniteNumber(
      raw.tracking_days,
      'offer.tracking_days',
    );
  }
  if (raw.validation_terms !== null) {
    out.validation_terms = toFiniteNumber(
      raw.validation_terms,
      'offer.validation_terms',
    );
  }
  return out;
}

const CONVERSION_ADV_SUB_COLUMNS = MERCHANT_ORDER_ADV_SUB_FIELDS.join(', ');

const TRACKED_CONVERSION_COLUMNS_SQL = pgRaw(
  `id,
   merchant_id,
   offer_name,
   ${CONVERSION_ADV_SUB_COLUMNS},
   conversion_id,
   provider_conversion_id,
   quest_synthetic_reward,
   reward_idempotency_key,
   quest_payout_key,
   conversion_status,
   ${utcCol('datetime_conversion')},
   datetime_conversion_kind,
   datetime_conversion_raw,
   stored_absent_keys,
   payout::text AS payout,
   currency,
   terms_fee_percent::text AS terms_fee_percent,
   terms_max_cap::text AS terms_max_cap,
   locked_cashback::text AS locked_cashback,
   ${utcCol('created_at')},
   ${utcCol('updated_at')},
   ${utcCol('lifecycle_occurred_at')},
   flagged,
   ingest_fx_pending,
   catalog_max_cap::text AS catalog_max_cap,
   catalog_offer_source,
   catalog_offer_id,
   attribution_source,
   upsize_window_matched,
   upsize_max_cap_snapshot::text AS upsize_max_cap_snapshot,
   source,
   partner_status,
   ${utcCol('partner_paid_at')},
   ${utcCol('partner_approved_at')},
   ${utcCol('partner_reversal_open_at')},
   raw`,
);

const PARTNER_RECORD_CONVERSION_COLUMNS_SQL = pgRaw(
  `id,
   merchant_id,
   offer_name,
   ${CONVERSION_ADV_SUB_COLUMNS},
   conversion_id,
   provider_conversion_id,
   quest_synthetic_reward,
   reward_idempotency_key,
   quest_payout_key,
   conversion_status,
   ${utcCol('datetime_conversion')},
   rejection_reason_type`,
);

const CREATED_AT_UTC_SQL = pgRaw(utcCol('created_at'));
const OCCURRED_AT_UTC_SQL = pgRaw(utcCol('occurred_at'));
const PARTNER_RECORD_LINKED_AT_UTC_SQL = pgRaw(
  utcCol('partner_record_linked_at'),
);

const ADV_SUB_COLUMNS_RAW: readonly PgRawSql[] = [
  pgRaw('adv_sub1'),
  pgRaw('adv_sub2'),
  pgRaw('adv_sub3'),
  pgRaw('adv_sub4'),
  pgRaw('adv_sub5'),
];

function buildTrackedOrderRegexClause(orderNumber: string): PgSqlFragment {
  const pattern = `(^|\\|)[[:space:]]*${escapeRegexLiteral(orderNumber)}[[:space:]]*(\\||$)`;
  const branches = ADV_SUB_COLUMNS_RAW.map(
    (fieldSql) => pgSql`${fieldSql} ~* ${pattern}`,
  );
  return pgSql`(${pgJoin(branches, ' OR ')})`;
}

type RawTrackedConversionRow = {
  id: string;
  merchant_id: string | number | null;
  offer_name: string | null;
  adv_sub1: string | null;
  adv_sub2: string | null;
  adv_sub3: string | null;
  adv_sub4: string | null;
  adv_sub5: string | null;
  conversion_id: string | number | null;
  provider_conversion_id: string | null;
  quest_synthetic_reward: boolean | null;
  reward_idempotency_key: string | null;
  quest_payout_key: string | null;
  conversion_status: string | null;
  datetime_conversion: string | null;
  datetime_conversion_kind?: string | null;
  datetime_conversion_raw?: unknown;
  stored_absent_keys?: string[] | null;
  payout?: string | null;
  currency?: string | null;
  terms_fee_percent?: string | null;
  terms_max_cap?: string | null;
  locked_cashback?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  lifecycle_occurred_at?: string | null;
  flagged?: boolean | null;
  ingest_fx_pending?: boolean | null;
  catalog_max_cap?: string | null;
  catalog_offer_source?: string | null;
  catalog_offer_id?: string | number | null;
  attribution_source?: string | null;
  upsize_window_matched?: boolean | null;
  upsize_max_cap_snapshot?: string | null;
  source?: string | null;
  partner_status?: string | null;
  partner_paid_at?: string | null;
  partner_approved_at?: string | null;
  partner_reversal_open_at?: string | null;
  raw?: unknown;
  rejection_reason_type?: string | null;
};

function decodeBaseTrackedConversion(
  raw: RawTrackedConversionRow,
): Record<string, unknown> {
  const absent = new Set(raw.stored_absent_keys ?? []);
  const out: Record<string, unknown> = { _id: raw.id };
  if (raw.merchant_id !== null && !absent.has('merchant_id')) {
    out.merchant_id = toFiniteNumber(raw.merchant_id, 'conversion.merchant_id');
  }
  if (raw.offer_name !== null && !absent.has('offer_name')) {
    out.offer_name = raw.offer_name;
  }
  if (raw.adv_sub1 !== null) out.adv_sub1 = raw.adv_sub1;
  if (raw.adv_sub2 !== null) out.adv_sub2 = raw.adv_sub2;
  if (raw.adv_sub3 !== null) out.adv_sub3 = raw.adv_sub3;
  if (raw.adv_sub4 !== null) out.adv_sub4 = raw.adv_sub4;
  if (raw.adv_sub5 !== null) out.adv_sub5 = raw.adv_sub5;
  if (raw.conversion_id !== null && !absent.has('conversion_id')) {
    out.conversion_id = toFiniteNumber(
      raw.conversion_id,
      'conversion.conversion_id',
    );
  }
  if (raw.provider_conversion_id !== null) {
    out.provider_conversion_id = raw.provider_conversion_id;
  }
  if (raw.quest_synthetic_reward !== null) {
    out.quest_synthetic_reward = raw.quest_synthetic_reward;
  }
  if (raw.reward_idempotency_key !== null) {
    out.reward_idempotency_key = raw.reward_idempotency_key;
  }
  if (raw.quest_payout_key !== null) {
    out.quest_payout_key = raw.quest_payout_key;
  }
  if (raw.conversion_status !== null && !absent.has('conversion_status')) {
    out.conversion_status = raw.conversion_status;
  }
  if (raw.datetime_conversion !== null && !absent.has('datetime_conversion')) {
    const dtKind = raw.datetime_conversion_kind ?? null;
    if (dtKind === null || dtKind === 'date') {
      out.datetime_conversion = toUtcDate(
        raw.datetime_conversion,
        'datetime_conversion',
      );
    } else if (
      dtKind === 'text' &&
      typeof raw.datetime_conversion_raw === 'string'
    ) {
      const parsed = new Date(raw.datetime_conversion_raw);
      if (!Number.isNaN(parsed.getTime())) {
        out.datetime_conversion = parsed;
      }
    }
  }
  return out;
}

function decodeFeeValue(
  value: string | null,
  stored: boolean | null,
  kind: string | null,
  raw: string | null,
  label: string,
): unknown {
  if (kind === 'number' || (kind === null && value !== null)) {
    return toFiniteNumber(value, label);
  }
  if (kind === 'null') return null;
  if (kind === 'text' && raw !== null) return raw;
  if (stored === true && value === null) return null;
  return undefined;
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link MissingOrdersPort} over
 * `mission_orders` (`0031`), `offers` (`0033`), `users` (`0005`),
 * `conversions` (`0006`), `fee_rates` (`0034`), `deeplinks` (`0027`),
 * `gogosense_activation_events` (`0038`), and `tracking_taps` (`0022`).
 */
export class PostgresMissingOrdersAdapter extends MissingOrdersPort {
  private readonly db: PgQueryExecutor;
  private readonly missionOrdersTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly deeplinksTable: PgRawSql;
  private readonly activationsTable: PgRawSql;
  private readonly trackingTapsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.missionOrdersTable = pgTable('mission_orders', schema);
    this.offersTable = pgTable('offers', schema);
    this.usersTable = pgTable('users', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.activationsTable = pgTable('gogosense_activation_events', schema);
    this.trackingTapsTable = pgTable('tracking_taps', schema);
  }

  async findClaim(id: string): Promise<MissingOrderClaimRow | null> {
    const claimHex = requireObjectIdHex(id, 'findClaim.id');
    const row = await this.db.queryOne<RawClaimRow>(
      pgSql`SELECT ${CLAIM_COLUMNS_SQL} FROM ${this.missionOrdersTable} WHERE id = ${claimHex}`,
    );
    return row ? rowToClaimRow(row) : null;
  }

  async countClaims(criteria: MissingOrderClaimCriteria): Promise<number> {
    const whereSql = buildClaimWhereSql(criteria);
    const row = await this.db.queryOne<{ total: string | number }>(
      pgSql`SELECT COUNT(*)::bigint AS total FROM ${this.missionOrdersTable} WHERE ${whereSql}`,
    );
    return row ? toFiniteNumber(row.total, 'countClaims.total') : 0;
  }

  async listClaimsPage(
    criteria: MissingOrderClaimCriteria,
    order: MissingOrderClaimOrder,
    page: Readonly<{ skip: number; limit: number }>,
  ): Promise<MissingOrderClaimRow[]> {
    const whereSql = buildClaimWhereSql(criteria);
    const safeSkip = Math.max(0, Math.floor(page.skip));
    const safeLimit = Math.max(
      0,
      Math.min(CLAIM_LIST_LIMIT_GUARD, Math.floor(page.limit)),
    );
    const orderSql =
      order === 'longest-unanswered'
        ? pgSql`ORDER BY (CASE WHEN partner_submitted_at_kind = 'date' THEN partner_submitted_at END) ASC NULLS FIRST, id ASC`
        : pgSql`ORDER BY (CASE WHEN created_at_kind = 'date' THEN created_at END) DESC NULLS LAST, id DESC`;

    const rows = await this.db.query<RawClaimRow>(
      pgSql`SELECT ${CLAIM_COLUMNS_SQL}
            FROM ${this.missionOrdersTable}
            WHERE ${whereSql}
            ${orderSql}
            OFFSET ${safeSkip}
            LIMIT ${safeLimit}`,
    );
    return rows.map(rowToClaimRow);
  }

  async listNewestClaims(
    criteria: MissingOrderClaimCriteria,
    limit: number,
  ): Promise<MissingOrderClaimRow[]> {
    const whereSql = buildClaimWhereSql(criteria);
    const safeLimit = Math.max(
      0,
      Math.min(CLAIM_LIST_LIMIT_GUARD, Math.floor(limit)),
    );
    const rows = await this.db.query<RawClaimRow>(
      pgSql`SELECT ${CLAIM_COLUMNS_SQL}
            FROM ${this.missionOrdersTable}
            WHERE ${whereSql}
            ORDER BY (CASE WHEN created_at_kind = 'date' THEN created_at END) DESC NULLS LAST, id DESC
            LIMIT ${safeLimit}`,
    );
    return rows.map(rowToClaimRow);
  }

  countClaimsByStatus(
    memberIds: readonly string[] | null,
  ): PromiseLike<MissingOrderStatusCount[]> {
    const run = async (): Promise<MissingOrderStatusCount[]> => {
      const whereSql = buildMemberStatsWhereSql(memberIds);
      const rows = await this.db.query<{
        status: string;
        count: string | number;
        oldest_created_at: string | null;
      }>(
        pgSql`SELECT
                status,
                COUNT(*)::bigint AS count,
                to_char(
                  MIN(CASE WHEN created_at_kind = 'date' THEN created_at END) AT TIME ZONE 'UTC',
                  'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
                ) AS oldest_created_at
              FROM ${this.missionOrdersTable}
              WHERE ${whereSql}
              GROUP BY status`,
      );
      return rows.map((row) => ({
        _id: row.status,
        count: toFiniteNumber(row.count, 'countClaimsByStatus.count'),
        oldestCreatedAt:
          row.oldest_created_at !== null
            ? toUtcDate(row.oldest_created_at, 'oldestCreatedAt')
            : null,
      }));
    };
    return {
      then: (onfulfilled, onrejected) => run().then(onfulfilled, onrejected),
    };
  }

  averageResolutionHours(
    memberIds: readonly string[] | null,
  ): PromiseLike<MissingOrderResolutionRow[]> {
    const run = async (): Promise<MissingOrderResolutionRow[]> => {
      const whereSql = buildMemberStatsWhereSql(memberIds);
      const rows = await this.db.query<{ avg_hours: number | string | null }>(
        pgSql`SELECT
                AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0)::double precision AS avg_hours
              FROM ${this.missionOrdersTable}
              WHERE ${whereSql}
                AND resolved_at IS NOT NULL
                AND created_at_kind = 'date'
                AND created_at IS NOT NULL
              HAVING COUNT(*) > 0`,
      );
      return rows.map((row) => ({
        avgHours:
          row.avg_hours === null
            ? null
            : toFiniteNumber(row.avg_hours, 'averageResolutionHours.avgHours'),
      }));
    };
    return {
      then: (onfulfilled, onrejected) => run().then(onfulfilled, onrejected),
    };
  }

  async countResolvedSince(
    memberIds: readonly string[] | null,
    status: 'approved' | 'rejected',
    since: Date,
  ): Promise<number> {
    const whereSql = buildMemberStatsWhereSql(memberIds);
    const row = await this.db.queryOne<{ total: string | number }>(
      pgSql`SELECT COUNT(*)::bigint AS total
            FROM ${this.missionOrdersTable}
            WHERE ${whereSql}
              AND status = ${status}
              AND resolved_at >= ${since.toISOString()}::timestamptz`,
    );
    return row ? toFiniteNumber(row.total, 'countResolvedSince.total') : 0;
  }

  async countUnanswered(
    memberIds: readonly string[] | null,
    now: Date,
  ): Promise<number> {
    const memberSql = buildMemberStatsWhereSql(memberIds);
    const bound = new Date(
      now.getTime() - MISSING_ORDER_PARTNER_ANSWER_DAYS * DAY_MS,
    );
    const row = await this.db.queryOne<{ total: string | number }>(
      pgSql`SELECT COUNT(*)::bigint AS total
            FROM ${this.missionOrdersTable}
            WHERE ${memberSql}
              AND status IN ('under_review', 'investigating')
              AND partner_submitted_at_kind = 'date'
              AND partner_submitted_at <= ${bound.toISOString()}::timestamptz
              AND partner_record_status IS NULL`,
    );
    return row ? toFiniteNumber(row.total, 'countUnanswered.total') : 0;
  }

  async markSubmitted(
    id: string,
    submission: MissingOrderSubmission,
    tx: TransactionToken,
  ): Promise<MissingOrderClaimRow | null> {
    const claimHex = requireObjectIdHex(id, 'markSubmitted.id');
    const executor = postgresExecutorOf(tx);
    const row = await executor.queryOne<RawClaimRow>(
      pgSql`UPDATE ${this.missionOrdersTable}
            SET
              status = 'under_review',
              partner_submitted_at = ${submission.at.toISOString()}::timestamptz,
              partner_submitted_at_kind = 'date',
              partner_submitted_at_raw = NULL,
              partner_submitted_by = ${submission.by},
              partner_submitted_by_name = ${submission.byName},
              partner_submitted_to = ${submission.to},
              updated_at = clock_timestamp()
            WHERE id = ${claimHex} AND status = 'pending'
            RETURNING ${CLAIM_COLUMNS_SQL}`,
    );
    if (!row) return null;
    const decoded = rowToClaimRow(row);
    // Preserve explicit null partner_submitted_to passed to markSubmitted when the
    // column has no presence marker on mission_orders (0031).
    if (submission.to === null) {
      return { ...decoded, partner_submitted_to: null };
    }
    return decoded;
  }

  async appendNote(
    id: string,
    note: MissingOrderNote,
    tx: TransactionToken,
  ): Promise<MissingOrderClaimRow | null> {
    const claimHex = requireObjectIdHex(id, 'appendNote.id');
    const executor = postgresExecutorOf(tx);
    const noteJson = JSON.stringify([
      {
        admin_id: note.adminId,
        admin_name: note.adminName,
        text: note.text,
        created_at: note.at.toISOString(),
      },
    ]);
    const row = await executor.queryOne<RawClaimRow>(
      pgSql`UPDATE ${this.missionOrdersTable}
            SET
              notes = COALESCE(notes, '[]'::jsonb) || ${noteJson}::jsonb,
              updated_at = clock_timestamp()
            WHERE id = ${claimHex}
            RETURNING ${CLAIM_COLUMNS_SQL}`,
    );
    return row ? rowToClaimRow(row) : null;
  }

  async findMemberMarket(
    memberId: unknown,
  ): Promise<MissingOrderMemberMarketRow | null> {
    const memberHex = requireObjectIdHex(memberId, 'findMemberMarket.memberId');
    const row = await this.db.queryOne<{ id: string; market: string | null }>(
      pgSql`SELECT id, market FROM ${this.usersTable} WHERE id = ${memberHex}`,
    );
    if (!row) return null;
    return (row.market !== null
      ? { _id: row.id, market: row.market }
      : { _id: row.id }) as unknown as MissingOrderMemberMarketRow;
  }

  async memberInScope(
    memberId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean> {
    const memberHex = requireObjectIdHex(memberId, 'memberInScope.memberId');
    const scopeSql = buildMarketScopeSql(countrySet);
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id FROM ${this.usersTable} WHERE id = ${memberHex} AND ${scopeSql} LIMIT 1`,
    );
    return Boolean(row);
  }

  async listMemberIdsInScope(countrySet: AdminCountrySet): Promise<string[]> {
    const scopeSql = buildMarketScopeSql(countrySet);
    const rows = await this.db.query<{ id: string }>(
      pgSql`SELECT id FROM ${this.usersTable} WHERE ${scopeSql}`,
    );
    return rows.map((row) => row.id);
  }

  async findOfferNames(
    offerIds: readonly string[],
  ): Promise<MissingOrderOfferNameRow[]> {
    const ids = offerIds.map((id) =>
      requireObjectIdHex(id, 'findOfferNames.offerIds'),
    );
    const rows = await this.db.query<{
      id: string;
      offer_name: string | null;
      offer_name_display: string | null;
    }>(
      pgSql`SELECT id, offer_name, offer_name_display
            FROM ${this.offersTable}
            WHERE id = ANY(${ids}::text[])`,
    );
    return rows.map((row) => {
      const out: {
        _id: string;
        offer_name?: string;
        offer_name_display?: string;
      } = { _id: row.id };
      if (row.offer_name !== null) out.offer_name = row.offer_name;
      if (row.offer_name_display !== null) {
        out.offer_name_display = row.offer_name_display;
      }
      return out;
    });
  }

  async findCashbackOffers(
    keys: readonly MissingOrderCashbackOfferKey[],
  ): Promise<MissingOrderCashbackOfferRow[]> {
    const whereSql =
      keys.length === 0
        ? pgSql`FALSE`
        : pgJoin(
            keys.map(
              (key) =>
                pgSql`(source = ${key.source} AND offer_id = ${key.offer_id})`,
            ),
            ' OR ',
          );
    const rows = await this.db.query<{
      id: string;
      source: string | null;
      offer_id: string | number | null;
      max_cap: string | null;
      upsize_max_cap: string | null;
      upsize_start_date: string | null;
      upsize_end_date: string | null;
      upsize_start_time: string | null;
      upsize_end_time: string | null;
    }>(
      pgSql`SELECT
              id,
              source,
              offer_id,
              max_cap::text AS max_cap,
              upsize_max_cap::text AS upsize_max_cap,
              upsize_start_date,
              upsize_end_date,
              upsize_start_time,
              upsize_end_time
            FROM ${this.offersTable}
            WHERE ${whereSql}`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.source !== null) out.source = row.source;
      if (row.offer_id !== null) {
        out.offer_id = toFiniteNumber(row.offer_id, 'offer.offer_id');
      }
      if (row.max_cap !== null) {
        out.max_cap = toFiniteNumber(row.max_cap, 'offer.max_cap');
      }
      if (row.upsize_max_cap !== null) {
        out.upsize_max_cap = toFiniteNumber(
          row.upsize_max_cap,
          'offer.upsize_max_cap',
        );
      }
      if (row.upsize_start_date !== null) {
        out.upsize_start_date = row.upsize_start_date;
      }
      if (row.upsize_end_date !== null) {
        out.upsize_end_date = row.upsize_end_date;
      }
      if (row.upsize_start_time !== null) {
        out.upsize_start_time = row.upsize_start_time;
      }
      if (row.upsize_end_time !== null) {
        out.upsize_end_time = row.upsize_end_time;
      }
      return out;
    });
  }

  keepsConversions(): boolean {
    return true;
  }

  async findTrackedConversions(
    memberId: string,
    orderNumber: string,
    limit: number,
  ): Promise<MissingOrderConversionRow[]> {
    const memberHex = requireObjectIdHex(
      memberId,
      'findTrackedConversions.memberId',
    );
    const safeLimit = Math.max(0, Math.min(TAP_LIMIT_GUARD, Math.floor(limit)));
    const orderClause = buildTrackedOrderRegexClause(orderNumber);
    const rows = await this.db.query<RawTrackedConversionRow>(
      pgSql`SELECT ${TRACKED_CONVERSION_COLUMNS_SQL}
            FROM ${this.conversionsTable}
            WHERE user_id = ${memberHex}
              AND ${orderClause}
            ORDER BY
              (CASE
                WHEN 'datetime_conversion' = ANY(COALESCE(stored_absent_keys, '{}'::text[])) THEN 0
                WHEN datetime_conversion_kind IS NULL OR datetime_conversion_kind = 'date' THEN 2
                WHEN datetime_conversion_kind = 'text' THEN 1
                ELSE 0
              END) DESC,
              (CASE WHEN datetime_conversion_kind IS NULL OR datetime_conversion_kind = 'date' THEN datetime_conversion END) DESC NULLS LAST,
              (CASE WHEN datetime_conversion_kind = 'text' THEN datetime_conversion_raw::text END) DESC NULLS LAST,
              id ASC
            LIMIT ${safeLimit}`,
    );
    return rows.map((row) => {
      const absent = new Set(row.stored_absent_keys ?? []);
      const out = decodeBaseTrackedConversion(row);
      if (
        row.payout !== null &&
        row.payout !== undefined &&
        !absent.has('payout')
      ) {
        out.payout = toFiniteNumber(row.payout, 'conversion.payout');
      }
      if (
        row.currency !== null &&
        row.currency !== undefined &&
        !absent.has('currency')
      ) {
        out.currency = row.currency;
      }
      if (
        row.terms_fee_percent !== null &&
        row.terms_fee_percent !== undefined
      ) {
        out.terms_fee_percent = toFiniteNumber(
          row.terms_fee_percent,
          'conversion.terms_fee_percent',
        );
      }
      if (row.terms_max_cap !== null && row.terms_max_cap !== undefined) {
        out.terms_max_cap = toFiniteNumber(
          row.terms_max_cap,
          'conversion.terms_max_cap',
        );
      }
      if (row.locked_cashback !== null && row.locked_cashback !== undefined) {
        out.locked_cashback = toFiniteNumber(
          row.locked_cashback,
          'conversion.locked_cashback',
        );
      }
      if (row.created_at !== null && row.created_at !== undefined) {
        out.createdAt = toUtcDate(row.created_at, 'conversion.createdAt');
      }
      if (row.updated_at !== null && row.updated_at !== undefined) {
        out.updatedAt = toUtcDate(row.updated_at, 'conversion.updatedAt');
      }
      if (
        row.lifecycle_occurred_at !== null &&
        row.lifecycle_occurred_at !== undefined
      ) {
        out.lifecycle_occurred_at = toUtcDate(
          row.lifecycle_occurred_at,
          'conversion.lifecycle_occurred_at',
        );
      }
      if (row.flagged !== null && row.flagged !== undefined) {
        out.flagged = row.flagged;
      }
      if (
        row.ingest_fx_pending !== null &&
        row.ingest_fx_pending !== undefined
      ) {
        out.ingest_fx_pending = row.ingest_fx_pending;
      }
      if (row.catalog_max_cap !== null && row.catalog_max_cap !== undefined) {
        out.catalog_max_cap = toFiniteNumber(
          row.catalog_max_cap,
          'conversion.catalog_max_cap',
        );
      }
      if (
        row.catalog_offer_source !== null &&
        row.catalog_offer_source !== undefined
      ) {
        out.catalog_offer_source = row.catalog_offer_source;
      }
      if (row.catalog_offer_id !== null && row.catalog_offer_id !== undefined) {
        out.catalog_offer_id = toFiniteNumber(
          row.catalog_offer_id,
          'conversion.catalog_offer_id',
        );
      }
      if (
        row.attribution_source !== null &&
        row.attribution_source !== undefined
      ) {
        out.attribution_source = row.attribution_source;
      }
      if (
        row.upsize_window_matched !== null &&
        row.upsize_window_matched !== undefined
      ) {
        out.upsize_window_matched = row.upsize_window_matched;
      }
      if (
        row.upsize_max_cap_snapshot !== null &&
        row.upsize_max_cap_snapshot !== undefined
      ) {
        out.upsize_max_cap_snapshot = toFiniteNumber(
          row.upsize_max_cap_snapshot,
          'conversion.upsize_max_cap_snapshot',
        );
      }
      if (row.source !== null && row.source !== undefined) {
        out.source = row.source;
      }
      if (row.partner_status !== null && row.partner_status !== undefined) {
        out.partner_status = row.partner_status;
      }
      if (row.partner_paid_at !== null && row.partner_paid_at !== undefined) {
        out.partner_paid_at = toUtcDate(
          row.partner_paid_at,
          'conversion.partner_paid_at',
        );
      }
      if (
        row.partner_approved_at !== null &&
        row.partner_approved_at !== undefined
      ) {
        out.partner_approved_at = toUtcDate(
          row.partner_approved_at,
          'conversion.partner_approved_at',
        );
      }
      if (
        row.partner_reversal_open_at !== null &&
        row.partner_reversal_open_at !== undefined
      ) {
        out.partner_reversal_open_at = toUtcDate(
          row.partner_reversal_open_at,
          'conversion.partner_reversal_open_at',
        );
      }
      if (
        row.raw !== null &&
        typeof row.raw === 'object' &&
        !Array.isArray(row.raw)
      ) {
        const rawObj = row.raw as Record<string, unknown>;
        const projectedRaw: Record<string, unknown> = {};
        if ('status' in rawObj && rawObj.status !== undefined) {
          projectedRaw.status = rawObj.status;
        }
        if (
          'conversion_status' in rawObj &&
          rawObj.conversion_status !== undefined
        ) {
          projectedRaw.conversion_status = rawObj.conversion_status;
        }
        if (
          'partner_payment_status' in rawObj &&
          rawObj.partner_payment_status !== undefined
        ) {
          projectedRaw.partner_payment_status = rawObj.partner_payment_status;
        }
        if (Object.keys(projectedRaw).length > 0) {
          out.raw = projectedRaw;
        }
      }
      return out;
    });
  }

  async findLiveFee(): Promise<MissingOrderFeeRateRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      system: string | null;
      system_stored: boolean | null;
      system_kind: string | null;
      system_raw: string | null;
      max_cap: string | null;
      max_cap_stored: boolean | null;
      max_cap_kind: string | null;
      max_cap_raw: string | null;
    }>(
      pgSql`SELECT
              id,
              system::text AS system,
              system_stored,
              system_kind,
              system_raw,
              max_cap::text AS max_cap,
              max_cap_stored,
              max_cap_kind,
              max_cap_raw
            FROM ${this.feeRatesTable}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    if (!row) return null;
    const out: Record<string, unknown> = { _id: row.id };
    assignIfDefined(
      out,
      'system',
      decodeFeeValue(
        row.system,
        row.system_stored,
        row.system_kind,
        row.system_raw,
        'fee_rate.system',
      ),
    );
    assignIfDefined(
      out,
      'max_cap',
      decodeFeeValue(
        row.max_cap,
        row.max_cap_stored,
        row.max_cap_kind,
        row.max_cap_raw,
        'fee_rate.max_cap',
      ),
    );
    return out as MissingOrderFeeRateRow;
  }

  async findOfferForTrace(
    offerId: unknown,
  ): Promise<MissingOrderTraceOfferRow | null> {
    const offerHex = requireObjectIdHex(offerId, 'findOfferForTrace.offerId');
    const row = await this.db.queryOne<RawTraceOfferRow>(
      pgSql`SELECT ${TRACE_OFFER_COLUMNS_SQL} FROM ${this.offersTable} WHERE id = ${offerHex}`,
    );
    return row ? rowToTraceOfferRow(row) : null;
  }

  async findMemberLinkTaps(
    memberId: string,
    window: MissingOrderWindow,
  ): Promise<MissingOrderLinkTapRow[]> {
    const memberHex = requireObjectIdHex(
      memberId,
      'findMemberLinkTaps.memberId',
    );
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();
    const rows = await this.db.query<{
      id: string;
      source: string | null;
      source_kind: string | null;
      offer_id: string | number | null;
      offer_id_text: string | null;
      offer_id_kind: string | null;
      click_date_kind: string | null;
      click_date: string[] | null;
      created_at: string | null;
    }>(
      pgSql`SELECT
              id,
              source,
              source_kind,
              offer_id,
              offer_id_text,
              offer_id_kind,
              click_date_kind,
              CASE
                WHEN click_date_kind = 'array' THEN ARRAY(
                  SELECT to_char(dt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                  FROM unnest(click_date) AS dt
                )
                ELSE NULL
              END AS click_date,
              ${CREATED_AT_UTC_SQL}
            FROM ${this.deeplinksTable}
            WHERE user_id = ${memberHex}
              AND user_id_kind = 'objectid'
              AND (
                (
                  click_date_kind = 'array'
                  AND EXISTS (
                    SELECT 1
                    FROM unnest(click_date) AS dt
                    WHERE dt >= ${fromIso}::timestamptz
                      AND dt < ${toIso}::timestamptz
                  )
                )
                OR (
                  created_at >= ${fromIso}::timestamptz
                  AND created_at < ${toIso}::timestamptz
                )
              )`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.source_kind === 'string' && row.source !== null) {
        out.source = row.source;
      } else if (row.source_kind === null && row.source !== null) {
        out.source = row.source;
      }
      if (row.offer_id_kind === 'number' && row.offer_id !== null) {
        out.offer_id = toFiniteNumber(row.offer_id, 'deeplink.offer_id');
      } else if (row.offer_id_kind === null && row.offer_id !== null) {
        out.offer_id = toFiniteNumber(row.offer_id, 'deeplink.offer_id');
      }
      if (row.click_date_kind === 'array') {
        out.click_date = (row.click_date ?? []).map((dt) =>
          toUtcDate(dt, 'deeplink.click_date'),
        );
      }
      if (row.created_at !== null) {
        out.createdAt = toUtcDate(row.created_at, 'deeplink.createdAt');
      }
      return out as MissingOrderLinkTapRow;
    });
  }

  async findMemberActivations(
    memberId: string,
    window: MissingOrderWindow,
  ): Promise<MissingOrderActivationRow[]> {
    const memberText = requireObjectIdHex(
      memberId,
      'findMemberActivations.memberId',
    );
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();
    const rows = await this.db.query<{
      id: string;
      offer_id: number | string | null;
      catalog_offer_id: number | string | null;
      catalog_offer_source: string | null;
      created_at: string | null;
    }>(
      pgSql`SELECT
              id,
              offer_id,
              catalog_offer_id,
              catalog_offer_source,
              ${CREATED_AT_UTC_SQL}
            FROM ${this.activationsTable}
            WHERE user_id = ${memberText}
              AND user_id_kind = 'string'
              AND created_at >= ${fromIso}::timestamptz
              AND created_at < ${toIso}::timestamptz`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.offer_id !== null) {
        out.offer_id = toFiniteNumber(row.offer_id, 'activation.offer_id');
      }
      if (row.catalog_offer_id !== null) {
        out.catalog_offer_id = toFiniteNumber(
          row.catalog_offer_id,
          'activation.catalog_offer_id',
        );
      }
      if (row.catalog_offer_source !== null) {
        out.catalog_offer_source = row.catalog_offer_source;
      }
      if (row.created_at !== null) {
        out.createdAt = toUtcDate(row.created_at, 'activation.createdAt');
      }
      return out as MissingOrderActivationRow;
    });
  }

  async findOffersByProviderIds(
    offerIds: readonly number[],
  ): Promise<MissingOrderTraceOfferRow[]> {
    const uniqueIds = [...new Set(offerIds)];
    const rows = await this.db.query<RawTraceOfferRow>(
      pgSql`SELECT ${TRACE_OFFER_COLUMNS_SQL}
            FROM ${this.offersTable}
            WHERE offer_id = ANY(${uniqueIds}::bigint[])`,
    );
    return rows.map(rowToTraceOfferRow);
  }

  async findMemberFailedTaps(
    memberId: string,
    window: MissingOrderWindow,
    limit: number,
  ): Promise<MissingOrderFailedTapRow[]> {
    const memberHex = requireObjectIdHex(
      memberId,
      'findMemberFailedTaps.memberId',
    );
    const safeLimit = Math.max(0, Math.min(TAP_LIMIT_GUARD, Math.floor(limit)));
    const rows = await this.db.query<{
      id: string;
      partner: string | null;
      offer_id: number | string | null;
      failure_code: string | null;
      occurred_at: string | null;
    }>(
      pgSql`SELECT
              id,
              partner,
              offer_id,
              failure_code,
              ${OCCURRED_AT_UTC_SQL}
            FROM ${this.trackingTapsTable}
            WHERE user_id = ${memberHex}
              AND result = 'failure'
              AND occurred_at >= ${window.from.toISOString()}::timestamptz
              AND occurred_at < ${window.to.toISOString()}::timestamptz
            ORDER BY occurred_at DESC
            LIMIT ${safeLimit}`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.partner !== null) out.partner = row.partner;
      if (row.offer_id !== null) {
        out.offer_id = toFiniteNumber(row.offer_id, 'tracking_tap.offer_id');
      }
      if (row.failure_code !== null) out.failure_code = row.failure_code;
      if (row.occurred_at !== null) {
        out.occurred_at = toUtcDate(
          row.occurred_at,
          'tracking_tap.occurred_at',
        );
      }
      return out as MissingOrderFailedTapRow;
    });
  }

  async findOldestTap(): Promise<MissingOrderTapLogRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      occurred_at: string | null;
    }>(
      pgSql`SELECT id, ${OCCURRED_AT_UTC_SQL}
            FROM ${this.trackingTapsTable}
            WHERE result = ANY(${['success', 'failure']}::text[])
            ORDER BY occurred_at ASC
            LIMIT 1`,
    );
    if (!row) return null;
    const out: MissingOrderTapLogRow = { _id: row.id };
    return row.occurred_at !== null
      ? { ...out, occurred_at: toUtcDate(row.occurred_at, 'occurred_at') }
      : out;
  }

  async listOpenClaims(
    statuses: readonly string[],
    limit: number,
  ): Promise<MissingOrderOpenClaimRow[]> {
    const statusList = [...statuses];
    const safeLimit = Math.max(
      0,
      Math.min(OPEN_CLAIM_LIMIT_GUARD, Math.floor(limit)),
    );
    const rows = await this.db.query<RawClaimRow>(
      pgSql`SELECT
              id,
              user_id, user_id_kind, user_id_raw,
              order_id, order_id_legacy,
              status,
              partner_record_status,
              partner_record_conversion_ids, partner_record_conversion_ids_kind, partner_record_conversion_ids_raw,
              ${PARTNER_RECORD_LINKED_AT_UTC_SQL}
            FROM ${this.missionOrdersTable}
            WHERE status = ANY(${statusList}::text[])
            ORDER BY (CASE WHEN created_at_kind = 'date' THEN created_at END) ASC NULLS FIRST
            LIMIT ${safeLimit}`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      assignIfDefined(
        out,
        'user_id',
        decodeIdShape(row.user_id, row.user_id_kind, row.user_id_raw),
      );
      if (row.order_id !== null) out.order_id = row.order_id;
      if (row.order_id_legacy !== null) out.orderId = row.order_id_legacy;
      if (row.status !== null) out.status = row.status;
      if (row.partner_record_status !== null) {
        out.partner_record_status = row.partner_record_status;
      }
      assignIfDefined(
        out,
        'partner_record_conversion_ids',
        decodeArrayShape(
          row.partner_record_conversion_ids,
          row.partner_record_conversion_ids_kind,
          row.partner_record_conversion_ids_raw,
        ),
      );
      if (row.partner_record_linked_at !== null) {
        out.partner_record_linked_at = toUtcDate(
          row.partner_record_linked_at,
          'partner_record_linked_at',
        );
      }
      return out as MissingOrderOpenClaimRow;
    });
  }

  async applyPartnerRecord(
    claimId: string,
    expectedStatus: string,
    fields: MissingOrderPartnerRecordFields,
  ): Promise<boolean> {
    const claimHex = requireObjectIdHex(claimId, 'applyPartnerRecord.claimId');
    const sets: PgSqlFragment[] = [];

    if ('status' in fields) {
      const status = typeof fields.status === 'string' ? fields.status : null;
      sets.push(pgSql`status = ${status}`);
    }
    if ('resolved_at' in fields) {
      const resolvedAtIso =
        fields.resolved_at instanceof Date
          ? fields.resolved_at.toISOString()
          : null;
      sets.push(pgSql`resolved_at = ${resolvedAtIso}::timestamptz`);
    }
    if ('resolved_by' in fields) {
      const resolvedBy =
        typeof fields.resolved_by === 'string' ? fields.resolved_by : null;
      sets.push(pgSql`resolved_by = ${resolvedBy}`);
    }
    if ('rejection_reason_type' in fields) {
      const reasonType =
        typeof fields.rejection_reason_type === 'string'
          ? fields.rejection_reason_type
          : null;
      sets.push(pgSql`rejection_reason_type = ${reasonType}`);
    }
    if ('partner_record_status' in fields) {
      const recordStatus =
        typeof fields.partner_record_status === 'string'
          ? fields.partner_record_status
          : null;
      sets.push(pgSql`partner_record_status = ${recordStatus}`);
    }
    if ('partner_record_conversion_ids' in fields) {
      const conversionIds = fields.partner_record_conversion_ids;
      if (conversionIds === null) {
        sets.push(
          pgSql`partner_record_conversion_ids = NULL, partner_record_conversion_ids_kind = 'null', partner_record_conversion_ids_raw = NULL`,
        );
      } else if (Array.isArray(conversionIds)) {
        const list = conversionIds.map((entry) => String(entry));
        sets.push(
          pgSql`partner_record_conversion_ids = ${list}::text[], partner_record_conversion_ids_kind = 'array', partner_record_conversion_ids_raw = NULL`,
        );
      }
    }
    if ('partner_record_linked_at' in fields) {
      const linkedAtIso =
        fields.partner_record_linked_at instanceof Date
          ? fields.partner_record_linked_at.toISOString()
          : null;
      sets.push(pgSql`partner_record_linked_at = ${linkedAtIso}::timestamptz`);
    }
    sets.push(pgSql`updated_at = clock_timestamp()`);

    const count = await this.db.execute(
      pgSql`UPDATE ${this.missionOrdersTable}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ${claimHex} AND status = ${expectedStatus}`,
    );
    return count > 0;
  }

  async findPartnerRecordConversions(
    memberId: string,
    orderNumber: string,
    limit: number,
  ): Promise<MissingOrderConversionRow[]> {
    const memberHex = requireObjectIdHex(
      memberId,
      'findPartnerRecordConversions.memberId',
    );
    const safeLimit = Math.max(0, Math.min(TAP_LIMIT_GUARD, Math.floor(limit)));
    const orderClause = buildTrackedOrderRegexClause(orderNumber);
    const rows = await this.db.query<RawTrackedConversionRow>(
      pgSql`SELECT ${PARTNER_RECORD_CONVERSION_COLUMNS_SQL}
            FROM ${this.conversionsTable}
            WHERE user_id = ${memberHex}
              AND ${orderClause}
            ORDER BY datetime_conversion DESC
            LIMIT ${safeLimit}`,
    );
    return rows.map((row) => {
      const out = decodeBaseTrackedConversion(row);
      if (
        row.rejection_reason_type !== null &&
        row.rejection_reason_type !== undefined
      ) {
        out.rejection_reason_type = row.rejection_reason_type;
      }
      return out;
    });
  }
}
