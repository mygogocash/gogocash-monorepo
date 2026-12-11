import { Types } from 'mongoose';

import { toIsoParam } from 'src/admin/admin-b2-pg.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  type BrandPagesContractHarness,
  type BrandPagesStore,
  describeBrandPagesPortContract,
} from './brand-pages.port.contract';
import { PostgresBrandPagesAdapter } from './brand-pages.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utcIso = (col: string, alias: string = col) =>
  pgRaw(`to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const KNOWN_OFFER_COLS = new Set([
  '_id',
  'brand_id',
  'offer_name',
  'offer_name_display',
  'source',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
  'commission_store',
  'max_cap',
  'currency',
  'cap_currency',
  'partner_hidden_at',
  'partner_hidden_reason',
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'product_type',
  'createdAt',
  'updatedAt',
  'countries',
  'countries_iso',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'tracking_mode',
  'confirm_mode',
  'tracking_period_mode',
  'flow_type',
  'is_global',
  'categories',
  'offer_display_tags',
  'extra_store',
  'is_platform',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'offer_id',
  'merchant_id',
  'tracking_link',
  '__v',
]);

function toHexAndKind(val: unknown): {
  col: string | null;
  kind: string | null;
  raw: string | null;
} {
  if (val instanceof Types.ObjectId) {
    return {
      col: val.toHexString().toLowerCase(),
      kind: 'objectid',
      raw: null,
    };
  }
  if (val === null) return { col: null, kind: 'null', raw: null };
  return { col: null, kind: 'string', raw: JSON.stringify(val) };
}

function serializeStoredJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serializeStoredJson);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = serializeStoredJson(v);
    }
    return out;
  }
  return value;
}

function applyStoredKeyOrder(entry: unknown, keyOrder: unknown): unknown {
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

function hydrateBrandEntriesForStored(
  value: unknown,
  kind: 'links' | 'orders',
  keyOrders?: unknown,
): unknown {
  if (!Array.isArray(value)) return value;
  const orders = Array.isArray(keyOrders) ? keyOrders : [];
  return value.map((entry, idx) => {
    if (entry === null || typeof entry !== 'object') return entry;
    const e = entry as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) {
      if (k === 'set_at' && typeof v === 'string' && ISO_DATE_RE.test(v)) {
        out[k] = new Date(v);
      } else if (
        kind === 'links' &&
        k === 'offer_id' &&
        typeof v === 'string'
      ) {
        out[k] = new Types.ObjectId(v);
      } else if (kind === 'orders' && k === 'offer_ids' && Array.isArray(v)) {
        out[k] = v.map((id) => new Types.ObjectId(String(id)));
      } else if (
        kind === 'orders' &&
        k === 'in_use_offer_id' &&
        typeof v === 'string'
      ) {
        out[k] = new Types.ObjectId(v);
      } else {
        out[k] = v;
      }
    }
    return applyStoredKeyOrder(out, orders[idx]);
  });
}

describePostgres('PostgresBrandPagesAdapter contract on PostgreSQL', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: ReturnType<TestPostgres['newPool']>;
  let schema: string;
  let brokenSchema: string;
  let transactions: PostgresTransactionAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool();
    schema = await server.createSchema('bpmain');
    brokenSchema = await server.createSchema('bpbroken');

    await applyAllMigrations(pool, schema);
    await pool.query(
      `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET TimeZone TO ''America/New_York''', current_database()); END $$;`,
    );
    await pool.end();
    pool = server.newPool();
    transactions = new PostgresTransactionAdapter(pool);

    for (const tbl of ['offers', 'brands', 'coupons', 'fee_rates']) {
      await pool.query(`
        CREATE VIEW "${brokenSchema}".${tbl} AS
        SELECT * FROM "${schema}".${tbl}
        WHERE (SELECT 1 / 0) = 1
        UNION ALL
        SELECT * FROM "${schema}".${tbl}
        WHERE false
      `);
    }
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  const tableOf = (kind: BrandPagesStore) => {
    switch (kind) {
      case 'offers':
        return pgTable('offers', schema);
      case 'brands':
        return pgTable('brands', schema);
      case 'coupons':
        return pgTable('coupons', schema);
      case 'feeRates':
        return pgTable('fee_rates', schema);
    }
  };

  const store = async (
    kind: BrandPagesStore,
    ...rows: Array<Record<string, unknown>>
  ) => {
    const exec = toPgExecutor(pool);
    for (const row of rows) {
      const idHex =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString().toLowerCase()
          : String(row._id).toLowerCase();

      if (kind === 'offers') {
        const nullKeys: string[] = [];
        const absentKeys: string[] = [];
        const opt = [
          'brand_id',
          'offer_name',
          'offer_name_display',
          'source',
          'disabled',
          'status',
          'partner_availability',
          'cashback_allowed',
          'commission_store',
          'max_cap',
          'currency',
          'cap_currency',
          'partner_hidden_at',
          'partner_hidden_reason',
          'consecutive_mint_failures',
          'mint_circuit_last_failure_at',
          'partner_last_synced_at',
          'partner_last_sync_state',
          'partner_last_sync_error',
          'product_type',
          'createdAt',
          'updatedAt',
          'countries',
          'countries_iso',
          'validation_terms',
          'payment_terms',
          'tracking_days',
          'confirm_days',
          'tracking_mode',
          'confirm_mode',
          'tracking_period_mode',
          'flow_type',
          'is_global',
          'categories',
          'offer_display_tags',
          'extra_store',
          'is_platform',
          'upsize_start_date',
          'upsize_end_date',
          'upsize_start_time',
          'upsize_end_time',
          'upsize_special_commission',
          'upsize_max_cap',
          'upsize_all_product_types',
          'upsize_product_types',
          'logo',
          'logo_desktop',
          'logo_mobile',
          'logo_circle',
          'banner',
          'banner_mobile',
        ];
        for (const k of opt) {
          if (!Object.prototype.hasOwnProperty.call(row, k)) {
            absentKeys.push(k);
          } else if (row[k] === null) {
            nullKeys.push(k);
          }
        }
        if (!Object.prototype.hasOwnProperty.call(row, '__v')) {
          absentKeys.push('__v');
        }
        const extra: Record<string, unknown> = {};
        if (absentKeys.length > 0) extra.__absent_keys = absentKeys;
        if (Array.isArray(row.main_links)) {
          extra.__main_links_key_order = row.main_links.map((entry) =>
            entry !== null && typeof entry === 'object'
              ? Object.keys(entry as Record<string, unknown>)
              : null,
          );
        }
        if (Array.isArray(row.program_orders)) {
          extra.__program_orders_key_order = row.program_orders.map((entry) =>
            entry !== null && typeof entry === 'object'
              ? Object.keys(entry as Record<string, unknown>)
              : null,
          );
        }
        for (const [k, v] of Object.entries(row)) {
          if (!KNOWN_OFFER_COLS.has(k) && v !== undefined) {
            extra[k] = serializeStoredJson(v);
          }
        }

        const brandRef = Object.prototype.hasOwnProperty.call(row, 'brand_id')
          ? toHexAndKind(row.brand_id)
          : { col: null, kind: null, raw: null };
        const sourceKind = !Object.prototype.hasOwnProperty.call(row, 'source')
          ? null
          : row.source === null
            ? 'null'
            : 'string';

        await exec.execute(pgSql`
          INSERT INTO ${tableOf('offers')} (
            id, brand_id, brand_id_kind, brand_id_raw,
            offer_name, offer_name_display, source, source_kind,
            disabled, status, partner_availability, cashback_allowed,
            commission_store, max_cap, currency, cap_currency,
            partner_hidden_at, partner_hidden_reason,
            consecutive_mint_failures, mint_circuit_last_failure_at,
            partner_last_synced_at, partner_last_sync_state,
            partner_last_sync_error, product_type,
            created_at, updated_at, countries, countries_iso,
            validation_terms, payment_terms, tracking_days, confirm_days,
            tracking_mode, confirm_mode, tracking_period_mode, flow_type,
            is_global, categories, offer_display_tags, extra_store, is_platform,
            upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
            upsize_special_commission, upsize_max_cap,
            upsize_all_product_types, upsize_product_types,
            logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
            offer_id, merchant_id, tracking_link, version,
            stored_null_keys, extra
          ) VALUES (
            ${idHex},
            ${brandRef.col},
            ${brandRef.kind},
            ${brandRef.raw}::jsonb,
            ${typeof row.offer_name === 'string' ? row.offer_name : null},
            ${typeof row.offer_name_display === 'string' ? row.offer_name_display : null},
            ${typeof row.source === 'string' ? row.source : null},
            ${sourceKind},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${typeof row.status === 'string' ? row.status : null},
            ${typeof row.partner_availability === 'string' ? row.partner_availability : null},
            ${typeof row.cashback_allowed === 'boolean' ? row.cashback_allowed : null},
            ${typeof row.commission_store === 'number' ? String(row.commission_store) : null}::numeric,
            ${typeof row.max_cap === 'number' ? String(row.max_cap) : null}::numeric,
            ${typeof row.currency === 'string' ? row.currency : null},
            ${typeof row.cap_currency === 'string' ? row.cap_currency : null},
            ${toIsoParam(row.partner_hidden_at as Date | undefined)}::timestamptz,
            ${typeof row.partner_hidden_reason === 'string' ? row.partner_hidden_reason : null},
            ${typeof row.consecutive_mint_failures === 'number' ? row.consecutive_mint_failures : null},
            ${toIsoParam(row.mint_circuit_last_failure_at as Date | undefined)}::timestamptz,
            ${toIsoParam(row.partner_last_synced_at as Date | undefined)}::timestamptz,
            ${typeof row.partner_last_sync_state === 'string' ? row.partner_last_sync_state : null},
            ${typeof row.partner_last_sync_error === 'string' ? row.partner_last_sync_error : null},
            ${row.product_type !== undefined && row.product_type !== null ? JSON.stringify(row.product_type) : null}::jsonb,
            ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
            ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
            ${typeof row.countries === 'string' ? row.countries : null},
            ${row.countries_iso !== undefined && row.countries_iso !== null ? JSON.stringify(row.countries_iso) : null}::jsonb,
            ${typeof row.validation_terms === 'number' ? String(row.validation_terms) : null}::numeric,
            ${typeof row.payment_terms === 'number' ? String(row.payment_terms) : null}::numeric,
            ${typeof row.tracking_days === 'number' ? String(row.tracking_days) : null}::numeric,
            ${typeof row.confirm_days === 'number' ? String(row.confirm_days) : null}::numeric,
            ${typeof row.tracking_mode === 'string' ? row.tracking_mode : null},
            ${typeof row.confirm_mode === 'string' ? row.confirm_mode : null},
            ${typeof row.tracking_period_mode === 'string' ? row.tracking_period_mode : null},
            ${typeof row.flow_type === 'string' ? row.flow_type : null},
            ${typeof row.is_global === 'boolean' ? row.is_global : null},
            ${typeof row.categories === 'string' ? row.categories : null},
            ${row.offer_display_tags !== undefined && row.offer_display_tags !== null ? JSON.stringify(row.offer_display_tags) : null}::jsonb,
            ${typeof row.extra_store === 'boolean' ? row.extra_store : null},
            ${typeof row.is_platform === 'boolean' ? row.is_platform : null},
            ${typeof row.upsize_start_date === 'string' ? row.upsize_start_date : null},
            ${typeof row.upsize_end_date === 'string' ? row.upsize_end_date : null},
            ${typeof row.upsize_start_time === 'string' ? row.upsize_start_time : null},
            ${typeof row.upsize_end_time === 'string' ? row.upsize_end_time : null},
            ${typeof row.upsize_special_commission === 'number' ? String(row.upsize_special_commission) : null}::numeric,
            ${typeof row.upsize_max_cap === 'number' ? String(row.upsize_max_cap) : null}::numeric,
            ${typeof row.upsize_all_product_types === 'boolean' ? row.upsize_all_product_types : null},
            ${row.upsize_product_types !== undefined && row.upsize_product_types !== null ? JSON.stringify(row.upsize_product_types) : null}::jsonb,
            ${typeof row.logo === 'string' ? row.logo : null},
            ${typeof row.logo_desktop === 'string' ? row.logo_desktop : null},
            ${typeof row.logo_mobile === 'string' ? row.logo_mobile : null},
            ${typeof row.logo_circle === 'string' ? row.logo_circle : null},
            ${typeof row.banner === 'string' ? row.banner : null},
            ${typeof row.banner_mobile === 'string' ? row.banner_mobile : null},
            ${typeof row.offer_id === 'number' ? row.offer_id : null},
            ${typeof row.merchant_id === 'number' ? row.merchant_id : null},
            ${typeof row.tracking_link === 'string' ? row.tracking_link : null},
            ${typeof row.__v === 'number' ? row.__v : null},
            ${nullKeys.length > 0 ? nullKeys : null}::text[],
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      } else if (kind === 'brands') {
        const nullKeys: string[] = [];
        const absentKeys: string[] = [];
        for (const k of [
          'brand_name',
          'brand_slug',
          'former_slugs',
          'is_global',
          'default_country',
          'logo',
          'logo_circle',
          'banner',
          'logo_asset',
          'logo_circle_asset',
          'banner_asset',
          'main_links',
          'program_orders',
          'description',
          'disabled',
          'createdAt',
          'updatedAt',
        ]) {
          if (!Object.prototype.hasOwnProperty.call(row, k)) {
            absentKeys.push(k);
          } else if (row[k] === null) {
            nullKeys.push(k);
          }
        }
        if (!Object.prototype.hasOwnProperty.call(row, '__v')) {
          absentKeys.push('__v');
        }
        const extra: Record<string, unknown> = {};
        if (absentKeys.length > 0) extra.__absent_keys = absentKeys;
        if (Array.isArray(row.main_links)) {
          extra.__main_links_key_order = row.main_links.map((entry) =>
            entry !== null && typeof entry === 'object'
              ? Object.keys(entry as Record<string, unknown>)
              : null,
          );
        }
        if (Array.isArray(row.program_orders)) {
          extra.__program_orders_key_order = row.program_orders.map((entry) =>
            entry !== null && typeof entry === 'object'
              ? Object.keys(entry as Record<string, unknown>)
              : null,
          );
        }

        await exec.execute(pgSql`
          INSERT INTO ${tableOf('brands')} (
            id, brand_name, brand_slug, former_slugs, is_global, default_country,
            logo, logo_circle, banner, logo_asset, logo_circle_asset, banner_asset,
            main_links, program_orders, description, disabled,
            created_at, updated_at, version, stored_null_keys, extra
          ) VALUES (
            ${idHex},
            ${typeof row.brand_name === 'string' ? row.brand_name : null},
            ${typeof row.brand_slug === 'string' ? row.brand_slug : null},
            ${Array.isArray(row.former_slugs) ? (row.former_slugs as string[]) : null}::text[],
            ${typeof row.is_global === 'boolean' ? row.is_global : null},
            ${typeof row.default_country === 'string' ? row.default_country : null},
            ${typeof row.logo === 'string' ? row.logo : null},
            ${typeof row.logo_circle === 'string' ? row.logo_circle : null},
            ${typeof row.banner === 'string' ? row.banner : null},
            ${row.logo_asset !== undefined && row.logo_asset !== null ? JSON.stringify(row.logo_asset) : null}::jsonb,
            ${row.logo_circle_asset !== undefined && row.logo_circle_asset !== null ? JSON.stringify(row.logo_circle_asset) : null}::jsonb,
            ${row.banner_asset !== undefined && row.banner_asset !== null ? JSON.stringify(row.banner_asset) : null}::jsonb,
            ${row.main_links !== undefined && row.main_links !== null ? JSON.stringify(serializeStoredJson(row.main_links)) : null}::jsonb,
            ${row.program_orders !== undefined && row.program_orders !== null ? JSON.stringify(serializeStoredJson(row.program_orders)) : null}::jsonb,
            ${typeof row.description === 'string' ? row.description : null},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
            ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
            ${typeof row.__v === 'number' ? row.__v : null},
            ${nullKeys.length > 0 ? nullKeys : null}::text[],
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      } else if (kind === 'coupons') {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        for (const k of [
          'code',
          'code_enabled',
          'disabled',
          'createdAt',
          'updatedAt',
        ]) {
          if (!Object.prototype.hasOwnProperty.call(row, k)) {
            absentKeys.push(k);
          } else if (row[k] === null) {
            nullKeys.push(k);
          }
        }
        const extra: Record<string, unknown> = {};
        if (absentKeys.length > 0) extra.__absent_keys = absentKeys;
        if (Array.isArray(row.main_links)) {
          extra.__main_links_key_order = row.main_links.map((entry) =>
            entry !== null && typeof entry === 'object'
              ? Object.keys(entry as Record<string, unknown>)
              : null,
          );
        }
        if (Array.isArray(row.program_orders)) {
          extra.__program_orders_key_order = row.program_orders.map((entry) =>
            entry !== null && typeof entry === 'object'
              ? Object.keys(entry as Record<string, unknown>)
              : null,
          );
        }
        if (nullKeys.length > 0) extra.__null_keys = nullKeys;
        for (const [k, v] of Object.entries(row)) {
          if (
            ![
              '_id',
              'offer_id',
              'code',
              'code_enabled',
              'disabled',
              'createdAt',
              'updatedAt',
              'archived_at',
              '__v',
            ].includes(k) &&
            v !== undefined
          ) {
            extra[k] = serializeStoredJson(v);
          }
        }
        const offerRef = Object.prototype.hasOwnProperty.call(row, 'offer_id')
          ? toHexAndKind(row.offer_id)
          : { col: null, kind: null, raw: null };
        const hasArchivedAt = Object.prototype.hasOwnProperty.call(
          row,
          'archived_at',
        );
        await exec.execute(pgSql`
          INSERT INTO ${tableOf('coupons')} (
            id, offer_id, offer_id_present, offer_id_kind, offer_id_raw,
            code, code_enabled, disabled,
            archived_at, archived_at_present,
            created_at, updated_at, version, extra
          ) VALUES (
            ${idHex},
            ${offerRef.col},
            ${Object.prototype.hasOwnProperty.call(row, 'offer_id')},
            ${offerRef.kind},
            ${offerRef.raw}::jsonb,
            ${typeof row.code === 'string' ? row.code : null},
            ${typeof row.code_enabled === 'boolean' ? row.code_enabled : null},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${toIsoParam(row.archived_at as Date | undefined)}::timestamptz,
            ${hasArchivedAt},
            ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
            ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
            ${typeof row.__v === 'number' ? row.__v : null},
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      } else {
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (
            !['_id', 'system', 'updatedAt', 'createdAt'].includes(k) &&
            v !== undefined
          ) {
            extra[k] = serializeStoredJson(v);
          }
        }
        const hasSystem = Object.prototype.hasOwnProperty.call(row, 'system');
        await exec.execute(pgSql`
          INSERT INTO ${tableOf('feeRates')} (
            id, system, system_stored, system_kind, system_raw,
            created_at, updated_at, extra
          ) VALUES (
            ${idHex},
            ${typeof row.system === 'number' ? String(row.system) : null}::numeric,
            ${hasSystem},
            ${!hasSystem ? null : row.system === null ? 'null' : typeof row.system === 'number' ? 'number' : 'text'},
            ${hasSystem && typeof row.system !== 'number' && row.system !== null ? String(row.system) : null},
            ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
            ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
            ${JSON.stringify(extra)}::jsonb
          )
        `);
      }
    }
  };

  const stored = async (
    kind: BrandPagesStore,
  ): Promise<Array<Record<string, unknown>>> => {
    const exec = toPgExecutor(pool);
    if (kind === 'offers') {
      const rows = await exec.query<Record<string, unknown>>(pgSql`
        SELECT
          id, brand_id, brand_id_kind, brand_id_raw,
          offer_name, offer_name_display, source, source_kind,
          disabled, status, partner_availability, cashback_allowed,
          commission_store::text AS commission_store,
          max_cap::text AS max_cap, currency, cap_currency,
          ${utcIso('partner_hidden_at')}, partner_hidden_reason,
          consecutive_mint_failures,
          ${utcIso('mint_circuit_last_failure_at')},
          ${utcIso('partner_last_synced_at')},
          partner_last_sync_state, partner_last_sync_error, product_type,
          ${utcIso('created_at')}, ${utcIso('updated_at')},
          countries, countries_iso, validation_terms::text AS validation_terms,
          payment_terms::text AS payment_terms,
          tracking_days::text AS tracking_days,
          confirm_days::text AS confirm_days,
          tracking_mode, confirm_mode, tracking_period_mode, flow_type,
          is_global, categories, offer_display_tags, extra_store, is_platform,
          upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
          upsize_special_commission::text AS upsize_special_commission,
          upsize_max_cap::text AS upsize_max_cap,
          upsize_all_product_types, upsize_product_types,
          logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
          offer_id::text AS offer_id, merchant_id::text AS merchant_id,
          tracking_link, version, stored_null_keys, extra
        FROM ${tableOf('offers')}
        ORDER BY seq ASC NULLS LAST, id ASC
      `);
      return rows.map((raw) => {
        const nullKeys = new Set(
          Array.isArray(raw.stored_null_keys)
            ? (raw.stored_null_keys as string[])
            : [],
        );
        const extra = (raw.extra as Record<string, unknown> | null) ?? {};
        const absentKeys = new Set(
          Array.isArray(extra.__absent_keys)
            ? (extra.__absent_keys as string[])
            : [],
        );
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(String(raw.id)),
        };
        const mapVal = (k: string, v: unknown) => {
          if (absentKeys.has(k)) return;
          if (v === null || v === undefined) {
            if (nullKeys.has(k)) out[k] = null;
          } else {
            out[k] = v;
          }
        };
        mapVal(
          'brand_id',
          raw.brand_id_kind === 'string'
            ? raw.brand_id_raw
            : raw.brand_id === null
              ? null
              : new Types.ObjectId(String(raw.brand_id)),
        );
        for (const [k, v] of [
          ['offer_name', raw.offer_name],
          ['offer_name_display', raw.offer_name_display],
          ['source', raw.source],
          ['disabled', raw.disabled],
          ['status', raw.status],
          ['partner_availability', raw.partner_availability],
          ['cashback_allowed', raw.cashback_allowed],
          [
            'commission_store',
            raw.commission_store === null ? null : Number(raw.commission_store),
          ],
          ['max_cap', raw.max_cap === null ? null : Number(raw.max_cap)],
          ['currency', raw.currency],
          ['cap_currency', raw.cap_currency],
          [
            'partner_hidden_at',
            raw.partner_hidden_at
              ? new Date(String(raw.partner_hidden_at))
              : null,
          ],
          ['partner_hidden_reason', raw.partner_hidden_reason],
          ['consecutive_mint_failures', raw.consecutive_mint_failures],
          [
            'mint_circuit_last_failure_at',
            raw.mint_circuit_last_failure_at
              ? new Date(String(raw.mint_circuit_last_failure_at))
              : null,
          ],
          [
            'partner_last_synced_at',
            raw.partner_last_synced_at
              ? new Date(String(raw.partner_last_synced_at))
              : null,
          ],
          ['partner_last_sync_state', raw.partner_last_sync_state],
          ['partner_last_sync_error', raw.partner_last_sync_error],
          ['product_type', raw.product_type],
          [
            'createdAt',
            raw.created_at ? new Date(String(raw.created_at)) : null,
          ],
          [
            'updatedAt',
            raw.updated_at ? new Date(String(raw.updated_at)) : null,
          ],
          ['countries', raw.countries],
          ['countries_iso', raw.countries_iso],
          [
            'validation_terms',
            raw.validation_terms === null ? null : Number(raw.validation_terms),
          ],
          [
            'payment_terms',
            raw.payment_terms === null ? null : Number(raw.payment_terms),
          ],
          [
            'tracking_days',
            raw.tracking_days === null ? null : Number(raw.tracking_days),
          ],
          [
            'confirm_days',
            raw.confirm_days === null ? null : Number(raw.confirm_days),
          ],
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
            raw.upsize_special_commission === null
              ? null
              : Number(raw.upsize_special_commission),
          ],
          [
            'upsize_max_cap',
            raw.upsize_max_cap === null ? null : Number(raw.upsize_max_cap),
          ],
          ['upsize_all_product_types', raw.upsize_all_product_types],
          ['upsize_product_types', raw.upsize_product_types],
          ['logo', raw.logo],
          ['logo_desktop', raw.logo_desktop],
          ['logo_mobile', raw.logo_mobile],
          ['logo_circle', raw.logo_circle],
          ['banner', raw.banner],
          ['banner_mobile', raw.banner_mobile],
          ['offer_id', raw.offer_id === null ? null : Number(raw.offer_id)],
          [
            'merchant_id',
            raw.merchant_id === null ? null : Number(raw.merchant_id),
          ],
          ['tracking_link', raw.tracking_link],
          ['__v', raw.version],
        ] as const) {
          mapVal(k, v);
        }
        for (const [k, v] of Object.entries(extra)) {
          if (k === '__absent_keys' || k === '__null_keys') continue;
          if (!(k in out)) out[k] = v;
        }
        return out;
      });
    }

    if (kind === 'brands') {
      const rows = await exec.query<Record<string, unknown>>(pgSql`
        SELECT
          id, brand_name, brand_slug, former_slugs, is_global, default_country,
          logo, logo_circle, banner, logo_asset, logo_circle_asset, banner_asset,
          main_links, program_orders, description, disabled,
          ${utcIso('created_at')}, ${utcIso('updated_at')},
          version, stored_null_keys, extra
        FROM ${tableOf('brands')}
        ORDER BY seq ASC NULLS LAST, id ASC
      `);
      return rows.map((raw) => {
        const nullKeys = new Set(
          Array.isArray(raw.stored_null_keys)
            ? (raw.stored_null_keys as string[])
            : [],
        );
        const extra = (raw.extra as Record<string, unknown> | null) ?? {};
        const absentKeys = new Set(
          Array.isArray(extra.__absent_keys)
            ? (extra.__absent_keys as string[])
            : [],
        );
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(String(raw.id)),
        };
        for (const [k, v] of [
          ['brand_name', raw.brand_name],
          ['brand_slug', raw.brand_slug],
          ['former_slugs', raw.former_slugs],
          ['is_global', raw.is_global],
          ['default_country', raw.default_country],
          ['logo', raw.logo],
          ['logo_circle', raw.logo_circle],
          ['banner', raw.banner],
          ['logo_asset', raw.logo_asset],
          ['logo_circle_asset', raw.logo_circle_asset],
          ['banner_asset', raw.banner_asset],
          [
            'main_links',
            hydrateBrandEntriesForStored(
              raw.main_links,
              'links',
              extra.__main_links_key_order,
            ),
          ],
          [
            'program_orders',
            hydrateBrandEntriesForStored(
              raw.program_orders,
              'orders',
              extra.__program_orders_key_order,
            ),
          ],
          ['description', raw.description],
          ['disabled', raw.disabled],
          [
            'createdAt',
            raw.created_at ? new Date(String(raw.created_at)) : null,
          ],
          [
            'updatedAt',
            raw.updated_at ? new Date(String(raw.updated_at)) : null,
          ],
          ['__v', raw.version],
        ] as const) {
          if (absentKeys.has(k)) continue;
          if (v === null || v === undefined) {
            if (nullKeys.has(k)) out[k] = null;
          } else {
            out[k] = v;
          }
        }
        return out;
      });
    }

    return [];
  };

  const harness = (): BrandPagesContractHarness => ({
    port: () => new PostgresBrandPagesAdapter(pool, { schema }),
    transactions: () => transactions,
    reset: async () => {
      const exec = toPgExecutor(pool);
      await exec.execute(
        pgSql`TRUNCATE ${pgJoin([pgSql`${tableOf('offers')}`, pgSql`${tableOf('brands')}`, pgSql`${tableOf('coupons')}`, pgSql`${tableOf('feeRates')}`], ', ')} RESTART IDENTITY`,
      );
    },
    store,
    stored,
    brokenPort: () =>
      new PostgresBrandPagesAdapter(pool, { schema: brokenSchema }),
  });

  describeBrandPagesPortContract('PostgreSQL', harness);

  describe('PostgreSQL compat-marker guards (#578)', () => {
    it('writeBrandSlug strips updatedAt/absent markers and offer readers honor disabled_text, max_cap_kind, and upsize_max_cap_is_null', async () => {
      const h = harness();
      await h.reset();
      const port = h.port();

      const BRAND_ID = '6466d0000000000000000401';
      await pool.query(
        `
        INSERT INTO "${schema}".brands (
          id, brand_name, brand_slug, former_slugs,
          stored_null_keys, extra
        ) VALUES (
          $1, 'Compat Brand', NULL, NULL,
          ARRAY['brand_slug', 'former_slugs', 'updatedAt', 'updated_at']::text[],
          '{"__absent_keys":["brand_slug","former_slugs","updatedAt"]}'::jsonb
        )
        `,
        [BRAND_ID],
      );

      await expect(
        port.writeBrandSlug(BRAND_ID, 'compat-brand', ['old-slug']),
      ).resolves.toBe('written');

      const brandRow = await pool.query<{
        stored_null_keys: string[] | null;
        extra: { __absent_keys?: string[] } | null;
      }>(
        `SELECT stored_null_keys, extra FROM "${schema}".brands WHERE id = $1`,
        [BRAND_ID],
      );
      expect(brandRow.rows[0]?.stored_null_keys ?? []).toEqual([]);
      expect(brandRow.rows[0]?.extra?.__absent_keys ?? []).toEqual([]);

      const DISABLED_TEXT_OFFER = '6466d0000000000000000402';
      const RAW_CAP_OFFER = '6466d0000000000000000403';
      await pool.query(
        `
        INSERT INTO "${schema}".offers (
          id, brand_id, brand_id_kind, source, offer_id,
          offer_name, disabled, disabled_text,
          max_cap, max_cap_kind, max_cap_raw,
          upsize_max_cap, upsize_max_cap_is_null,
          countries_iso
        ) VALUES (
          $1, $3, 'objectid', 'involve', 9001,
          'Disabled Text Offer', NULL, 'true',
          NULL, NULL, NULL,
          NULL, NULL,
          '["TH"]'::jsonb
        ), (
          $2, $3, 'objectid', 'involve', 9002,
          'Raw Cap Offer', FALSE, 'off',
          NULL, 'raw', '{"raw":"unlimited"}'::jsonb,
          NULL, TRUE,
          '["TH"]'::jsonb
        )
        `,
        [DISABLED_TEXT_OFFER, RAW_CAP_OFFER, BRAND_ID],
      );

      const candidates = await port.multiLinkAutoPickCandidates();
      expect(candidates.map((c) => c._id)).toEqual([RAW_CAP_OFFER]);
      expect(candidates[0]).toMatchObject({ disabled: 'off' });

      const brandOffers = await port.offersOfBrand(BRAND_ID);
      const rawOffer = brandOffers.find((o) => o._id === RAW_CAP_OFFER);
      expect(rawOffer).toMatchObject({
        disabled: 'off',
        max_cap: { raw: 'unlimited' },
        upsize_max_cap: null,
      });
    });

    it('hydrates and replaces raw JSONB main_links with non-Z offset set_at and uppercase hex offer_id inputs', async () => {
      const h = harness();
      await h.reset();
      const port = h.port();

      const BRAND_ID = '6466d0000000000000000410';
      const PREV_OFFER = '6466d000000000000000041a';
      const NEXT_OFFER = '6466d000000000000000041b';
      const PREV_AT_OFFSET = '2026-11-05T22:30:00+07:00';
      const PREV_AT_DATE = new Date('2026-11-05T15:30:00.000Z');
      const NEXT_AT = new Date('2026-11-06T05:30:00.000Z');

      await pool.query(
        `
        INSERT INTO "${schema}".brands (id, brand_name, main_links)
        VALUES ($1, 'Offset Brand', $2::jsonb)
        `,
        [
          BRAND_ID,
          JSON.stringify([
            {
              country: 'TH',
              offer_id: PREV_OFFER,
              set_by: 'the system',
              set_at: PREV_AT_OFFSET,
            },
          ]),
        ],
      );

      const loaded = await port.brandForPage(BRAND_ID);
      expect(loaded?.main_links).toEqual([
        {
          country: 'TH',
          offer_id: PREV_OFFER,
          set_by: 'the system',
          set_at: PREV_AT_DATE,
        },
      ]);

      await expect(
        port.saveSystemPick(
          BRAND_ID,
          {
            country: 'TH',
            offer_id: NEXT_OFFER.toUpperCase(),
            set_by: 'the system',
            set_at: NEXT_AT,
          },
          {
            brandWide: 'ALL',
            offerIds: [PREV_OFFER.toUpperCase(), NEXT_OFFER.toUpperCase()],
            replacing: [
              {
                country: 'TH',
                offer_id: PREV_OFFER.toUpperCase(),
                set_by: 'the system',
                set_at: PREV_AT_DATE,
              },
            ],
          },
        ),
      ).resolves.toBe(true);

      const after = await port.brandForPage(BRAND_ID);
      expect(after?.main_links).toEqual([
        {
          country: 'TH',
          offer_id: NEXT_OFFER,
          set_by: 'the system',
          set_at: NEXT_AT,
        },
      ]);
    });
  });
});
