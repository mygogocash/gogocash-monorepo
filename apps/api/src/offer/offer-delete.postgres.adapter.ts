import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  pgDirectExecutorOf,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import { XTRA_CLICK_SOURCE } from 'src/involve/schemas/deeplink.schema';

import {
  OfferDeletePort,
  type OfferHistoryKey,
  type StoredOfferRow,
} from './offer-delete.port';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const HEX_24 = /^[0-9a-f]{24}$/i;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function asObjectIdHex(value: string): string {
  return new Types.ObjectId(value).toHexString();
}

function isDirectToken(tx: TransactionToken): boolean {
  try {
    pgDirectExecutorOf(tx);
    return true;
  } catch (error) {
    if (error instanceof DuplicateKeyError) throw error;
    if (
      error instanceof Error &&
      error.message === 'the Postgres transaction has ended'
    ) {
      throw error;
    }
    return false;
  }
}

function resolveOfferPgExecutor(
  connection: PgConnection,
  db: PgQueryExecutor,
  tx?: TransactionToken | null,
): PgQueryExecutor {
  if (!tx) return db;
  return isDirectToken(tx) ? pgDirectExecutorOf(tx) : postgresExecutorOf(tx);
}

const OFFER_FULL_COLUMNS = pgRaw(
  `id, offer_id, offer_id_kind, offer_id_raw, merchant_id, offer_name,
   description, preview_url, merchant_domains, shop_now_url,
   allows_deep_linking, is_require_approval, currency, cap_currency,
   logo, logo_asset, lookup_value, validation_terms, payment_terms,
   tracking_period_mode, tracking_mode, confirm_mode,
   tracking_days, confirm_days, flow_type, tracking_subtitle, confirm_subtitle,
   ${utcCol('datetime_updated')}, ${utcCol('datetime_created')},
   marketplace_store_offer, categories, categories_normalized,
   countries, countries_kind, countries_raw, countries_iso,
   commissions, special_commissions, tracking_link,
   provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
   provider_merchant_id, provider_merchant_id_kind, provider_merchant_id_raw,
   manual_policy_reserved_by_offer_id, commission_tracking, tracking_type,
   directory_page, logo_desktop, logo_mobile, offer_name_display,
   brand_color, banner, banner_asset, logo_circle,
   disabled, disabled_text, commission_store, fee_mode, competitor_rates,
   max_cap, banner_mobile, "type", extra_store, extra_store_sort,
   extra_point, product_type, all_product_types,
   upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
   upsize_special_commission, upsize_max_cap, partner_currency_held,
   upsize_all_product_types, upsize_product_types,
   source, source_kind, sync_mode, provider_external_id,
   partner_display_name, partner_description, partner_availability,
   ${utcCol('partner_last_synced_at')}, partner_last_sync_state,
   partner_last_sync_error, partner_hidden_reason,
   ${utcCol('partner_hidden_at')}, partner_hidden_by_type,
   partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live,
   tracking_hop_class, ${utcCol('tracking_hop_probed_at')},
   tracking_hop_status, tracking_hop_host, tracking_hop_error,
   tracking_hop_remap_previous_offer_id, tracking_hop_remap_next_offer_id,
   ${utcCol('tracking_relinked_at')}, tracking_relink_from_offer_id,
   tracking_relink_to_offer_id, tracking_liveness_applied_by_type,
   tracking_liveness_applied_by_id, tracking_liveness_applied_by_label,
   ${utcCol('tracking_liveness_applied_at')},
   tracking_liveness_unhide_override_reason, tracking_liveness_skip_auto_hide,
   cashback_allowed, consecutive_mint_failures,
   ${utcCol('mint_circuit_last_failure_at')}, ${utcCol('mint_circuit_updated_at')},
   affiliate_network_id, deeplink_store_id, status, reviewed_by,
   ${utcCol('reviewed_at')}, rejection_reason, ${utcCol('ops_alerted_at')},
   brand_id, brand_id_kind, brand_id_raw, is_global, is_platform,
   default_country, policy_category_id, custom_terms, note_to_user,
   app_deeplink, offer_display_tags, terms, extra, version,
   stored_null_keys, ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const NUMERIC_OFFER_KEYS = new Set([
  'merchant_id',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'manual_policy_reserved_by_offer_id',
  'commission_store',
  'max_cap',
  'extra_point',
  'upsize_special_commission',
  'upsize_max_cap',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
]);

const DATE_OFFER_KEYS = new Set([
  'datetime_updated',
  'datetime_created',
  'partner_last_synced_at',
  'partner_hidden_at',
  'tracking_hop_probed_at',
  'tracking_relinked_at',
  'tracking_liveness_applied_at',
  'mint_circuit_last_failure_at',
  'mint_circuit_updated_at',
  'reviewed_at',
  'ops_alerted_at',
]);

const SKIP_OFFER_COLUMNS = new Set([
  'id',
  'offer_id',
  'offer_id_kind',
  'offer_id_raw',
  'countries',
  'countries_kind',
  'countries_raw',
  'provider_offer_id',
  'provider_offer_id_kind',
  'provider_offer_id_raw',
  'provider_merchant_id',
  'provider_merchant_id_kind',
  'provider_merchant_id_raw',
  'disabled',
  'disabled_text',
  'source',
  'source_kind',
  'brand_id',
  'brand_id_kind',
  'brand_id_raw',
  'extra',
  'version',
  'stored_null_keys',
  'created_at',
  'updated_at',
]);

function decodeExtraValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(decodeExtraValue);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (
      keys.length === 1 &&
      keys[0] === '$oid' &&
      typeof record.$oid === 'string' &&
      HEX_24.test(record.$oid)
    ) {
      return new Types.ObjectId(record.$oid);
    }
    const decoded: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      decoded[k] = decodeExtraValue(v);
    }
    return decoded;
  }
  return value;
}

function mapStoredOffer(row: Record<string, unknown>): StoredOfferRow {
  const nullKeys = new Set(
    Array.isArray(row.stored_null_keys)
      ? (row.stored_null_keys as string[])
      : [],
  );
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(String(row.id)),
  };

  const put = (key: string, val: unknown) => {
    if (val !== undefined && val !== null) {
      out[key] = val;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  for (const [col, val] of Object.entries(row)) {
    if (SKIP_OFFER_COLUMNS.has(col)) continue;
    if (val === null) {
      if (nullKeys.has(col)) out[col] = null;
      continue;
    }
    if (DATE_OFFER_KEYS.has(col) && typeof val === 'string') {
      out[col] = new Date(val);
    } else if (NUMERIC_OFFER_KEYS.has(col)) {
      out[col] = Number(val);
    } else {
      out[col] = val;
    }
  }

  if (row.offer_id_kind === 'raw') {
    put('offer_id', row.offer_id_raw);
  } else if (row.offer_id !== null) {
    put(
      'offer_id',
      row.offer_id_kind === 'string'
        ? String(row.offer_id)
        : Number(row.offer_id),
    );
  } else {
    put('offer_id', null);
  }

  if (row.countries_raw !== null) {
    put('countries', row.countries_raw);
  } else {
    put('countries', row.countries);
  }

  if (row.provider_offer_id_kind === 'raw') {
    put('provider_offer_id', row.provider_offer_id_raw);
  } else if (row.provider_offer_id !== null) {
    put(
      'provider_offer_id',
      row.provider_offer_id_kind === 'string'
        ? String(row.provider_offer_id)
        : Number(row.provider_offer_id),
    );
  } else {
    put('provider_offer_id', null);
  }

  if (row.provider_merchant_id_kind === 'raw') {
    put('provider_merchant_id', row.provider_merchant_id_raw);
  } else if (row.provider_merchant_id !== null) {
    put(
      'provider_merchant_id',
      row.provider_merchant_id_kind === 'string'
        ? String(row.provider_merchant_id)
        : Number(row.provider_merchant_id),
    );
  } else {
    put('provider_merchant_id', null);
  }

  if (row.disabled_text !== null) {
    put('disabled', row.disabled_text);
  } else {
    put('disabled', row.disabled);
  }

  put('source', row.source);

  if (row.brand_id_kind === 'raw') {
    put('brand_id', row.brand_id_raw);
  } else if (typeof row.brand_id === 'string') {
    out.brand_id = new Types.ObjectId(row.brand_id);
  } else if (nullKeys.has('brand_id')) {
    out.brand_id = null;
  }

  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = decodeExtraValue(v);
    }
  }

  if (typeof row.created_at === 'string') {
    out.createdAt = new Date(row.created_at);
  } else if (nullKeys.has('createdAt')) {
    out.createdAt = null;
  }

  if (typeof row.updated_at === 'string') {
    out.updatedAt = new Date(row.updated_at);
  } else if (nullKeys.has('updatedAt')) {
    out.updatedAt = null;
  }

  if (row.version !== null) {
    out.__v = row.version;
  }

  return out;
}

function normalizedSource(programme: OfferHistoryKey): string {
  return typeof programme.source === 'string' && programme.source
    ? programme.source
    : 'involve';
}

function finiteProgrammeOfferId(programme: OfferHistoryKey): number | null {
  const offerId = programme.offer_id;
  if (typeof offerId !== 'number' || !Number.isFinite(offerId)) {
    return null;
  }
  return offerId;
}

/**
 * Direct-`pg` PostgreSQL adapter for `OfferDeletePort`
 * (`0033`+`0055` `offers`, `0050`+`0055` `favorite_offers`, `0043` `top_brand_configs`,
 * `0050`+`0055` `search_boost_rules`, `0006`+`0055` `conversions`,
 * `0022`+`0056` `tracking_taps`, `0027` `deeplinks`, `0031` `mission_orders`).
 */
export class PostgresOfferDeleteAdapter extends OfferDeletePort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;
  private readonly favoritesTable: PgRawSql;
  private readonly topBrandsTable: PgRawSql;
  private readonly searchBoostsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly trackingTapsTable: PgRawSql;
  private readonly deeplinksTable: PgRawSql;
  private readonly missionOrdersTable: PgRawSql;

  constructor(
    private readonly connection: PgConnection,
    schema?: string,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.favoritesTable = pgTable('favorite_offers', schema);
    this.topBrandsTable = pgTable('top_brand_configs', schema);
    this.searchBoostsTable = pgTable('search_boost_rules', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.trackingTapsTable = pgTable('tracking_taps', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.missionOrdersTable = pgTable('mission_orders', schema);
  }

  async findOffer(
    offerId: string,
    tx?: TransactionToken,
  ): Promise<StoredOfferRow | null> {
    const hex = asObjectIdHex(offerId);
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);
    const row = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${OFFER_FULL_COLUMNS}
      FROM ${this.offersTable}
      WHERE id = ${hex}
    `);
    return row ? mapStoredOffer(row) : null;
  }

  async findOfferOnPrimary(offerId: string): Promise<StoredOfferRow | null> {
    const hex = asObjectIdHex(offerId);
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${OFFER_FULL_COLUMNS}
      FROM ${this.offersTable}
      WHERE id = ${hex}
    `);
    return row ? mapStoredOffer(row) : null;
  }

  async offerIsStored(offerId: string): Promise<boolean> {
    const hex = asObjectIdHex(offerId);
    const rows = await this.db.query<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.offersTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async deleteOfferUnlessProviderBound(offerId: string): Promise<boolean> {
    return this.deleteUnlessBound(offerId, this.db);
  }

  async deleteOfferUnlessProviderBoundInRun(
    offerId: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);
    return this.deleteUnlessBound(offerId, exec);
  }

  private async deleteUnlessBound(
    offerId: string,
    exec: PgQueryExecutor,
  ): Promise<boolean> {
    const hex = asObjectIdHex(offerId);
    const deleted = await exec.execute(pgSql`
      DELETE FROM ${this.offersTable}
      WHERE id = ${hex}
        AND (
          source = 'manual'
          AND COALESCE(source_kind, 'string') = 'string'
          AND provider_offer_id IS NOT NULL
          AND provider_offer_id_raw IS NULL
          AND COALESCE(provider_offer_id_kind, 'number') = 'number'
          AND provider_merchant_id IS NOT NULL
          AND provider_merchant_id_raw IS NULL
          AND COALESCE(provider_merchant_id_kind, 'number') = 'number'
        ) IS NOT TRUE
    `);
    return deleted === 1;
  }

  async deleteFavorites(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    const hex = asObjectIdHex(offerId);
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);
    await exec.execute(pgSql`
      DELETE FROM ${this.favoritesTable}
      WHERE offer_id = ${hex}
        AND COALESCE(offer_id_kind, 'objectid') = 'objectid'
        AND COALESCE(offer_id_present, true) IS TRUE
    `);
  }

  async removeFromTopBrands(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);
    await exec.execute(pgSql`
      WITH target AS (
        SELECT ctid
        FROM ${this.topBrandsTable}
        ORDER BY seq ASC
        LIMIT 1
      )
      UPDATE ${this.topBrandsTable}
      SET brands = CASE
            WHEN brands IS NULL THEN NULL
            ELSE COALESCE(
              (
                SELECT jsonb_agg(elem ORDER BY ord)
                FROM jsonb_array_elements(brands) WITH ORDINALITY AS arr(elem, ord)
                WHERE NOT (
                  jsonb_typeof(elem -> 'offerId') = 'string'
                  AND elem ->> 'offerId' = ${offerId}
                )
              ),
              '[]'::jsonb
            )
          END,
          brands_desktop = CASE
            WHEN brands_desktop IS NULL THEN NULL
            ELSE COALESCE(
              (
                SELECT jsonb_agg(elem ORDER BY ord)
                FROM jsonb_array_elements(brands_desktop) WITH ORDINALITY AS arr(elem, ord)
                WHERE NOT (
                  jsonb_typeof(elem -> 'offerId') = 'string'
                  AND elem ->> 'offerId' = ${offerId}
                )
              ),
              '[]'::jsonb
            )
          END,
          brands_mobile = CASE
            WHEN brands_mobile IS NULL THEN NULL
            ELSE COALESCE(
              (
                SELECT jsonb_agg(elem ORDER BY ord)
                FROM jsonb_array_elements(brands_mobile) WITH ORDINALITY AS arr(elem, ord)
                WHERE NOT (
                  jsonb_typeof(elem -> 'offerId') = 'string'
                  AND elem ->> 'offerId' = ${offerId}
                )
              ),
              '[]'::jsonb
            )
          END
      WHERE ctid IN (SELECT ctid FROM target)
    `);
  }

  async deleteSearchBoosts(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);
    await exec.execute(pgSql`
      DELETE FROM ${this.searchBoostsTable}
      WHERE offer_id = ${offerId}
        AND COALESCE(extra ->> 'offer_id_kind', 'string') = 'string'
    `);
  }

  async hasOrders(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    asObjectIdHex(offerId);
    const numId = finiteProgrammeOfferId(programme);
    if (numId === null || !Number.isSafeInteger(numId)) return false;

    const source = normalizedSource(programme);
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);

    if (source === 'manual') {
      const rows = await exec.query<{ present: number }>(pgSql`
        SELECT 1 AS present
        FROM ${this.conversionsTable}
        WHERE catalog_offer_source = 'manual'
          AND catalog_offer_id = ${numId}
          AND (extra IS NULL OR NOT (extra ? 'catalog_offer_id'))
        LIMIT 1
      `);
      return rows.length > 0;
    }

    const whereSource =
      source === 'involve'
        ? pgSql`(source IS NULL OR source = 'involve')`
        : pgSql`source = ${source}`;

    const rows = await exec.query<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.conversionsTable}
      WHERE offer_id_raw IS NULL
        AND NOT ('offer_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
        AND offer_id = ${numId}
        AND ${whereSource}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async hasTrackingTaps(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    asObjectIdHex(offerId);
    const numId = finiteProgrammeOfferId(programme);
    if (numId === null) return false;

    const source = normalizedSource(programme);
    const partner = source === 'manual' ? 'manual' : source;
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);

    const rows = await exec.query<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.trackingTapsTable}
      WHERE offer_id = ${numId}
        AND partner = ${partner}
        AND (extra IS NULL OR NOT (extra ? 'offer_id'))
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async hasSavedLinks(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    asObjectIdHex(offerId);
    const numId = finiteProgrammeOfferId(programme);
    if (numId === null || !Number.isSafeInteger(numId)) return false;

    const source = normalizedSource(programme);
    if (source === 'manual') return false;

    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);
    const whereSource =
      source === 'involve'
        ? pgSql`(source IS NULL OR source IN ('involve', ${XTRA_CLICK_SOURCE}))`
        : pgSql`source = ${source}`;

    const rows = await exec.query<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.deeplinksTable}
      WHERE offer_id = ${numId}
        AND COALESCE(offer_id_kind, 'number') = 'number'
        AND ${whereSource}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async hasClaims(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const hex = asObjectIdHex(offerId);
    const exec = resolveOfferPgExecutor(this.connection, this.db, tx);
    const rows = await exec.query<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.missionOrdersTable}
      WHERE offer_id = ${hex}
        AND offer_id_kind = 'objectid'
      LIMIT 1
    `);
    return rows.length > 0;
  }
}
