import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMissingOrdersPortContract,
  type MissingOrdersContractHarness,
} from './missing-orders.port.contract';
import { PostgresMissingOrdersAdapter } from './missing-orders.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[missing-orders postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utcCol = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

function hexOfValue(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return null;
}

function encodeIdShape(value: unknown): {
  val: string | null;
  kind: string | null;
  raw: string | null;
} {
  if (value === undefined) return { val: null, kind: null, raw: null };
  if (value === null) return { val: null, kind: 'null', raw: null };
  if (value instanceof Types.ObjectId) {
    return { val: value.toHexString(), kind: 'objectid', raw: null };
  }
  if (typeof value === 'string') {
    if (/^[0-9a-f]{24}$/.test(value)) {
      return { val: value, kind: 'objectid', raw: null };
    }
    return { val: value, kind: 'string', raw: null };
  }
  return { val: null, kind: 'json', raw: JSON.stringify(value) };
}

function encodeDateShape(value: unknown): {
  val: string | null;
  kind: string | null;
  raw: string | null;
} {
  if (value === undefined) return { val: null, kind: null, raw: null };
  if (value === null) return { val: null, kind: 'null', raw: null };
  if (value instanceof Date) {
    return { val: value.toISOString(), kind: 'date', raw: null };
  }
  if (typeof value === 'string') {
    return { val: null, kind: 'text', raw: JSON.stringify(value) };
  }
  if (typeof value === 'number') {
    return { val: null, kind: 'number', raw: JSON.stringify(value) };
  }
  return { val: null, kind: 'text', raw: JSON.stringify(String(value)) };
}

function encodeArrayShape(value: unknown): {
  val: string[] | null;
  kind: string | null;
  raw: string | null;
} {
  if (value === undefined) return { val: null, kind: null, raw: null };
  if (value === null) return { val: null, kind: 'null', raw: null };
  if (Array.isArray(value)) {
    return { val: value.map(String), kind: 'array', raw: null };
  }
  return { val: null, kind: 'json', raw: JSON.stringify(value) };
}

function serializeNotes(notes: unknown): string | null {
  if (notes === undefined || notes === null) return null;
  if (!Array.isArray(notes)) return JSON.stringify(notes);
  return JSON.stringify(
    notes.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return entry;
      }
      const copy: Record<string, unknown> = {
        ...(entry as Record<string, unknown>),
      };
      if (copy.created_at instanceof Date) {
        copy.created_at = copy.created_at.toISOString();
      }
      return copy;
    }),
  );
}

async function seedClaim(pool: Pool, schema: string, row: Row): Promise<void> {
  const userId = encodeIdShape(row.user_id);
  const offerId = encodeIdShape(row.offer_id);
  const purchaseDate = encodeDateShape(row.purchase_date);
  const evidenceRefs = encodeArrayShape(row.evidence_refs);
  const tapId = encodeIdShape(row.tap_id);
  const submittedAt = encodeDateShape(row.partner_submitted_at);
  const conversionIds = encodeArrayShape(row.partner_record_conversion_ids);
  const createdAt = encodeDateShape(row.createdAt);

  await pool.query(
    `INSERT INTO "${schema}".mission_orders (
       id,
       user_id, user_id_kind, user_id_raw,
       offer_id, offer_id_kind, offer_id_raw,
       customer_snapshot, offer_snapshot,
       order_id,
       purchase_date, purchase_date_kind, purchase_date_raw,
       order_amount, currency, remarks,
       evidence_refs, evidence_refs_kind, evidence_refs_raw,
       notes,
       assigned_to, resolution_note, rejection_reason, rejection_reason_type,
       resolved_at,
       schema_version,
       order_id_legacy, purchase_date_legacy, note,
       tap_id, tap_id_kind, tap_id_raw,
       status, amount,
       partner_submitted_at, partner_submitted_at_kind, partner_submitted_at_raw,
       partner_submitted_by, partner_submitted_by_name, partner_submitted_to,
       partner_record_conversion_ids, partner_record_conversion_ids_kind, partner_record_conversion_ids_raw,
       partner_record_status,
       partner_record_linked_at,
       resolved_by,
       created_at, created_at_kind, created_at_raw,
       updated_at
     ) VALUES (
       $1,
       $2, $3, $4::jsonb,
       $5, $6, $7::jsonb,
       $8::jsonb, $9::jsonb,
       $10,
       $11::timestamptz, $12, $13::jsonb,
       $14, $15, $16,
       $17::text[], $18, $19::jsonb,
       $20::jsonb,
       $21, $22, $23, $24,
       $25::timestamptz,
       $26,
       $27, $28, $29,
       $30, $31, $32::jsonb,
       $33, $34,
       $35::timestamptz, $36, $37::jsonb,
       $38, $39, $40,
       $41::text[], $42, $43::jsonb,
       $44,
       $45::timestamptz,
       $46,
       $47::timestamptz, $48, $49::jsonb,
       $50::timestamptz
     )`,
    [
      hexOfValue(row._id),
      userId.val,
      userId.kind,
      userId.raw,
      offerId.val,
      offerId.kind,
      offerId.raw,
      row.customer_snapshot != null
        ? JSON.stringify(row.customer_snapshot)
        : null,
      row.offer_snapshot != null ? JSON.stringify(row.offer_snapshot) : null,
      row.order_id ?? null,
      purchaseDate.val,
      purchaseDate.kind,
      purchaseDate.raw,
      row.order_amount != null ? String(row.order_amount) : null,
      row.currency ?? null,
      row.remarks ?? null,
      evidenceRefs.val,
      evidenceRefs.kind,
      evidenceRefs.raw,
      serializeNotes(row.notes),
      row.assigned_to ?? null,
      row.resolution_note ?? null,
      row.rejection_reason ?? null,
      row.rejection_reason_type ?? null,
      isoOrNull(row.resolved_at),
      row.schema_version ?? null,
      row.orderId ?? null,
      row.purchaseDate ?? null,
      row.note ?? null,
      tapId.val,
      tapId.kind,
      tapId.raw,
      row.status ?? null,
      row.amount != null ? String(row.amount) : null,
      submittedAt.val,
      submittedAt.kind,
      submittedAt.raw,
      row.partner_submitted_by ?? null,
      row.partner_submitted_by_name ?? null,
      row.partner_submitted_to ?? null,
      conversionIds.val,
      conversionIds.kind,
      conversionIds.raw,
      row.partner_record_status ?? null,
      isoOrNull(row.partner_record_linked_at),
      row.resolved_by ?? null,
      createdAt.val,
      createdAt.kind,
      createdAt.raw,
      isoOrNull(row.updatedAt),
    ],
  );
}

async function seedMember(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = hexOfValue(row._id);
  await pool.query(
    `INSERT INTO "${schema}".users (id, id_firebase, email, username, phone, market)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      typeof row.id_firebase === 'string'
        ? row.id_firebase
        : `synthetic-firebase-${id}`,
      row.email ?? null,
      row.username ?? null,
      row.phone ?? null,
      row.market ?? null,
    ],
  );
}

async function seedOffer(pool: Pool, schema: string, row: Row): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, source, offer_name, offer_name_display,
       provider_offer_id, affiliate_network_id, brand_id,
       tracking_period_mode, tracking_mode, tracking_days, validation_terms,
       max_cap, upsize_max_cap,
       upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
       custom_terms
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8,
       $9, $10, $11::numeric, $12::numeric,
       $13::numeric, $14::numeric,
       $15, $16, $17, $18,
       $19
     )`,
    [
      hexOfValue(row._id),
      row.offer_id ?? null,
      row.source ?? null,
      row.offer_name ?? null,
      row.offer_name_display ?? null,
      row.provider_offer_id ?? null,
      row.affiliate_network_id ?? null,
      row.brand_id != null ? hexOfValue(row.brand_id) : null,
      row.tracking_period_mode ?? null,
      row.tracking_mode ?? null,
      row.tracking_days != null ? String(row.tracking_days) : null,
      row.validation_terms != null ? String(row.validation_terms) : null,
      row.max_cap != null ? String(row.max_cap) : null,
      row.upsize_max_cap != null ? String(row.upsize_max_cap) : null,
      row.upsize_start_date ?? null,
      row.upsize_end_date ?? null,
      row.upsize_start_time ?? null,
      row.upsize_end_time ?? null,
      row.terms ?? null,
    ],
  );
}

async function seedConversion(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const conversionIdNumeric =
    typeof row.conversion_id === 'number'
      ? row.conversion_id
      : Number(String(row.conversion_id ?? '0').replace(/\D+/g, '') || '1');
  await pool.query(
    `INSERT INTO "${schema}".conversions (
       id, conversion_id, provider_conversion_id, offer_id, offer_name,
       merchant_id, user_id, adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
       conversion_status, rejection_reason_type, datetime_conversion,
       currency, sale_amount, payout, raw
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10, $11, $12,
       $13, $14, $15::timestamptz,
       $16, $17::numeric, $18::numeric, $19::jsonb
     )`,
    [
      hexOfValue(row._id),
      conversionIdNumeric,
      row.provider_conversion_id ?? null,
      typeof row.offer_id === 'number' ? row.offer_id : 1,
      row.offer_name ?? 'Offer',
      typeof row.merchant_id === 'number' ? row.merchant_id : 1,
      row.user_id != null ? hexOfValue(row.user_id) : null,
      row.adv_sub1 ?? null,
      row.adv_sub2 ?? null,
      row.adv_sub3 ?? null,
      row.adv_sub4 ?? null,
      row.adv_sub5 ?? null,
      row.conversion_status ?? 'pending',
      row.rejection_reason_type ?? null,
      isoOrNull(row.datetime_conversion) ?? '2026-10-01T00:00:00.000Z',
      row.currency ?? 'THB',
      row.sale_amount != null ? String(row.sale_amount) : '0',
      row.payout != null ? String(row.payout) : '0',
      row.raw != null ? JSON.stringify(row.raw) : null,
    ],
  );
}

async function seedFeeRate(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const systemPresent = 'system' in row;
  const maxCapPresent = 'max_cap' in row;
  const systemVal = row.system;
  const maxCapVal = row.max_cap;
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k !== '_id' && k !== 'system' && k !== 'max_cap') extra[k] = v;
  }
  await pool.query(
    `INSERT INTO "${schema}".fee_rates (
       id,
       system, system_stored, system_kind, system_raw,
       max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
       extra
     ) VALUES (
       $1,
       $2::numeric, $3, $4, $5,
       $6::numeric, $7, $8, $9,
       $10::jsonb
     )`,
    [
      hexOfValue(row._id),
      typeof systemVal === 'number' ? String(systemVal) : null,
      systemPresent ? true : null,
      !systemPresent
        ? null
        : systemVal === null
          ? 'null'
          : typeof systemVal === 'number'
            ? 'number'
            : 'text',
      systemPresent && typeof systemVal === 'string' ? systemVal : null,
      typeof maxCapVal === 'number' ? String(maxCapVal) : null,
      maxCapPresent ? true : null,
      !maxCapPresent
        ? null
        : maxCapVal === null
          ? 'null'
          : typeof maxCapVal === 'number'
            ? 'number'
            : 'text',
      maxCapPresent && typeof maxCapVal === 'string' ? maxCapVal : null,
      JSON.stringify(extra),
    ],
  );
}

async function seedDeeplink(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const userId = row.user_id;
  const userHex = userId != null ? hexOfValue(userId) : null;
  const userKind =
    userId === undefined
      ? null
      : userId === null
        ? 'null'
        : userId instanceof Types.ObjectId
          ? 'objectid'
          : /^[0-9a-f]{24}$/.test(String(userId))
            ? 'objectid'
            : 'string';

  const offerIdVal = typeof row.offer_id === 'number' ? row.offer_id : null;
  const offerIdText = typeof row.offer_id === 'string' ? row.offer_id : null;
  const offerIdKind =
    row.offer_id === undefined
      ? null
      : row.offer_id === null
        ? 'null'
        : typeof row.offer_id === 'number'
          ? 'number'
          : 'string';

  const sourceStr = typeof row.source === 'string' ? row.source : null;
  const sourceKind =
    row.source === undefined
      ? null
      : row.source === null
        ? 'null'
        : typeof row.source === 'string'
          ? 'string'
          : 'number';

  const clickArr = Array.isArray(row.click_date)
    ? (row.click_date as unknown[]).map((d) =>
        d instanceof Date ? d.toISOString() : String(d),
      )
    : null;
  const clickKind =
    row.click_date === undefined
      ? null
      : row.click_date === null
        ? 'null'
        : Array.isArray(row.click_date)
          ? 'array'
          : 'text';

  await pool.query(
    `INSERT INTO "${schema}".deeplinks (
       id,
       offer_id, offer_id_text, offer_id_kind,
       user_id, user_id_kind,
       source, source_kind,
       click_date, click_date_kind,
       created_at, updated_at
     ) VALUES (
       $1,
       $2, $3, $4,
       $5, $6,
       $7, $8,
       $9::timestamptz[], $10,
       $11::timestamptz, $12::timestamptz
     )`,
    [
      hexOfValue(row._id),
      offerIdVal,
      offerIdText,
      offerIdKind,
      userHex,
      userKind,
      sourceStr,
      sourceKind,
      clickArr,
      clickKind,
      isoOrNull(row.createdAt),
      isoOrNull(row.updatedAt),
    ],
  );
}

async function seedActivation(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const userId = row.user_id;
  const boxedObjectId =
    userId != null &&
    typeof userId === 'object' &&
    '__pgKind' in userId &&
    'hex' in userId &&
    (userId as { __pgKind?: string }).__pgKind === 'objectid';
  const userKind =
    userId == null
      ? null
      : boxedObjectId || userId instanceof Types.ObjectId
        ? 'objectid'
        : 'string';
  const userVal = boxedObjectId
    ? hexOfValue((userId as { __pgKind?: string; hex: string }).hex)
    : userId != null
      ? hexOfValue(userId)
      : null;
  await pool.query(
    `INSERT INTO "${schema}".gogosense_activation_events (
       id, user_id, user_id_kind,
       offer_id, catalog_offer_id, catalog_offer_source,
       deeplink, created_at, updated_at
     ) VALUES (
       $1, $2, $3,
       $4, $5, $6,
       $7, $8::timestamptz, $9::timestamptz
     )`,
    [
      hexOfValue(row._id),
      userVal,
      userKind,
      row.offer_id ?? null,
      row.catalog_offer_id ?? null,
      row.catalog_offer_source ?? null,
      row.deeplink ?? null,
      isoOrNull(row.createdAt),
      isoOrNull(row.updatedAt),
    ],
  );
}

async function seedTap(pool: Pool, schema: string, row: Row): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".tracking_taps (
       id, occurred_at, flow, partner, user_id, offer_id,
       result, failure_code, http_status
     ) VALUES (
       $1, $2::timestamptz, $3, $4, $5, $6,
       $7, $8, $9
     )`,
    [
      hexOfValue(row._id),
      isoOrNull(row.occurred_at) ?? '2026-09-01T00:00:00.000Z',
      row.flow ?? 'involve_create_affiliate',
      row.partner ?? 'involve',
      row.user_id != null ? hexOfValue(row.user_id) : null,
      row.offer_id ?? null,
      row.result ?? 'failure',
      row.failure_code ?? null,
      row.http_status ?? null,
    ],
  );
}

async function readStoredClaims(pool: Pool, schema: string): Promise<Row[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT
       id,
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
       order_id_legacy, purchase_date_legacy, note,
       tap_id, tap_id_kind, tap_id_raw,
       status, amount,
       ${utcCol('partner_submitted_at')}, partner_submitted_at_kind, partner_submitted_at_raw,
       partner_submitted_by, partner_submitted_by_name, partner_submitted_to,
       partner_record_conversion_ids, partner_record_conversion_ids_kind, partner_record_conversion_ids_raw,
       partner_record_status,
       ${utcCol('partner_record_linked_at')},
       resolved_by,
       ${utcCol('created_at')}, created_at_kind, created_at_raw,
       ${utcCol('updated_at')}
     FROM "${schema}".mission_orders
     ORDER BY id ASC`,
  );
  return result.rows.map((raw) => {
    const out: Row = { _id: raw.id };
    if (raw.user_id_kind === 'objectid' || raw.user_id_kind === 'string') {
      out.user_id = raw.user_id;
    } else if (raw.user_id_kind === 'null') out.user_id = null;
    else if (raw.user_id_kind === 'json') out.user_id = raw.user_id_raw;

    if (raw.offer_id_kind === 'objectid' || raw.offer_id_kind === 'string') {
      out.offer_id = raw.offer_id;
    } else if (raw.offer_id_kind === 'null') out.offer_id = null;
    else if (raw.offer_id_kind === 'json') out.offer_id = raw.offer_id_raw;

    if (raw.customer_snapshot !== null) {
      out.customer_snapshot = raw.customer_snapshot;
    }
    if (raw.offer_snapshot !== null) out.offer_snapshot = raw.offer_snapshot;
    if (raw.order_id !== null) out.order_id = raw.order_id;
    if (raw.purchase_date_kind === 'date' && raw.purchase_date !== null) {
      out.purchase_date = new Date(String(raw.purchase_date));
    } else if (raw.purchase_date_kind === 'null') out.purchase_date = null;
    else if (
      raw.purchase_date_kind === 'text' ||
      raw.purchase_date_kind === 'number'
    ) {
      out.purchase_date = raw.purchase_date_raw;
    }
    if (raw.order_amount !== null) {
      out.order_amount = Number(raw.order_amount);
    }
    if (raw.currency !== null) out.currency = raw.currency;
    if (raw.remarks !== null) out.remarks = raw.remarks;
    if (raw.evidence_refs_kind === 'array') {
      out.evidence_refs = raw.evidence_refs ?? [];
    } else if (raw.evidence_refs_kind === 'null') out.evidence_refs = null;
    else if (raw.evidence_refs_kind === 'json') {
      out.evidence_refs = raw.evidence_refs_raw;
    }
    if (raw.notes !== null && Array.isArray(raw.notes)) {
      out.notes = raw.notes.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return entry;
        }
        const copy = { ...(entry as Row) };
        if (typeof copy.created_at === 'string') {
          copy.created_at = new Date(copy.created_at);
        }
        return copy;
      });
    }
    if (raw.assigned_to !== null) out.assigned_to = raw.assigned_to;
    if (raw.resolution_note !== null) out.resolution_note = raw.resolution_note;
    if (raw.rejection_reason !== null) {
      out.rejection_reason = raw.rejection_reason;
    }
    if (raw.rejection_reason_type !== null) {
      out.rejection_reason_type = raw.rejection_reason_type;
    }
    if (raw.resolved_at !== null) {
      out.resolved_at = new Date(String(raw.resolved_at));
    }
    if (raw.schema_version !== null) out.schema_version = raw.schema_version;
    if (raw.order_id_legacy !== null) out.orderId = raw.order_id_legacy;
    if (raw.purchase_date_legacy !== null) {
      out.purchaseDate = raw.purchase_date_legacy;
    }
    if (raw.note !== null) out.note = raw.note;
    if (raw.status !== null) out.status = raw.status;
    if (raw.amount !== null) out.amount = raw.amount;
    if (
      raw.partner_submitted_at_kind === 'date' &&
      raw.partner_submitted_at !== null
    ) {
      out.partner_submitted_at = new Date(String(raw.partner_submitted_at));
    } else if (raw.partner_submitted_at_kind === 'null') {
      out.partner_submitted_at = null;
    } else if (
      raw.partner_submitted_at_kind === 'text' ||
      raw.partner_submitted_at_kind === 'number'
    ) {
      out.partner_submitted_at = raw.partner_submitted_at_raw;
    }
    if (raw.partner_submitted_by !== null) {
      out.partner_submitted_by = raw.partner_submitted_by;
    }
    if (raw.partner_submitted_by_name !== null) {
      out.partner_submitted_by_name = raw.partner_submitted_by_name;
    }
    if (raw.partner_submitted_to !== null) {
      out.partner_submitted_to = raw.partner_submitted_to;
    }
    if (raw.partner_record_conversion_ids_kind === 'array') {
      out.partner_record_conversion_ids =
        raw.partner_record_conversion_ids ?? [];
    } else if (raw.partner_record_conversion_ids_kind === 'null') {
      out.partner_record_conversion_ids = null;
    } else if (raw.partner_record_conversion_ids_kind === 'json') {
      out.partner_record_conversion_ids = raw.partner_record_conversion_ids_raw;
    }
    if (raw.partner_record_status !== null) {
      out.partner_record_status = raw.partner_record_status;
    }
    if (raw.partner_record_linked_at !== null) {
      out.partner_record_linked_at = new Date(
        String(raw.partner_record_linked_at),
      );
    }
    if (raw.resolved_by !== null) out.resolved_by = raw.resolved_by;
    if (raw.created_at_kind === 'date' && raw.created_at !== null) {
      out.createdAt = new Date(String(raw.created_at));
    } else if (raw.created_at_kind === 'null') out.createdAt = null;
    else if (
      raw.created_at_kind === 'text' ||
      raw.created_at_kind === 'number'
    ) {
      out.createdAt = raw.created_at_raw;
    }
    if (raw.updated_at !== null) {
      out.updatedAt = new Date(String(raw.updated_at));
    }
    return out;
  });
}

async function createBrokenViews(pool: Pool, brokenSchema: string) {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".mission_orders AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           'null'::jsonb AS user_id_raw,
           (1 / 0)::text AS offer_id,
           (1 / 0)::text AS offer_id_kind,
           'null'::jsonb AS offer_id_raw,
           '{}'::jsonb AS customer_snapshot,
           '{}'::jsonb AS offer_snapshot,
           (1 / 0)::text AS order_id,
           now() AS purchase_date,
           (1 / 0)::text AS purchase_date_kind,
           'null'::jsonb AS purchase_date_raw,
           (1 / 0)::text AS order_amount,
           (1 / 0)::text AS currency,
           (1 / 0)::text AS remarks,
           ARRAY[]::text[] AS evidence_refs,
           (1 / 0)::text AS evidence_refs_kind,
           'null'::jsonb AS evidence_refs_raw,
           '[]'::jsonb AS notes,
           (1 / 0)::text AS assigned_to,
           (1 / 0)::text AS resolution_note,
           (1 / 0)::text AS rejection_reason,
           (1 / 0)::text AS rejection_reason_type,
           now() AS resolved_at,
           (1 / 0)::integer AS schema_version,
           (1 / 0)::text AS legacy_collection,
           (1 / 0)::text AS legacy_id,
           (1 / 0)::text AS dedupe_key,
           (1 / 0)::text AS migration_checksum,
           now() AS source_updated_at,
           now() AS migrated_at,
           (1 / 0)::text AS seed_marker,
           (1 / 0)::text AS seed_record_key,
           ARRAY[]::text[] AS attachments,
           (1 / 0)::text AS order_id_legacy,
           (1 / 0)::text AS purchase_date_legacy,
           (1 / 0)::text AS note,
           (1 / 0)::text AS tap_id,
           (1 / 0)::text AS tap_id_kind,
           'null'::jsonb AS tap_id_raw,
           now() AS tap_occurred_at,
           (1 / 0)::text AS tap_partner,
           (1 / 0)::text AS tap_flow,
           (1 / 0)::text AS tap_client_platform,
           (1 / 0)::text AS tap_client_version,
           (1 / 0)::text AS status,
           (1 / 0)::text AS amount,
           now() AS partner_submitted_at,
           (1 / 0)::text AS partner_submitted_at_kind,
           'null'::jsonb AS partner_submitted_at_raw,
           (1 / 0)::text AS partner_submitted_by,
           (1 / 0)::text AS partner_submitted_by_name,
           (1 / 0)::text AS partner_submitted_to,
           ARRAY[]::text[] AS partner_record_conversion_ids,
           (1 / 0)::text AS partner_record_conversion_ids_kind,
           'null'::jsonb AS partner_record_conversion_ids_raw,
           (1 / 0)::text AS partner_record_status,
           now() AS partner_record_linked_at,
           (1 / 0)::text AS resolved_by,
           now() AS created_at,
           (1 / 0)::text AS created_at_kind,
           'null'::jsonb AS created_at_raw,
           now() AS updated_at,
           'null'::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::bigint AS provider_offer_id,
           (1 / 0)::text AS affiliate_network_id,
           (1 / 0)::text AS brand_id,
           (1 / 0)::text AS tracking_period_mode,
           (1 / 0)::text AS tracking_mode,
           (1 / 0)::numeric AS tracking_days,
           (1 / 0)::numeric AS validation_terms,
           (1 / 0)::numeric AS max_cap,
           (1 / 0)::numeric AS upsize_max_cap,
           (1 / 0)::text AS upsize_start_date,
           (1 / 0)::text AS upsize_end_date,
           (1 / 0)::text AS upsize_start_time,
           (1 / 0)::text AS upsize_end_time
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id, (1 / 0)::text AS market
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".conversions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS adv_sub1,
           (1 / 0)::text AS adv_sub2,
           (1 / 0)::text AS adv_sub3,
           (1 / 0)::text AS adv_sub4,
           (1 / 0)::text AS adv_sub5,
           (1 / 0)::bigint AS conversion_id,
           (1 / 0)::text AS provider_conversion_id,
           false AS quest_synthetic_reward,
           (1 / 0)::text AS reward_idempotency_key,
           (1 / 0)::text AS quest_payout_key,
           (1 / 0)::text AS conversion_status,
           (1 / 0)::text AS rejection_reason_type,
           now() AS datetime_conversion,
           NULL::text AS datetime_conversion_kind,
           NULL::jsonb AS datetime_conversion_raw,
           NULL::text[] AS stored_absent_keys,
           (1 / 0)::numeric AS payout,
           (1 / 0)::text AS currency,
           (1 / 0)::numeric AS terms_fee_percent,
           (1 / 0)::numeric AS terms_max_cap,
           (1 / 0)::numeric AS locked_cashback,
           now() AS created_at,
           now() AS updated_at,
           now() AS lifecycle_occurred_at,
           false AS flagged,
           false AS ingest_fx_pending,
           (1 / 0)::numeric AS catalog_max_cap,
           (1 / 0)::text AS catalog_offer_source,
           (1 / 0)::bigint AS catalog_offer_id,
           (1 / 0)::text AS attribution_source,
           false AS upsize_window_matched,
           (1 / 0)::numeric AS upsize_max_cap_snapshot,
           (1 / 0)::text AS source,
           (1 / 0)::text AS partner_status,
           now() AS partner_paid_at,
           now() AS partner_approved_at,
           now() AS partner_reversal_open_at,
           '{}'::jsonb AS raw
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".fee_rates AS
    SELECT (1 / 0)::bigint AS row_id,
           (1 / 0)::text AS id,
           (1 / 0)::numeric AS system,
           true AS system_stored,
           (1 / 0)::text AS system_kind,
           (1 / 0)::text AS system_raw,
           (1 / 0)::numeric AS max_cap,
           true AS max_cap_stored,
           (1 / 0)::text AS max_cap_kind,
           (1 / 0)::text AS max_cap_raw
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".deeplinks AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::text AS source,
           (1 / 0)::text AS source_kind,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_id_text,
           (1 / 0)::text AS offer_id_kind,
           ARRAY[]::timestamptz[] AS click_date,
           (1 / 0)::text AS click_date_kind,
           now() AS created_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogosense_activation_events AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::double precision AS offer_id,
           (1 / 0)::bigint AS catalog_offer_id,
           (1 / 0)::text AS catalog_offer_source,
           now() AS created_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".tracking_taps AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS partner,
           (1 / 0)::double precision AS offer_id,
           (1 / 0)::text AS result,
           (1 / 0)::text AS failure_code,
           now() AS occurred_at
    WHERE (1 / 0) = 0;
  `);
}

describePostgres('PostgresMissingOrdersAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('missingorders');
    brokenSchema = await server.createSchema('missingordersbroken');
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (activePool: Pool = pool): MissingOrdersContractHarness => ({
    port: () => new PostgresMissingOrdersAdapter(activePool, schema),
    transactions: () => new DirectPgTransactionAdapter(activePool),
    reset: async () => {
      await activePool.query(
        `TRUNCATE "${schema}".mission_orders, "${schema}".offers, "${schema}".conversions, "${schema}".fee_rates, "${schema}".deeplinks, "${schema}".gogosense_activation_events, "${schema}".tracking_taps, "${schema}".users CASCADE`,
      );
    },
    insert: async (rows) => {
      for (const claim of rows.claims ?? []) {
        await seedClaim(activePool, schema, claim);
      }
      for (const member of rows.members ?? []) {
        await seedMember(activePool, schema, member);
      }
      for (const offer of rows.offers ?? []) {
        await seedOffer(activePool, schema, offer);
      }
      for (const conversion of rows.conversions ?? []) {
        await seedConversion(activePool, schema, conversion);
      }
      for (const fee of rows.feeRates ?? []) {
        await seedFeeRate(activePool, schema, fee);
      }
      for (const deeplink of rows.deeplinks ?? []) {
        await seedDeeplink(activePool, schema, deeplink);
      }
      for (const activation of rows.activations ?? []) {
        await seedActivation(activePool, schema, activation);
      }
      for (const tap of rows.taps ?? []) {
        await seedTap(activePool, schema, tap);
      }
    },
    storedClaims: () => readStoredClaims(activePool, schema),
    idOf: (hex) => hex,
    hexOf: (id) => String(id),
    brokenPort: () =>
      new PostgresMissingOrdersAdapter(activePool, brokenSchema),
    isStoreDownError: (error) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
    omitVersion: true,
    uniqueMemberPhone: true,
    numericConversionIds: true,
    numericValidationTerms: true,
    closedTapResults: true,
    requiredConversionMerchantId: true,
    objectIdOwnerOf: (hex) => ({ __pgKind: 'objectid', hex }),
  });

  describeMissingOrdersPortContract('PostgreSQL', () => harness());

  describe('on PostgreSQL only', () => {
    it('rejects an uncastable offer id in findOfferForTrace', async () => {
      await expect(
        harness().port().findOfferForTrace('not an id'),
      ).rejects.toThrow(/Invalid ObjectId hex/);
    });

    it('rejects an unsafe schema name', () => {
      expect(
        () => new PostgresMissingOrdersAdapter(pool, 'a"; DROP'),
      ).toThrow();
    });
  });

  describeZones(
    'under a non-UTC PostgreSQL session timezone (America/New_York)',
    () => {
      let zonePool: Pool;
      let database: string;

      beforeAll(async () => {
        const current = await pool.query<{ name: string }>(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = current.rows[0].name;
        await pool.query(
          `ALTER DATABASE ${database} SET TimeZone = 'America/New_York'`,
        );
        zonePool = server.newPool(4);
      });

      afterAll(async () => {
        await zonePool?.end();
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeMissingOrdersPortContract('PostgreSQL, America/New_York', () =>
        harness(zonePool),
      );
    },
  );
});
