import { Types } from 'mongoose';

import { asIsoOrNull } from 'src/customer-billing/postgres-billing.helpers';
import { plainRows } from 'src/offer/offer-plain-rows';
import type { TestPostgres } from 'src/test-support/local-postgres';

import {
  OFFER_BOOL_FIELDS,
  OFFER_DATE_FIELDS,
  OFFER_JSONB_FIELDS,
  OFFER_NUMERIC_FIELDS,
  OFFER_STRING_FIELDS,
} from '../admin-offer-postgres.helpers';

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

function toHexId(value: unknown): string {
  return value instanceof Types.ObjectId
    ? value.toHexString().toLowerCase()
    : String(value).toLowerCase();
}

export async function seedOfferRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id = toHexId(row._id);
  const cols: string[] = ['id'];
  const vals: unknown[] = [id];
  const casts: string[] = [''];
  const nullFields: string[] = [];
  const rawOverrides: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};

  const pushCol = (col: string, val: unknown, cast = '') => {
    cols.push(col);
    vals.push(val);
    casts.push(cast);
  };

  for (const [k, v] of Object.entries(row)) {
    if (k === '_id' || v === undefined) continue;
    if (k === 'createdAt') {
      if (v === null) nullFields.push('createdAt');
      else pushCol('created_at', asIsoOrNull(v), '::timestamptz');
    } else if (k === 'updatedAt') {
      if (v === null) nullFields.push('updatedAt');
      else pushCol('updated_at', asIsoOrNull(v), '::timestamptz');
    } else if (k === 'source') {
      if (v === null) {
        extra._pg_source_is_null = true;
        nullFields.push('source');
      } else {
        pushCol('source', String(v));
      }
    } else if (k === 'disabled') {
      if (v === null) nullFields.push('disabled');
      else if (typeof v === 'boolean') pushCol('disabled', v);
      else pushCol('disabled_text', String(v));
    } else if (k === 'brand_id') {
      if (v === null) nullFields.push('brand_id');
      else pushCol('brand_id', toHexId(v));
    } else if (k === 'merchant_domains') {
      if (v === null) nullFields.push('merchant_domains');
      else
        pushCol('merchant_domains', (v as unknown[]).map(String), '::text[]');
    } else if (OFFER_NUMERIC_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else if (typeof v === 'number') pushCol(k, String(v));
      else rawOverrides[k] = plainRows([v])[0];
    } else if (OFFER_BOOL_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else if (typeof v === 'boolean') pushCol(k, v);
      else rawOverrides[k] = plainRows([v])[0];
    } else if (OFFER_DATE_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else pushCol(k, asIsoOrNull(v), '::timestamptz');
    } else if (OFFER_JSONB_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else pushCol(k, JSON.stringify(plainRows([v])[0]), '::jsonb');
    } else if (OFFER_STRING_FIELDS.has(k)) {
      if (v === null) nullFields.push(k);
      else if (typeof v === 'string') pushCol(k, v);
      else rawOverrides[k] = plainRows([v])[0];
    } else {
      extra[k] = plainRows([v])[0];
    }
  }

  if (nullFields.length > 0) extra._pg_null_fields = nullFields;
  if (Object.keys(rawOverrides).length > 0) {
    extra._pg_raw_overrides = rawOverrides;
  }
  if (Object.keys(extra).length > 0) {
    pushCol('extra', JSON.stringify(extra), '::jsonb');
  }

  const placeholders = cols.map((_, idx) => `$${idx + 1}${casts[idx]}`);
  await pool.query(
    `INSERT INTO "${schema}".offers (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`,
    vals,
  );
}

export async function seedTermsRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id = toHexId(row._id);
  const nullFields: string[] = [];
  const extra: Record<string, unknown> = {};

  const eff = row.effective_from;
  let effIso: string | null = null;
  let effKind: string | null = null;
  let effRaw: unknown = null;
  if (Object.prototype.hasOwnProperty.call(row, 'effective_from')) {
    if (eff instanceof Date) {
      effKind = 'date';
      effIso = eff.toISOString();
    } else if (typeof eff === 'string') {
      effKind = 'string';
      effRaw = JSON.stringify(eff);
    } else if (typeof eff === 'number') {
      effKind = 'number';
      effRaw = JSON.stringify(eff);
    } else if (eff === null) {
      effKind = 'null';
    }
  }

  let offerIdNum: string | null = null;
  let offerIdText: string | null = null;
  let offerIdKind: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'offer_id')) {
    if (typeof row.offer_id === 'number') {
      offerIdKind = 'number';
      offerIdNum = String(row.offer_id);
    } else if (typeof row.offer_id === 'string') {
      offerIdKind = 'string';
      offerIdText = row.offer_id;
    } else if (row.offer_id === null) {
      offerIdKind = 'null';
    }
  }

  for (const field of [
    'scope',
    'offer_source',
    'offer_ref',
    'before',
    'after',
    'actor_label',
    'actor_role',
    'fee_rate_id',
    'recorded_at',
  ]) {
    if (
      Object.prototype.hasOwnProperty.call(row, field) &&
      row[field] === null
    ) {
      nullFields.push(field);
    }
  }
  if (nullFields.length > 0) extra._pg_null_fields = nullFields;

  await pool.query(
    `INSERT INTO "${schema}".brand_terms_versions (
       id, scope, effective_from, effective_from_kind, effective_from_raw,
       before, after, actor_id, actor_id_is_null, actor_label, actor_role,
       fee_rate_id, offer_ref, offer_source, offer_id, offer_id_kind,
       offer_id_text, recorded_at, version, extra
     ) VALUES (
       $1, $2, $3::timestamptz, $4, $5::jsonb,
       $6::jsonb, $7::jsonb, $8, $9, $10::jsonb, $11::jsonb,
       $12, $13, $14, $15, $16,
       $17, $18::timestamptz, $19, $20::jsonb
     )`,
    [
      id,
      typeof row.scope === 'string' ? row.scope : null,
      effIso,
      effKind,
      effRaw,
      row.before !== undefined && row.before !== null
        ? JSON.stringify(plainRows([row.before])[0])
        : null,
      row.after !== undefined && row.after !== null
        ? JSON.stringify(plainRows([row.after])[0])
        : null,
      typeof row.actor_id === 'string' ? row.actor_id : null,
      row.actor_id === null ? true : null,
      row.actor_label !== undefined && row.actor_label !== null
        ? JSON.stringify(row.actor_label)
        : null,
      row.actor_role !== undefined && row.actor_role !== null
        ? JSON.stringify(row.actor_role)
        : null,
      row.fee_rate_id !== undefined && row.fee_rate_id !== null
        ? toHexId(row.fee_rate_id)
        : null,
      row.offer_ref !== undefined && row.offer_ref !== null
        ? toHexId(row.offer_ref)
        : null,
      typeof row.offer_source === 'string' ? row.offer_source : null,
      offerIdNum,
      offerIdKind,
      offerIdText,
      asIsoOrNull(row.recorded_at),
      typeof row.__v === 'number' ? row.__v : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}
