import { Types } from 'mongoose';
import type { Pool } from 'pg';

type Row = Record<string, unknown>;

function hexOfValue(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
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
    return {
      val: value.toHexString().toLowerCase(),
      kind: 'objectid',
      raw: null,
    };
  }
  if (typeof value === 'string') {
    return { val: value, kind: 'string', raw: null };
  }
  if (typeof value === 'object' && '_id' in (value as Row)) {
    const inner = (value as Row)._id;
    return {
      val: null,
      kind: 'json',
      raw: JSON.stringify({ _id: hexOfValue(inner) }),
    };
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
      const copy: Row = { ...(entry as Row) };
      if (copy.created_at instanceof Date) {
        copy.created_at = copy.created_at.toISOString();
      }
      if (copy.createdAt instanceof Date) {
        copy.createdAt = copy.createdAt.toISOString();
      }
      return copy;
    }),
  );
}

export async function seedPgMissingOrderClaim(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const userId = encodeIdShape(row.user_id);
  const offerId = encodeIdShape(row.offer_id);
  const purchaseDate = encodeDateShape(row.purchase_date);
  const evidenceRefs = encodeArrayShape(row.evidence_refs);
  const tapId = encodeIdShape(row.tap_id);
  const submittedAt = encodeDateShape(row.partner_submitted_at);
  const conversionIds = encodeArrayShape(row.partner_record_conversion_ids);
  const createdAt = encodeDateShape(row.createdAt);
  const attachments = Array.isArray(row.attachments)
    ? row.attachments.map(String)
    : null;

  const extra: Row = {};
  if (row.created_at instanceof Date) {
    extra.created_at = row.created_at.toISOString();
  }
  if (row.created_at instanceof Date) {
    extra.created_at = row.created_at.toISOString();
  }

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
       updated_at,
       extra,
       attachments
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
       $50::timestamptz,
       $51::jsonb,
       $52::text[]
     )
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       notes = EXCLUDED.notes,
       updated_at = EXCLUDED.updated_at`,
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
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      attachments,
    ],
  );
}

export async function seedPgMissingOrderMember(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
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

export async function seedPgMissingOrderOffer(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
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

let missingOrderConvSeq = 0;

export async function seedPgMissingOrderConversion(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  missingOrderConvSeq += 1;
  const absent: string[] = [];
  if (row.conversion_id === undefined) absent.push('conversion_id');
  if (row.offer_name === undefined) absent.push('offer_name');
  if (row.currency === undefined) absent.push('currency');
  if (row.payout === undefined) absent.push('payout');
  if (row.datetime_conversion === undefined) absent.push('datetime_conversion');

  const convIdNumeric =
    typeof row.conversion_id === 'number'
      ? row.conversion_id
      : -10000 - missingOrderConvSeq;

  const dtIso = isoOrNull(row.datetime_conversion);
  const dtKind =
    row.datetime_conversion === undefined
      ? null
      : row.datetime_conversion instanceof Date
        ? 'date'
        : typeof row.datetime_conversion === 'string'
          ? 'text'
          : 'other';
  const dtRaw =
    row.datetime_conversion !== undefined &&
    !(row.datetime_conversion instanceof Date)
      ? JSON.stringify(row.datetime_conversion)
      : null;

  const lcIso = isoOrNull(row.lifecycle_occurred_at);
  const extra: Row = {};
  if (row.lifecycle_occurred_at !== undefined && lcIso === null) {
    extra.__raw_fields = { lifecycle_occurred_at: row.lifecycle_occurred_at };
  }

  await pool.query(
    `INSERT INTO "${schema}".conversions (
       id, conversion_id, provider_conversion_id, offer_id, offer_name,
       merchant_id, user_id, adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
       conversion_status, rejection_reason_type,
       datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
       currency, sale_amount, payout, raw,
       terms_fee_percent, terms_max_cap, locked_cashback,
       catalog_max_cap, catalog_offer_source, catalog_offer_id,
       flagged, updated_at, lifecycle_occurred_at,
       stored_absent_keys, extra
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10, $11, $12,
       $13, $14,
       $15::timestamptz, $16, $17::jsonb,
       $18, $19::numeric, $20::numeric, $21::jsonb,
       $22::numeric, $23::numeric, $24::numeric,
       $25::numeric, $26, $27,
       $28, $29::timestamptz, $30::timestamptz,
       $31::text[], $32::jsonb
     )`,
    [
      hexOfValue(row._id),
      convIdNumeric,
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
      dtIso ?? '1970-01-01T00:00:00.000Z',
      dtKind,
      dtRaw,
      row.currency ?? 'THB',
      row.sale_amount != null ? String(row.sale_amount) : '0',
      row.payout != null ? String(row.payout) : '0',
      row.raw != null ? JSON.stringify(row.raw) : null,
      row.terms_fee_percent != null ? String(row.terms_fee_percent) : null,
      row.terms_max_cap != null ? String(row.terms_max_cap) : null,
      row.locked_cashback != null ? String(row.locked_cashback) : null,
      row.catalog_max_cap != null ? String(row.catalog_max_cap) : null,
      row.catalog_offer_source ?? null,
      typeof row.catalog_offer_id === 'number' ? row.catalog_offer_id : null,
      typeof row.flagged === 'boolean' ? row.flagged : null,
      isoOrNull(row.updatedAt),
      lcIso,
      absent,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function seedPgMissingOrderFeeRate(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const systemPresent = 'system' in row;
  const maxCapPresent = 'max_cap' in row;
  const systemVal = row.system;
  const maxCapVal = row.max_cap;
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
      '{}',
    ],
  );
}

export async function seedPgMissingOrderDeeplink(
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
        : userId instanceof Types.ObjectId ||
            /^[0-9a-f]{24}$/.test(String(userId))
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

export async function seedPgMissingOrderActivation(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const userId = row.user_id;
  const userKind =
    userId == null
      ? null
      : userId instanceof Types.ObjectId
        ? 'objectid'
        : 'string';
  const userVal = userId != null ? hexOfValue(userId) : null;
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

export async function seedPgMissingOrderTap(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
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
      'partner' in row ? (row.partner ?? null) : 'involve',
      row.user_id != null ? hexOfValue(row.user_id) : null,
      row.offer_id ?? null,
      row.result ?? 'failure',
      row.failure_code ?? null,
      row.http_status ?? null,
    ],
  );
}
