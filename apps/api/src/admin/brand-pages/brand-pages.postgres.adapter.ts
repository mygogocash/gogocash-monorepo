import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  fromUtcIso,
  requireObjectIdHex,
  resolvePgExecutor,
  toIsoParam,
  utcCol,
} from 'src/admin/admin-b2-pg.helpers';
import { MULTI_LINK_PARTNER_SOURCES } from 'src/affiliate/multi-link-brands';
import {
  pgJoin,
  pgSql,
  pgTable,
  wrapPgPool,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from './brand-page.util';
import {
  type BrandInfoPatch,
  type BrandPageRow,
  BrandPagesPort,
  type MainLinkEntry,
  type MainLinksChange,
  type ProgramInUseSnapshot,
  type ProgramOrderEntry,
  type SystemPick,
  type SystemPickGuard,
  type TakeoverBrandRow,
} from './brand-pages.port';
import { LINK_HEALTH_FIELDS } from './link-suggestion.util';

export interface PostgresBrandPagesOptions {
  readonly schema?: string;
}

const LIST_FIELD_SET = new Set(BRAND_PAGE_OFFER_FIELDS.split(' '));
const HEALTH_FIELD_SET = new Set([
  ...LIST_FIELD_SET,
  ...LINK_HEALTH_FIELDS.split(' '),
]);
const TAKEOVER_FIELD_SET = new Set([
  ...LIST_FIELD_SET,
  'partner_hidden_reason',
]);
const AUTO_PICK_FIELD_SET = new Set([
  '_id',
  'brand_id',
  'source',
  'offer_name',
  'offer_name_display',
  'countries',
  'countries_iso',
  'is_global',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
]);
const BRAND_FIELD_SET = new Set(BRAND_PAGE_BRAND_FIELDS.split(' '));
const DECIMAL_OFFER_KEYS = new Set([
  'commission_store',
  'max_cap',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'upsize_special_commission',
  'upsize_max_cap',
]);
const DATE_OFFER_KEYS = new Set([
  'partner_hidden_at',
  'mint_circuit_last_failure_at',
  'partner_last_synced_at',
  'createdAt',
  'updatedAt',
]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const ISO_OFFSET_DATE_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function absentKeysOf(extra: unknown): Set<string> {
  if (!extra || typeof extra !== 'object') return new Set();
  const raw = (extra as Record<string, unknown>).__absent_keys;
  return new Set(
    Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === 'string')
      : [],
  );
}

function hydrateEntryDates(entry: unknown): unknown {
  if (entry === null || entry === undefined) return entry;
  if (typeof entry === 'string' && ISO_DATE_RE.test(entry)) {
    return new Date(entry);
  }
  if (Array.isArray(entry)) return entry.map(hydrateEntryDates);
  if (typeof entry !== 'object') return entry;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry as Record<string, unknown>)) {
    out[k] = hydrateEntryDates(v);
  }
  return out;
}

function applyEntryKeyOrder(entry: unknown, keyOrder: unknown): unknown {
  if (
    entry === null ||
    typeof entry !== 'object' ||
    Array.isArray(entry) ||
    !Array.isArray(keyOrder)
  ) {
    return entry;
  }
  const src = entry as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const key of keyOrder) {
    if (
      typeof key === 'string' &&
      Object.prototype.hasOwnProperty.call(src, key)
    ) {
      ordered[key] = src[key];
    }
  }
  for (const [key, val] of Object.entries(src)) {
    if (!Object.prototype.hasOwnProperty.call(ordered, key)) {
      ordered[key] = val;
    }
  }
  return ordered;
}

function keyOrderListOf(entries: readonly unknown[]): Array<string[] | null> {
  return entries.map((entry) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.keys(entry as Record<string, unknown>)
      : null,
  );
}

function withEntryKeyOrderSql(
  extraField: '__main_links_key_order' | '__program_orders_key_order',
  orderList: Array<string[] | null>,
  absentKeysToRemove: readonly string[],
) {
  return pgSql`
    jsonb_set(
      COALESCE(${stripAbsentKeysSql(absentKeysToRemove)}, '{}'::jsonb),
      ${`{${extraField}}`}::text[],
      ${JSON.stringify(orderList)}::jsonb,
      true
    )
  `;
}

function stripAbsentKeysSql(keys: readonly string[]) {
  return pgSql`
    CASE
      WHEN extra IS NOT NULL AND extra ? '__absent_keys' THEN
        jsonb_set(
          extra,
          '{__absent_keys}',
          COALESCE(
            (SELECT jsonb_agg(v) FROM jsonb_array_elements_text(extra->'__absent_keys') v WHERE NOT (v = ANY(${keys}::text[]))),
            '[]'::jsonb
          )
        )
      ELSE extra
    END
  `;
}

function serializeEntryForJsonb(entry: unknown): unknown {
  if (entry === null || entry === undefined) return entry;
  if (entry instanceof Date) return entry.toISOString();
  if (Array.isArray(entry)) return entry.map(serializeEntryForJsonb);
  if (typeof entry === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = serializeEntryForJsonb(v);
    }
    return out;
  }
  return entry;
}

function serializeMainLinkForJsonb(
  entry: MainLinkEntry,
): Record<string, unknown> {
  return serializeEntryForJsonb({
    ...entry,
    offer_id: requireObjectIdHex(entry.offer_id, 'offer_id'),
  }) as Record<string, unknown>;
}

function hydrateMainLinkRow(entry: unknown): unknown {
  const hydrated = hydrateEntryDates(entry);
  if (
    hydrated !== null &&
    typeof hydrated === 'object' &&
    !Array.isArray(hydrated)
  ) {
    const obj = hydrated as Record<string, unknown>;
    const normalizeOfferId =
      typeof obj.offer_id === 'string' &&
      /^[0-9a-fA-F]{24}$/.test(obj.offer_id) &&
      obj.offer_id !== obj.offer_id.toLowerCase();
    const normalizeSetAt =
      typeof obj.set_at === 'string' &&
      ISO_OFFSET_DATE_RE.test(obj.set_at) &&
      Number.isFinite(Date.parse(obj.set_at));
    if (normalizeOfferId || normalizeSetAt) {
      return {
        ...obj,
        ...(normalizeOfferId
          ? { offer_id: (obj.offer_id as string).toLowerCase() }
          : {}),
        ...(normalizeSetAt ? { set_at: new Date(obj.set_at as string) } : {}),
      };
    }
  }
  return hydrated;
}

function assignField(
  out: Record<string, unknown>,
  key: string,
  val: unknown,
  nullKeys: Set<string>,
  absentKeys: Set<string>,
  allowedFields: Set<string> | null,
): void {
  if (allowedFields && !allowedFields.has(key)) return;
  if (absentKeys.has(key)) return;
  if (val === null || val === undefined) {
    if (nullKeys.has(key)) out[key] = null;
    return;
  }
  out[key] = val;
}

function mapOfferRow(
  raw: Record<string, unknown>,
  allowedFields: Set<string>,
): BrandPageRow {
  const nullKeys = new Set(
    Array.isArray(raw.stored_null_keys)
      ? (raw.stored_null_keys as unknown[]).filter(
          (v): v is string => typeof v === 'string',
        )
      : [],
  );
  if (raw.source_kind === 'null') nullKeys.add('source');
  if (raw.max_cap_kind === 'null') nullKeys.add('max_cap');
  if (raw.upsize_max_cap_is_null || raw.upsize_max_cap_kind === 'null') {
    nullKeys.add('upsize_max_cap');
  }
  if (raw.upsize_special_commission_kind === 'null') {
    nullKeys.add('upsize_special_commission');
  }
  const extra = (raw.extra as Record<string, unknown> | null) ?? null;
  const absentKeys = absentKeysOf(extra);
  const out: Record<string, unknown> = { _id: String(raw.id).toLowerCase() };

  const colMap: Array<[string, unknown]> = [
    [
      'brand_id',
      raw.brand_id_kind === 'raw' && raw.brand_id_raw !== undefined
        ? raw.brand_id_raw
        : raw.brand_id_kind === 'string'
          ? raw.brand_id_raw
          : raw.brand_id === null
            ? null
            : String(raw.brand_id).toLowerCase(),
    ],
    ['offer_name', raw.offer_name],
    ['offer_name_display', raw.offer_name_display],
    ['source', raw.source_kind === 'null' ? null : raw.source],
    [
      'disabled',
      raw.disabled_text !== null && raw.disabled_text !== undefined
        ? raw.disabled_text
        : raw.disabled,
    ],
    ['status', raw.status],
    ['partner_availability', raw.partner_availability],
    ['cashback_allowed', raw.cashback_allowed],
    ['commission_store', raw.commission_store],
    [
      'max_cap',
      raw.max_cap_kind === 'raw' && raw.max_cap_raw !== undefined
        ? raw.max_cap_raw
        : raw.max_cap_kind === 'null'
          ? null
          : raw.max_cap,
    ],
    ['currency', raw.currency],
    ['cap_currency', raw.cap_currency],
    ['partner_hidden_at', raw.partner_hidden_at],
    ['partner_hidden_reason', raw.partner_hidden_reason],
    ['consecutive_mint_failures', raw.consecutive_mint_failures],
    ['mint_circuit_last_failure_at', raw.mint_circuit_last_failure_at],
    ['partner_last_synced_at', raw.partner_last_synced_at],
    ['partner_last_sync_state', raw.partner_last_sync_state],
    ['partner_last_sync_error', raw.partner_last_sync_error],
    ['product_type', raw.product_type],
    ['createdAt', raw.created_at],
    [
      'countries',
      raw.countries_kind === 'other' || raw.countries_kind === 'array'
        ? raw.countries_raw
        : raw.countries,
    ],
    ['countries_iso', raw.countries_iso],
    ['validation_terms', raw.validation_terms],
    ['payment_terms', raw.payment_terms],
    ['tracking_days', raw.tracking_days],
    ['confirm_days', raw.confirm_days],
    ['tracking_mode', raw.tracking_mode],
    ['confirm_mode', raw.confirm_mode],
    ['tracking_period_mode', raw.tracking_period_mode],
    ['flow_type', raw.flow_type],
    ['is_global', raw.is_global],
    ['categories', raw.categories],
    ['offer_display_tags', raw.offer_display_tags],
    ['extra_store', raw.extra_store],
    ['is_platform', raw.is_platform],
    ['upsize_start_date', raw.upsize_start_date],
    ['upsize_end_date', raw.upsize_end_date],
    ['upsize_start_time', raw.upsize_start_time],
    ['upsize_end_time', raw.upsize_end_time],
    [
      'upsize_special_commission',
      raw.upsize_special_commission_kind === 'raw' &&
      raw.upsize_special_commission_raw !== undefined
        ? raw.upsize_special_commission_raw
        : raw.upsize_special_commission_kind === 'null'
          ? null
          : raw.upsize_special_commission,
    ],
    [
      'upsize_max_cap',
      raw.upsize_max_cap_is_null || raw.upsize_max_cap_kind === 'null'
        ? null
        : raw.upsize_max_cap_kind === 'raw' &&
            raw.upsize_max_cap_raw !== undefined
          ? raw.upsize_max_cap_raw
          : raw.upsize_max_cap,
    ],
    ['upsize_all_product_types', raw.upsize_all_product_types],
    ['upsize_product_types', raw.upsize_product_types],
    ['logo', raw.logo],
    ['logo_desktop', raw.logo_desktop],
    ['logo_mobile', raw.logo_mobile],
    ['logo_circle', raw.logo_circle],
    ['banner', raw.banner],
    ['banner_mobile', raw.banner_mobile],
  ];

  const rawDecimalKeys = new Set<string>();
  if (raw.max_cap_kind === 'raw') rawDecimalKeys.add('max_cap');
  if (raw.upsize_max_cap_kind === 'raw') rawDecimalKeys.add('upsize_max_cap');
  if (raw.upsize_special_commission_kind === 'raw') {
    rawDecimalKeys.add('upsize_special_commission');
  }

  for (const [key, rawVal] of colMap) {
    if (!allowedFields.has(key)) continue;
    let val = rawVal;
    if (val !== null && val !== undefined) {
      if (DECIMAL_OFFER_KEYS.has(key) && !rawDecimalKeys.has(key)) {
        val = Number(val);
      } else if (DATE_OFFER_KEYS.has(key)) {
        val = fromUtcIso(val);
      }
    }
    assignField(out, key, val, nullKeys, absentKeys, allowedFields);
  }
  if (extra) {
    for (const [key, val] of Object.entries(extra)) {
      if (key === '__absent_keys' || key === '__null_keys') continue;
      if (!allowedFields.has(key) || key in out) continue;
      out[key] = hydrateEntryDates(val);
    }
  }
  return out as BrandPageRow;
}

function mapBrandRow(raw: Record<string, unknown>): BrandPageRow {
  const nullKeys = new Set(
    Array.isArray(raw.stored_null_keys)
      ? (raw.stored_null_keys as unknown[]).filter(
          (v): v is string => typeof v === 'string',
        )
      : [],
  );
  const extra = (raw.extra as Record<string, unknown> | null) ?? null;
  const absentKeys = absentKeysOf(extra);
  const out: Record<string, unknown> = { _id: String(raw.id).toLowerCase() };

  const colMap: Array<[string, unknown]> = [
    ['brand_name', raw.brand_name],
    ['brand_slug', raw.brand_slug],
    ['former_slugs', raw.former_slugs],
    ['is_global', raw.is_global],
    ['default_country', raw.default_country],
    [
      'logo',
      raw.logo_raw !== null && raw.logo_raw !== undefined
        ? raw.logo_raw
        : raw.logo,
    ],
    ['logo_circle', raw.logo_circle],
    ['banner', raw.banner],
    [
      'logo_asset',
      raw.logo_asset_raw !== null && raw.logo_asset_raw !== undefined
        ? raw.logo_asset_raw
        : raw.logo_asset,
    ],
    [
      'logo_circle_asset',
      raw.logo_circle_asset_raw !== null &&
      raw.logo_circle_asset_raw !== undefined
        ? raw.logo_circle_asset_raw
        : raw.logo_circle_asset,
    ],
    [
      'banner_asset',
      raw.banner_asset_raw !== null && raw.banner_asset_raw !== undefined
        ? raw.banner_asset_raw
        : raw.banner_asset,
    ],
    [
      'main_links',
      Array.isArray(raw.main_links)
        ? raw.main_links.map((entry, idx) =>
            applyEntryKeyOrder(
              hydrateMainLinkRow(entry),
              Array.isArray(extra?.__main_links_key_order)
                ? extra.__main_links_key_order[idx]
                : undefined,
            ),
          )
        : raw.main_links,
    ],
    [
      'program_orders',
      Array.isArray(raw.program_orders)
        ? raw.program_orders.map((entry, idx) =>
            applyEntryKeyOrder(
              hydrateEntryDates(entry),
              Array.isArray(extra?.__program_orders_key_order)
                ? extra.__program_orders_key_order[idx]
                : undefined,
            ),
          )
        : raw.program_orders,
    ],
  ];

  for (const [key, val] of colMap) {
    assignField(out, key, val, nullKeys, absentKeys, BRAND_FIELD_SET);
  }
  return out as BrandPageRow;
}

function mapCouponRow(raw: Record<string, unknown>): Record<string, unknown> {
  const extra = (raw.extra as Record<string, unknown> | null) ?? null;
  const absentKeys = absentKeysOf(extra);
  const rawNullKeys = extra?.__null_keys;
  const nullKeys = new Set(
    Array.isArray(rawNullKeys)
      ? rawNullKeys.filter((v): v is string => typeof v === 'string')
      : [],
  );
  const out: Record<string, unknown> = { _id: String(raw.id).toLowerCase() };

  const fields: Array<[string, unknown]> = [
    [
      'offer_id',
      raw.offer_id_kind === 'string'
        ? raw.offer_id_raw
        : raw.offer_id === null
          ? null
          : String(raw.offer_id).toLowerCase(),
    ],
    ['name', raw.name],
    ['description', raw.description],
    ['code', raw.code],
    ['code_enabled', raw.code_enabled],
    ['start_date', raw.start_date],
    ['end_date', raw.end_date],
    ['start_time', raw.start_time],
    ['end_time', raw.end_time],
    ['eligibility', raw.eligibility],
    ['min_spend', raw.min_spend],
    ['min_spend_currency', raw.min_spend_currency],
    ['max_cap', raw.max_cap === null ? null : Number(raw.max_cap)],
    ['max_cap_enabled', raw.max_cap_enabled],
    ['max_cap_currency', raw.max_cap_currency],
    ['discount', raw.discount === null ? null : Number(raw.discount)],
    ['discount_type', raw.discount_type],
    ['discount_currency', raw.discount_currency],
    ['quantity', raw.quantity === null ? null : Number(raw.quantity)],
    ['unlimited_amount_enabled', raw.unlimited_amount_enabled],
    ['one_time_use_enabled', raw.one_time_use_enabled],
    [
      'usage_per_user',
      raw.usage_per_user === null ? null : Number(raw.usage_per_user),
    ],
    [
      'quantity_used',
      raw.quantity_used === null ? null : Number(raw.quantity_used),
    ],
    ['disabled', raw.disabled],
    ['archived_by_admin_id', raw.archived_by_admin_id],
    ['archived_by_admin_email', raw.archived_by_admin_email],
    ['link', raw.link],
    ['terms_and_conditions', raw.terms_and_conditions],
    ['createdAt', fromUtcIso(raw.created_at)],
    ['updatedAt', fromUtcIso(raw.updated_at)],
    ['__v', raw.version],
  ];
  if (raw.archived_at_present) {
    fields.push(['archived_at', fromUtcIso(raw.archived_at) ?? null]);
  }
  for (const [key, val] of fields) {
    assignField(out, key, val, nullKeys, absentKeys, null);
  }
  if (extra) {
    for (const [key, val] of Object.entries(extra)) {
      if (key === '__absent_keys' || key === '__null_keys') continue;
      if (!(key in out)) out[key] = hydrateEntryDates(val);
    }
  }
  return out;
}

function mapFeeRateRow(raw: Record<string, unknown>): Record<string, unknown> {
  const extra = (raw.extra as Record<string, unknown> | null) ?? null;
  const out: Record<string, unknown> = { _id: String(raw.id).toLowerCase() };
  if (raw.system_stored) {
    out.system =
      raw.system_kind === 'null'
        ? null
        : raw.system_kind === 'text'
          ? raw.system_raw
          : Number(raw.system);
  }
  if (raw.store !== null && raw.store !== undefined) {
    out.store = Number(raw.store);
  }
  const createdAt = fromUtcIso(raw.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(raw.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  if (extra) {
    for (const [key, val] of Object.entries(extra)) {
      if (key === '__absent_keys' || key === '__null_keys') continue;
      if (!(key in out)) out[key] = hydrateEntryDates(val);
    }
  }
  return out;
}

function entryDateMs(raw: unknown): number | null {
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === 'string' && ISO_OFFSET_DATE_RE.test(raw)) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function sameEntryDate(raw: unknown, expected: Date | string): boolean {
  const a = entryDateMs(raw);
  const b = entryDateMs(expected);
  return a !== null && b !== null && a === b;
}

function sameStoredMainLink(raw: unknown, expected: MainLinkEntry): boolean {
  if (raw === null || typeof raw !== 'object') return false;
  const e = raw as Record<string, unknown>;
  if (e.country !== expected.country) return false;
  if (
    typeof e.offer_id !== 'string' ||
    e.offer_id.toLowerCase() !== expected.offer_id.toLowerCase()
  ) {
    return false;
  }
  const setByOk =
    expected.set_by === undefined || expected.set_by === null
      ? e.set_by === undefined || e.set_by === null
      : e.set_by === expected.set_by;
  if (!setByOk) return false;
  return expected.set_at === undefined || expected.set_at === null
    ? e.set_at === undefined || e.set_at === null
    : sameEntryDate(e.set_at, expected.set_at);
}

function offerColsSql() {
  return pgSql`
    id, brand_id, brand_id_kind, brand_id_raw,
    offer_name, offer_name_display, source, source_kind,
    disabled, disabled_text, status, partner_availability, cashback_allowed,
    commission_store::text AS commission_store,
    max_cap::text AS max_cap, max_cap_kind, max_cap_raw,
    currency, cap_currency,
    ${utcCol('partner_hidden_at')}, partner_hidden_reason,
    consecutive_mint_failures,
    ${utcCol('mint_circuit_last_failure_at')},
    ${utcCol('partner_last_synced_at')},
    partner_last_sync_state, partner_last_sync_error, product_type,
    ${utcCol('created_at')}, countries, countries_kind, countries_raw,
    countries_iso, validation_terms::text AS validation_terms,
    payment_terms::text AS payment_terms,
    tracking_days::text AS tracking_days,
    confirm_days::text AS confirm_days,
    tracking_mode, confirm_mode, tracking_period_mode, flow_type,
    is_global, categories, offer_display_tags, extra_store, is_platform,
    upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
    upsize_special_commission::text AS upsize_special_commission,
    upsize_special_commission_kind, upsize_special_commission_raw,
    upsize_max_cap::text AS upsize_max_cap,
    upsize_max_cap_kind, upsize_max_cap_raw, upsize_max_cap_is_null,
    upsize_all_product_types, upsize_product_types,
    logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
    stored_null_keys, extra
  `;
}

function brandPageColsSql() {
  return pgSql`
    id, brand_name, brand_slug, former_slugs, is_global, default_country,
    logo, logo_raw, logo_circle, banner,
    logo_asset, logo_asset_raw, logo_circle_asset, logo_circle_asset_raw,
    banner_asset, banner_asset_raw, main_links, program_orders,
    stored_null_keys, extra
  `;
}

/**
 * Direct-`pg` implementation of {@link BrandPagesPort} over `offers`, `brands`,
 * `coupons`, and `fee_rates`.
 */
@Injectable()
export class PostgresBrandPagesAdapter extends BrandPagesPort {
  private readonly offersTable;
  private readonly brandsTable;
  private readonly couponsTable;
  private readonly feeRatesTable;

  constructor(
    private readonly connection: PgConnection,
    options: PostgresBrandPagesOptions = {},
  ) {
    super();
    this.offersTable = pgTable('offers', options.schema);
    this.brandsTable = pgTable('brands', options.schema);
    this.couponsTable = pgTable('coupons', options.schema);
    this.feeRatesTable = pgTable('fee_rates', options.schema);
  }

  private async runBrandWriteTx<T>(
    fn: (exec: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    if (
      'connect' in this.connection &&
      typeof this.connection.connect === 'function'
    ) {
      return wrapPgPool(
        this.connection as Pick<Pool, 'query' | 'connect'>,
      ).runInPoolTransaction(fn);
    }
    return fn(resolvePgExecutor(this.connection));
  }

  async everyOffer(): Promise<BrandPageRow[]> {
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<Record<string, unknown>>(pgSql`
      SELECT ${offerColsSql()}
      FROM ${this.offersTable}
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((r) => mapOfferRow(r, LIST_FIELD_SET));
  }

  async brandsByIds(brandIds: readonly string[]): Promise<BrandPageRow[]> {
    if (brandIds.length === 0) return [];
    const exec = resolvePgExecutor(this.connection);
    const hexes = brandIds.map((id) => requireObjectIdHex(id, 'brandId'));
    const rows = await exec.query<Record<string, unknown>>(pgSql`
      SELECT ${brandPageColsSql()}
      FROM ${this.brandsTable}
      WHERE id = ANY(${hexes}::text[])
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map(mapBrandRow);
  }

  async brandForPage(brandId: string): Promise<BrandPageRow | null> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const exec = resolvePgExecutor(this.connection);
    const row = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${brandPageColsSql()}
      FROM ${this.brandsTable}
      WHERE id = ${idHex}
    `);
    return row ? mapBrandRow(row) : null;
  }

  async offersOfBrand(brandId: string): Promise<BrandPageRow[]> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<Record<string, unknown>>(pgSql`
      SELECT ${offerColsSql()}
      FROM ${this.offersTable}
      WHERE brand_id = ${idHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((r) => mapOfferRow(r, HEALTH_FIELD_SET));
  }

  async slugTakenByAnotherBrand(
    slug: string,
    brandId: string,
  ): Promise<boolean> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const exec = resolvePgExecutor(this.connection);
    const hit = await exec.queryOne<{ found: number }>(pgSql`
      SELECT 1 AS found
      FROM ${this.brandsTable}
      WHERE id <> ${idHex}
        AND (
          brand_slug = ${slug}
          OR ${slug} = ANY(COALESCE(former_slugs, ARRAY[]::text[]))
        )
      LIMIT 1
    `);
    return hit !== null;
  }

  async unarchivedCouponsOf(
    offerIds: readonly string[],
  ): Promise<Array<Readonly<Record<string, unknown>>>> {
    if (offerIds.length === 0) return [];
    const exec = resolvePgExecutor(this.connection);
    const hexes = offerIds.map((id) => requireObjectIdHex(id, 'offerId'));
    const rows = await exec.query<Record<string, unknown>>(pgSql`
      SELECT
        id, name, description, code, code_enabled,
        offer_id, offer_id_present, offer_id_kind, offer_id_raw,
        start_date, end_date, start_time, end_time,
        eligibility, min_spend, min_spend_currency,
        max_cap::text AS max_cap, max_cap_enabled, max_cap_currency,
        discount::text AS discount, discount_type, discount_currency,
        quantity::text AS quantity, unlimited_amount_enabled,
        one_time_use_enabled, usage_per_user::text AS usage_per_user,
        quantity_used, disabled,
        ${utcCol('archived_at')}, archived_at_present,
        archived_by_admin_id, archived_by_admin_email,
        link, terms_and_conditions,
        ${utcCol('created_at')}, ${utcCol('updated_at')},
        version, extra
      FROM ${this.couponsTable}
      WHERE archived_at_present IS FALSE
        AND offer_id = ANY(${hexes}::text[])
        AND (offer_id_kind IS NULL OR offer_id_kind = 'objectid')
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map(mapCouponRow);
  }

  async firstFeeRate(): Promise<Readonly<Record<string, unknown>> | null> {
    const exec = resolvePgExecutor(this.connection);
    const row = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id, system::text AS system, system_stored, system_kind, system_raw,
        store::text AS store, ${utcCol('created_at')}, ${utcCol('updated_at')}, extra
      FROM ${this.feeRatesTable}
      ORDER BY row_id ASC
      LIMIT 1
    `);
    return row ? mapFeeRateRow(row) : null;
  }

  async brandsWithSavedProgramOrders(): Promise<readonly string[]> {
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE jsonb_typeof(program_orders) = 'array'
        AND jsonb_array_length(program_orders) > 0
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((r) => r.id.toLowerCase());
  }

  async brandForProgramTakeover(
    brandId: string,
  ): Promise<TakeoverBrandRow | null> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const exec = resolvePgExecutor(this.connection);
    const row = await exec.queryOne<{
      id: string;
      brand_name: string | null;
      program_orders: unknown;
      extra: unknown;
    }>(pgSql`
      SELECT id, brand_name, program_orders, extra
      FROM ${this.brandsTable}
      WHERE id = ${idHex}
    `);
    if (!row) return null;
    const absent = absentKeysOf(row.extra);
    const orders = Array.isArray(row.program_orders)
      ? (row.program_orders as Array<Record<string, unknown>>).map((entry) => {
          const hydrated = hydrateEntryDates(entry) as Record<string, unknown>;
          const offerIds = Array.isArray(hydrated.offer_ids)
            ? (hydrated.offer_ids as unknown[]).map((id) =>
                String(id).toLowerCase(),
              )
            : undefined;
          const inUse = hydrated.in_use_offer_id;
          return {
            country: String(hydrated.country),
            ...(offerIds ? { offer_ids: offerIds } : {}),
            in_use_offer_id:
              inUse === undefined
                ? undefined
                : inUse === null
                  ? null
                  : String(inUse).toLowerCase(),
            ...(typeof hydrated.set_by === 'string'
              ? { set_by: hydrated.set_by }
              : {}),
            ...(hydrated.set_at instanceof Date
              ? { set_at: hydrated.set_at }
              : {}),
          } satisfies ProgramOrderEntry;
        })
      : undefined;
    return {
      _id: row.id.toLowerCase(),
      ...(!absent.has('brand_name') && typeof row.brand_name === 'string'
        ? { brand_name: row.brand_name }
        : {}),
      ...(orders && !absent.has('program_orders')
        ? { program_orders: orders }
        : {}),
    };
  }

  async offersForProgramTakeover(brandId: string): Promise<BrandPageRow[]> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<Record<string, unknown>>(pgSql`
      SELECT ${offerColsSql()}
      FROM ${this.offersTable}
      WHERE brand_id = ${idHex}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((r) => mapOfferRow(r, TAKEOVER_FIELD_SET));
  }

  async multiLinkAutoPickCandidates(): Promise<BrandPageRow[]> {
    const exec = resolvePgExecutor(this.connection);
    const sources = [...MULTI_LINK_PARTNER_SOURCES];
    const rows = await exec.query<Record<string, unknown>>(pgSql`
      SELECT ${offerColsSql()}
      FROM ${this.offersTable}
      WHERE disabled IS DISTINCT FROM true
        AND (disabled_text IS NULL OR disabled_text <> 'true')
        AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
        AND partner_availability IS DISTINCT FROM 'unavailable'
        AND cashback_allowed IS DISTINCT FROM false
        AND source = ANY(${sources}::text[])
        AND brand_id IS NOT NULL
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((r) => mapOfferRow(r, AUTO_PICK_FIELD_SET));
  }

  async brandIdsOfOffers(
    offerIds: readonly string[],
  ): Promise<readonly string[]> {
    const exec = resolvePgExecutor(this.connection);
    const hexes = offerIds.map((id) => requireObjectIdHex(id, 'offerId'));
    const rows = await exec.query<{
      brand_id: string | null;
      brand_id_kind: string | null;
      brand_id_raw: unknown;
    }>(pgSql`
      SELECT brand_id, brand_id_kind, brand_id_raw
      FROM ${this.offersTable}
      WHERE id = ANY(${hexes}::text[])
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows
      .map((r) =>
        r.brand_id_kind === 'string' && typeof r.brand_id_raw === 'string'
          ? r.brand_id_raw
          : r.brand_id?.toLowerCase(),
      )
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  async brandIdOfOffer(offerId: string): Promise<string | null> {
    const idHex = requireObjectIdHex(offerId, 'offerId');
    const exec = resolvePgExecutor(this.connection);
    const row = await exec.queryOne<{
      brand_id: string | null;
      brand_id_kind: string | null;
      brand_id_raw: unknown;
    }>(pgSql`
      SELECT brand_id, brand_id_kind, brand_id_raw
      FROM ${this.offersTable}
      WHERE id = ${idHex}
    `);
    if (!row) return null;
    const val =
      row.brand_id_kind === 'string' && typeof row.brand_id_raw === 'string'
        ? row.brand_id_raw
        : row.brand_id?.toLowerCase();
    return typeof val === 'string' && val.length > 0 ? val : null;
  }

  async brandsWithOfferInProgramOrders(
    offerId: string,
  ): Promise<readonly string[]> {
    const idHex = requireObjectIdHex(offerId, 'offerId');
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(program_orders, '[]'::jsonb)) elem
        WHERE jsonb_typeof(elem) = 'object'
          AND jsonb_typeof(elem->'offer_ids') = 'array'
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(elem->'offer_ids') oid
            WHERE oid = ${idHex}
          )
      )
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((r) => r.id.toLowerCase());
  }

  async writeBrandSlug(
    brandId: string,
    slug: string,
    formerSlugs: readonly string[],
  ): Promise<'written' | 'missing'> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const exec = resolvePgExecutor(this.connection);
    const now = new Date();
    const updated = await exec.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.brandsTable}
      SET
        brand_slug = ${slug},
        former_slugs = ${[...formerSlugs]}::text[],
        updated_at = ${toIsoParam(now)}::timestamptz,
        stored_null_keys = array_remove(
          array_remove(
            array_remove(
              array_remove(COALESCE(stored_null_keys, ARRAY[]::text[]), 'brand_slug'),
              'former_slugs'
            ),
            'updatedAt'
          ),
          'updated_at'
        ),
        extra = ${stripAbsentKeysSql([
          'brand_slug',
          'former_slugs',
          'updatedAt',
          'updated_at',
        ])}
      WHERE id = ${idHex}
      RETURNING id
    `);
    return updated ? 'written' : 'missing';
  }

  async writeBrandInfo(
    offerIds: readonly string[],
    patch: BrandInfoPatch,
    tx: TransactionToken | null,
  ): Promise<void> {
    const hexes = offerIds.map((id) => requireObjectIdHex(id, 'offerId'));
    const exec = resolvePgExecutor(this.connection, tx);
    const now = new Date();
    const sets = [pgSql`updated_at = ${toIsoParam(now)}::timestamptz`];
    const clearAbsent: string[] = [];
    const clearNull: string[] = [];

    if (patch.offer_name_display !== undefined) {
      sets.push(pgSql`offer_name_display = ${patch.offer_name_display}`);
      clearAbsent.push('offer_name_display');
      clearNull.push('offer_name_display');
    }
    if (patch.is_platform !== undefined) {
      sets.push(pgSql`is_platform = ${patch.is_platform}`);
      clearAbsent.push('is_platform');
      clearNull.push('is_platform');
    }
    if (patch.offer_display_tags !== undefined) {
      sets.push(
        pgSql`offer_display_tags = ${JSON.stringify(patch.offer_display_tags)}::jsonb`,
      );
      clearAbsent.push('offer_display_tags');
      clearNull.push('offer_display_tags');
    }

    if (clearNull.length > 0) {
      sets.push(pgSql`
        stored_null_keys = ARRAY(
          SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) k
          WHERE NOT (k = ANY(${clearNull}::text[]))
        )
      `);
    }
    if (clearAbsent.length > 0) {
      sets.push(pgSql`extra = ${stripAbsentKeysSql(clearAbsent)}`);
    }

    await exec.execute(pgSql`
      UPDATE ${this.offersTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ANY(${hexes}::text[])
    `);
  }

  async replaceProgramOrder(
    brandId: string,
    order: ProgramOrderEntry,
  ): Promise<void> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    await this.runBrandWriteTx(async (exec) => {
      const row = await exec.queryOne<{
        program_orders: unknown;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT program_orders, extra
        FROM ${this.brandsTable}
        WHERE id = ${idHex}
        FOR UPDATE
      `);
      if (!row) return;
      const orderKeys = Array.isArray(row.extra?.__program_orders_key_order)
        ? row.extra.__program_orders_key_order
        : [];
      const existing = Array.isArray(row.program_orders)
        ? row.program_orders.map((entry, idx) =>
            applyEntryKeyOrder(entry, orderKeys[idx]),
          )
        : [];
      const kept = existing.filter(
        (entry) =>
          entry === null ||
          typeof entry !== 'object' ||
          (entry as Record<string, unknown>).country !== order.country,
      );
      const next = [...kept, serializeEntryForJsonb(order)];
      const now = new Date();
      await exec.execute(pgSql`
        UPDATE ${this.brandsTable}
        SET
          program_orders = ${JSON.stringify(next)}::jsonb,
          updated_at = ${toIsoParam(now)}::timestamptz,
          stored_null_keys = array_remove(COALESCE(stored_null_keys, ARRAY[]::text[]), 'program_orders'),
          extra = ${withEntryKeyOrderSql('__program_orders_key_order', keyOrderListOf(next), ['program_orders'])}
        WHERE id = ${idHex}
      `);
    });
  }

  async replaceMainLinks(
    brandId: string,
    change: MainLinksChange,
  ): Promise<void> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const clearedSet = new Set(change.cleared);
    const orderCountries = new Set(change.orders.map((o) => o.country));
    await this.runBrandWriteTx(async (exec) => {
      const row = await exec.queryOne<{
        main_links: unknown;
        program_orders: unknown;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT main_links, program_orders, extra
        FROM ${this.brandsTable}
        WHERE id = ${idHex}
        FOR UPDATE
      `);
      if (!row) return;
      const linkKeys = Array.isArray(row.extra?.__main_links_key_order)
        ? row.extra.__main_links_key_order
        : [];
      const orderKeys = Array.isArray(row.extra?.__program_orders_key_order)
        ? row.extra.__program_orders_key_order
        : [];
      const existingLinks = Array.isArray(row.main_links)
        ? row.main_links.map((entry, idx) =>
            applyEntryKeyOrder(entry, linkKeys[idx]),
          )
        : [];
      const nextLinks = [
        ...existingLinks.filter(
          (entry) =>
            entry === null ||
            typeof entry !== 'object' ||
            !clearedSet.has(String((entry as Record<string, unknown>).country)),
        ),
        ...change.mainLinks.map(serializeEntryForJsonb),
      ];
      const now = new Date();
      if (change.orders.length > 0) {
        const existingOrders = Array.isArray(row.program_orders)
          ? row.program_orders.map((entry, idx) =>
              applyEntryKeyOrder(entry, orderKeys[idx]),
            )
          : [];
        const nextOrders = [
          ...existingOrders.filter(
            (entry) =>
              entry === null ||
              typeof entry !== 'object' ||
              !orderCountries.has(
                String((entry as Record<string, unknown>).country),
              ),
          ),
          ...change.orders.map(serializeEntryForJsonb),
        ];
        await exec.execute(pgSql`
          UPDATE ${this.brandsTable}
          SET
            main_links = ${JSON.stringify(nextLinks)}::jsonb,
            program_orders = ${JSON.stringify(nextOrders)}::jsonb,
            updated_at = ${toIsoParam(now)}::timestamptz,
            stored_null_keys = array_remove(
              array_remove(COALESCE(stored_null_keys, ARRAY[]::text[]), 'main_links'),
              'program_orders'
            ),
            extra = jsonb_set(
              ${withEntryKeyOrderSql('__main_links_key_order', keyOrderListOf(nextLinks), ['main_links', 'program_orders'])},
              '{__program_orders_key_order}'::text[],
              ${JSON.stringify(keyOrderListOf(nextOrders))}::jsonb,
              true
            )
          WHERE id = ${idHex}
        `);
      } else {
        await exec.execute(pgSql`
          UPDATE ${this.brandsTable}
          SET
            main_links = ${JSON.stringify(nextLinks)}::jsonb,
            updated_at = ${toIsoParam(now)}::timestamptz,
            stored_null_keys = array_remove(COALESCE(stored_null_keys, ARRAY[]::text[]), 'main_links'),
            extra = ${withEntryKeyOrderSql('__main_links_key_order', keyOrderListOf(nextLinks), ['main_links'])}
          WHERE id = ${idHex}
        `);
      }
    });
  }

  async saveSystemPick(
    brandId: string,
    pick: SystemPick,
    guard: SystemPickGuard,
  ): Promise<boolean> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    const guardOffers = new Set(guard.offerIds.map((id) => id.toLowerCase()));
    return this.runBrandWriteTx(async (exec) => {
      const row = await exec.queryOne<{
        main_links: unknown;
        program_orders: unknown;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT main_links, program_orders, extra
        FROM ${this.brandsTable}
        WHERE id = ${idHex}
        FOR UPDATE
      `);
      if (!row) return false;
      const linkKeys = Array.isArray(row.extra?.__main_links_key_order)
        ? row.extra.__main_links_key_order
        : [];
      const existingLinks = Array.isArray(row.main_links)
        ? row.main_links.map((entry, idx) =>
            applyEntryKeyOrder(entry, linkKeys[idx]),
          )
        : [];
      const existingOrders = Array.isArray(row.program_orders)
        ? row.program_orders
        : [];

      const replacing = guard.replacing ?? [];
      const allowedBrandWide = guard.allowedBrandWide ?? [];
      const countryLinks = existingLinks.filter(
        (entry) =>
          entry !== null &&
          typeof entry === 'object' &&
          (entry as Record<string, unknown>).country === pick.country,
      );
      const countryGuardOk =
        replacing.length === 0
          ? countryLinks.length === 0
          : replacing.every((expected) =>
              countryLinks.some((actual) =>
                sameStoredMainLink(actual, expected),
              ),
            ) &&
            countryLinks.every((actual) =>
              replacing.some((expected) =>
                sameStoredMainLink(actual, expected),
              ),
            );
      const hasOrderInCountry = existingOrders.some(
        (entry) =>
          entry !== null &&
          typeof entry === 'object' &&
          (entry as Record<string, unknown>).country === pick.country,
      );
      const hasBrandWideConflict = existingLinks.some((entry) => {
        if (entry === null || typeof entry !== 'object') return false;
        const e = entry as Record<string, unknown>;
        return (
          e.country === guard.brandWide &&
          typeof e.offer_id === 'string' &&
          guardOffers.has(e.offer_id.toLowerCase()) &&
          !allowedBrandWide.some((allowed) =>
            sameStoredMainLink(entry, allowed),
          )
        );
      });
      if (!countryGuardOk || hasOrderInCountry || hasBrandWideConflict) {
        return false;
      }

      const nextLinks = [
        ...existingLinks.filter(
          (entry) =>
            entry === null ||
            typeof entry !== 'object' ||
            (entry as Record<string, unknown>).country !== pick.country,
        ),
        serializeMainLinkForJsonb(pick),
      ];
      const now = new Date();
      await exec.execute(pgSql`
        UPDATE ${this.brandsTable}
        SET
          main_links = ${JSON.stringify(nextLinks)}::jsonb,
          updated_at = ${toIsoParam(now)}::timestamptz,
          stored_null_keys = array_remove(COALESCE(stored_null_keys, ARRAY[]::text[]), 'main_links'),
          extra = ${withEntryKeyOrderSql('__main_links_key_order', keyOrderListOf(nextLinks), ['main_links'])}
        WHERE id = ${idHex}
      `);
      return true;
    });
  }

  async takeBackSystemPick(
    brandId: string,
    pick: SystemPick,
    restore?: readonly MainLinkEntry[],
  ): Promise<void> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    await this.runBrandWriteTx(async (exec) => {
      const row = await exec.queryOne<{
        main_links: unknown;
        program_orders: unknown;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT main_links, program_orders, extra
        FROM ${this.brandsTable}
        WHERE id = ${idHex}
        FOR UPDATE
      `);
      if (!row) return;
      const linkKeys = Array.isArray(row.extra?.__main_links_key_order)
        ? row.extra.__main_links_key_order
        : [];
      const existingLinks = Array.isArray(row.main_links)
        ? row.main_links.map((entry, idx) =>
            applyEntryKeyOrder(entry, linkKeys[idx]),
          )
        : [];
      const existingOrders = Array.isArray(row.program_orders)
        ? row.program_orders
        : [];
      const hasRestore = (restore?.length ?? 0) > 0;
      if (hasRestore) {
        const hasPick = existingLinks.some((entry) =>
          sameStoredMainLink(entry, pick),
        );
        const hasOtherCountryPick = existingLinks.some(
          (entry) =>
            entry !== null &&
            typeof entry === 'object' &&
            (entry as Record<string, unknown>).country === pick.country &&
            !sameStoredMainLink(entry, pick),
        );
        const hasOrderInCountry = existingOrders.some(
          (entry) =>
            entry !== null &&
            typeof entry === 'object' &&
            (entry as Record<string, unknown>).country === pick.country,
        );
        if (!hasPick || hasOtherCountryPick || hasOrderInCountry) {
          return;
        }
      }
      const filtered = existingLinks.filter(
        (entry) => !sameStoredMainLink(entry, pick),
      );
      const nextLinks = hasRestore
        ? [...filtered, ...restore!.map(serializeMainLinkForJsonb)]
        : filtered;
      const now = new Date();
      await exec.execute(pgSql`
        UPDATE ${this.brandsTable}
        SET
          main_links = ${JSON.stringify(nextLinks)}::jsonb,
          updated_at = ${toIsoParam(now)}::timestamptz,
          stored_null_keys = array_remove(COALESCE(stored_null_keys, ARRAY[]::text[]), 'main_links'),
          extra = ${withEntryKeyOrderSql('__main_links_key_order', keyOrderListOf(nextLinks), ['main_links'])}
        WHERE id = ${idHex}
      `);
    });
  }

  async moveProgramInUseSnapshot(
    brandId: string,
    snapshot: ProgramInUseSnapshot,
  ): Promise<boolean> {
    const idHex = requireObjectIdHex(brandId, 'brandId');
    return this.runBrandWriteTx(async (exec) => {
      const row = await exec.queryOne<{ program_orders: unknown }>(pgSql`
        SELECT program_orders
        FROM ${this.brandsTable}
        WHERE id = ${idHex}
        FOR UPDATE
      `);
      if (!row || !Array.isArray(row.program_orders)) return false;

      let matched = false;
      const nextStored =
        snapshot.nextInUseOfferId === null
          ? null
          : snapshot.nextInUseOfferId.toLowerCase();
      const prevHex = snapshot.previousInUseOfferId
        ? snapshot.previousInUseOfferId.toLowerCase()
        : null;

      const nextOrders = row.program_orders.map((entry) => {
        if (entry === null || typeof entry !== 'object') return entry;
        const o = entry as Record<string, unknown>;
        if (o.country !== snapshot.country) return entry;
        const setAtOk =
          snapshot.setAt === null
            ? o.set_at === null || o.set_at === undefined
            : sameEntryDate(o.set_at, snapshot.setAt);
        if (!setAtOk) return entry;

        let inUseOk = false;
        if (!snapshot.knownPrevious) {
          inUseOk = !Object.prototype.hasOwnProperty.call(o, 'in_use_offer_id');
        } else if (prevHex === null) {
          inUseOk = o.in_use_offer_id === null;
        } else {
          inUseOk =
            typeof o.in_use_offer_id === 'string' &&
            o.in_use_offer_id.toLowerCase() === prevHex;
        }
        if (!inUseOk) return entry;

        matched = true;
        return { ...o, in_use_offer_id: nextStored };
      });

      if (!matched) return false;
      const now = new Date();
      await exec.execute(pgSql`
        UPDATE ${this.brandsTable}
        SET
          program_orders = ${JSON.stringify(nextOrders)}::jsonb,
          updated_at = ${toIsoParam(now)}::timestamptz
        WHERE id = ${idHex}
      `);
      return true;
    });
  }
}
