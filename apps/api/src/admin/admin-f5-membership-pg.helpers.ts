import { Types } from 'mongoose';
import type { Pool } from 'pg';

type Row = Record<string, unknown>;

const TIER_KNOWN_KEYS = new Set([
  '_id',
  'name',
  'price',
  'currency',
  'benefits',
  'cashback_bonus_percent',
  'is_active',
  'sort_order',
  'assignment_fence',
  'createdAt',
  'updatedAt',
  '__v',
]);

const MEMBERSHIP_KNOWN_KEYS = new Set([
  '_id',
  'user_id',
  'tier_id',
  'tier_assignment_started_at',
  'status',
  'start_date',
  'end_date',
  'cancelled_at',
  'cancellation_reason',
  'source',
  'provider_app_user_id',
  'provider_entitlement_id',
  'provider_product_id',
  'provider_store',
  'provider_management_url',
  'provider_environment',
  'provider_status',
  'will_renew',
  'original_purchase_at',
  'last_verified_at',
  'provider_observed_at',
  'benefits_terminated_at',
  'provider_entitlement_periods',
  'provider_snapshot_sha256',
  'createdAt',
  'updatedAt',
  '__v',
]);

const STORED_NULL_ALLOWED = new Set([
  'end_date',
  'original_purchase_at',
  'provider_store',
  'will_renew',
]);

function hexOf(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

export async function seedPgMembershipWorld(
  pool: Pool,
  schema: string,
  world: {
    users: Row[];
    tiers: Row[];
    memberships: Row[];
    ledger: Row[];
  },
): Promise<void> {
  await pool.query(
    `TRUNCATE "${schema}".users, "${schema}".membership_tiers, "${schema}".memberships, "${schema}".gogopass_billing_events, "${schema}".admin_activity_events CASCADE`,
  );

  for (const row of world.users) {
    const id = hexOf(row._id);
    await pool.query(
      `INSERT INTO "${schema}".users (id, id_firebase, email, username, market, credit_score, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz)`,
      [
        id,
        typeof row.id_firebase === 'string'
          ? row.id_firebase
          : `synthetic-firebase-${id}`,
        row.email ?? null,
        row.username ?? null,
        'market' in row ? (row.market ?? null) : null,
        row.credit_score ?? null,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }

  for (const row of world.tiers) {
    const extra: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (!TIER_KNOWN_KEYS.has(k) && v !== undefined) {
        extra[k] = v;
      }
    }
    await pool.query(
      `INSERT INTO "${schema}".membership_tiers (
         id, name, price, currency, benefits,
         cashback_bonus_percent, is_active, sort_order, assignment_fence,
         extra, created_at, updated_at
       ) VALUES ($1, $2, $3::numeric, $4, $5::text[], $6::numeric, $7, $8, $9, $10::jsonb, $11::timestamptz, $12::timestamptz)`,
      [
        hexOf(row._id),
        row.name ?? null,
        row.price !== undefined && row.price !== null
          ? String(row.price)
          : null,
        row.currency ?? null,
        Array.isArray(row.benefits) ? row.benefits.map(String) : null,
        row.cashback_bonus_percent !== undefined &&
        row.cashback_bonus_percent !== null
          ? String(row.cashback_bonus_percent)
          : null,
        row.is_active ?? null,
        row.sort_order ?? null,
        row.assignment_fence ?? null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }

  for (const row of world.memberships) {
    const nullKeys: string[] = [];
    for (const key of STORED_NULL_ALLOWED) {
      if (key in row && row[key] === null) {
        nullKeys.push(key);
      }
    }
    const extra: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (!MEMBERSHIP_KNOWN_KEYS.has(k) && v !== undefined) {
        extra[k] = v;
      }
    }
    await pool.query(
      `INSERT INTO "${schema}".memberships (
         id, user_id, tier_id, tier_assignment_started_at, status,
         start_date, end_date, cancelled_at, cancellation_reason, source,
         provider_app_user_id, provider_entitlement_id, provider_product_id,
         provider_store, provider_management_url, provider_environment,
         provider_status, will_renew, original_purchase_at,
         last_verified_at, provider_observed_at, benefits_terminated_at,
         provider_entitlement_periods, provider_snapshot_sha256,
         stored_null_keys, extra, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4::timestamptz, $5,
         $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10,
         $11, $12, $13,
         $14, $15, $16,
         $17, $18, $19::timestamptz,
         $20::timestamptz, $21::timestamptz, $22::timestamptz,
         $23::jsonb, $24,
         $25::text[], $26::jsonb, $27::timestamptz, $28::timestamptz
       )`,
      [
        hexOf(row._id),
        row.user_id !== undefined && row.user_id !== null
          ? hexOf(row.user_id)
          : null,
        row.tier_id !== undefined && row.tier_id !== null
          ? hexOf(row.tier_id)
          : null,
        isoOrNull(row.tier_assignment_started_at),
        row.status ?? null,
        isoOrNull(row.start_date),
        isoOrNull(row.end_date),
        isoOrNull(row.cancelled_at),
        row.cancellation_reason ?? null,
        row.source ?? null,
        row.provider_app_user_id ?? null,
        row.provider_entitlement_id ?? null,
        row.provider_product_id ?? null,
        row.provider_store ?? null,
        row.provider_management_url ?? null,
        row.provider_environment ?? null,
        row.provider_status ?? null,
        row.will_renew ?? null,
        isoOrNull(row.original_purchase_at),
        isoOrNull(row.last_verified_at),
        isoOrNull(row.provider_observed_at),
        isoOrNull(row.benefits_terminated_at),
        row.provider_entitlement_periods !== undefined
          ? JSON.stringify(row.provider_entitlement_periods)
          : null,
        row.provider_snapshot_sha256 ?? null,
        nullKeys.length > 0 ? nullKeys : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }

  for (const row of world.ledger) {
    await pool.query(
      `INSERT INTO "${schema}".gogopass_billing_events (
         id, provider, verification, event_id, provider_event_type,
         event_type, store, store_transaction_id, original_transaction_id,
         product_id, new_product_id, period_type, environment,
         price_minor, currency, reason, is_family_share,
         purchased_at, expires_at, observed_at, received_at,
         app_user_id, user_id, created_at, version
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9,
         $10, $11, $12, $13,
         $14::numeric, $15, $16, $17,
         $18::timestamptz, $19::timestamptz, $20::timestamptz, $21::timestamptz,
         $22, $23, $24::timestamptz, $25
       )`,
      [
        hexOf(row._id),
        row.provider ?? null,
        row.verification ?? null,
        row.event_id,
        row.provider_event_type ?? null,
        row.event_type ?? null,
        row.store ?? null,
        row.store_transaction_id ?? null,
        row.original_transaction_id ?? null,
        row.product_id ?? null,
        row.new_product_id ?? null,
        row.period_type ?? null,
        row.environment ?? null,
        row.price_minor !== undefined && row.price_minor !== null
          ? String(row.price_minor)
          : null,
        row.currency ?? null,
        row.reason ?? null,
        row.is_family_share ?? null,
        isoOrNull(row.purchased_at),
        isoOrNull(row.expires_at),
        isoOrNull(row.observed_at),
        isoOrNull(row.received_at),
        row.app_user_id ?? null,
        row.user_id !== undefined && row.user_id !== null
          ? hexOf(row.user_id)
          : null,
        isoOrNull(row.createdAt),
        typeof row.__v === 'number' ? row.__v : null,
      ],
    );
  }
}
