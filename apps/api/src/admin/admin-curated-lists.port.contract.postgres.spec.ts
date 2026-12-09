import { Types } from 'mongoose';

import {
  asIsoOrNull,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { plainRows } from 'src/offer/offer-plain-rows';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminCuratedListsPortContract,
  type CuratedStore,
} from './admin-curated-lists.port.contract';
import { PostgresAdminCuratedListsAdapter } from './admin-curated-lists.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-curated-lists postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const RAIL_KNOWN_KEYS = new Set([
  '_id',
  'railId',
  'title',
  'emoji',
  'link',
  'cardVariant',
  'position',
  'enabled',
  'market',
  'brands',
  'brandsDesktop',
  'brandsMobile',
  'createdAt',
  'updatedAt',
  '__v',
]);

const OFFER_KNOWN_KEYS = new Set([
  '_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'description',
  'preview_url',
  'merchant_domains',
  'shop_now_url',
  'allows_deep_linking',
  'is_require_approval',
  'currency',
  'cap_currency',
  'logo',
  'logo_asset',
  'lookup_value',
  'validation_terms',
  'payment_terms',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'flow_type',
  'tracking_subtitle',
  'confirm_subtitle',
  'datetime_updated',
  'datetime_created',
  'marketplace_store_offer',
  'categories',
  'categories_normalized',
  'countries',
  'countries_iso',
  'commissions',
  'special_commissions',
  'tracking_link',
  'provider_offer_id',
  'provider_merchant_id',
  'manual_policy_reserved_by_offer_id',
  'commission_tracking',
  'tracking_type',
  'directory_page',
  'logo_desktop',
  'logo_mobile',
  'offer_name_display',
  'brand_color',
  'banner',
  'banner_asset',
  'logo_circle',
  'disabled',
  'commission_store',
  'fee_mode',
  'competitor_rates',
  'max_cap',
  'banner_mobile',
  'type',
  'extra_store',
  'extra_store_sort',
  'extra_point',
  'product_type',
  'all_product_types',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'partner_currency_held',
  'upsize_all_product_types',
  'upsize_product_types',
  'source',
  'sync_mode',
  'provider_external_id',
  'partner_display_name',
  'partner_description',
  'partner_availability',
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'partner_hidden_reason',
  'partner_hidden_at',
  'partner_hidden_by_type',
  'partner_hidden_by_id',
  'partner_hidden_by_label',
  'partner_hidden_was_live',
  'tracking_hop_class',
  'tracking_hop_probed_at',
  'tracking_hop_status',
  'tracking_hop_host',
  'tracking_hop_error',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  'tracking_relinked_at',
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
  'tracking_liveness_applied_by_type',
  'tracking_liveness_applied_by_id',
  'tracking_liveness_applied_by_label',
  'tracking_liveness_applied_at',
  'tracking_liveness_unhide_override_reason',
  'tracking_liveness_skip_auto_hide',
  'cashback_allowed',
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
  'mint_circuit_updated_at',
  'affiliate_network_id',
  'deeplink_store_id',
  'status',
  'reviewed_by',
  'reviewed_at',
  'rejection_reason',
  'ops_alerted_at',
  'brand_id',
  'is_global',
  'is_platform',
  'default_country',
  'policy_category_id',
  'custom_terms',
  'note_to_user',
  'app_deeplink',
  'offer_display_tags',
  'createdAt',
  'updatedAt',
]);

async function seedRail(pool: Pool, schema: string, row: Row): Promise<void> {
  const nullFields: string[] = [];
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!RAIL_KNOWN_KEYS.has(k) && v !== undefined) extra[k] = v;
  }

  let position: number | null = null;
  let positionKind: string | null = null;
  let positionText: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'position')) {
    if (row.position === null) positionKind = 'null';
    else if (typeof row.position === 'string') {
      positionKind = 'string';
      positionText = row.position;
    } else if (typeof row.position === 'number') {
      positionKind = 'number';
      position = row.position;
    }
  }

  let enabled: boolean | null = null;
  let enabledKind: string | null = null;
  let enabledText: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'enabled')) {
    if (row.enabled === null) enabledKind = 'null';
    else if (typeof row.enabled === 'string') {
      enabledKind = 'string';
      enabledText = row.enabled;
    } else if (typeof row.enabled === 'boolean') {
      enabledKind = 'boolean';
      enabled = row.enabled;
    }
  }

  let market: string | null = null;
  let marketKind: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'market')) {
    if (row.market === null) marketKind = 'null';
    else if (row.market !== undefined) {
      market = String(row.market);
      marketKind = 'string';
    }
  }

  for (const [prop, col] of [
    ['title', 'title'],
    ['emoji', 'emoji'],
    ['link', 'link'],
    ['cardVariant', 'cardVariant'],
    ['brands', 'brands'],
    ['brandsDesktop', 'brandsDesktop'],
    ['brandsMobile', 'brandsMobile'],
  ] as const) {
    if (row[prop] === null) nullFields.push(col);
  }

  await pool.query(
    `INSERT INTO "${schema}".landing_rail_configs (
       id, rail_id, title, emoji, link, card_variant,
       position, position_kind, position_text,
       enabled, enabled_kind, enabled_text,
       market, market_kind,
       brands, brands_desktop, brands_mobile,
       null_fields, extra, version, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9,
       $10, $11, $12,
       $13, $14,
       $15::jsonb, $16::jsonb, $17::jsonb,
       $18::text[], $19::jsonb, $20, $21::timestamptz, $22::timestamptz
     )`,
    [
      String(row._id).toLowerCase(),
      String(row.railId),
      typeof row.title === 'string' ? row.title : null,
      typeof row.emoji === 'string' ? row.emoji : null,
      typeof row.link === 'string' ? row.link : null,
      typeof row.cardVariant === 'string' ? row.cardVariant : null,
      position,
      positionKind,
      positionText,
      enabled,
      enabledKind,
      enabledText,
      market,
      marketKind,
      row.brands !== undefined && row.brands !== null
        ? JSON.stringify(plainRows(row.brands as unknown[]))
        : null,
      row.brandsDesktop !== undefined && row.brandsDesktop !== null
        ? JSON.stringify(plainRows(row.brandsDesktop as unknown[]))
        : null,
      row.brandsMobile !== undefined && row.brandsMobile !== null
        ? JSON.stringify(plainRows(row.brandsMobile as unknown[]))
        : null,
      nullFields.length > 0 ? nullFields : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      typeof row.__v === 'number' ? row.__v : null,
      asIsoOrNull(row.createdAt),
      asIsoOrNull(row.updatedAt),
    ],
  );
}

async function seedOffer(pool: Pool, schema: string, row: Row): Promise<void> {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!OFFER_KNOWN_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }

  let disabled: boolean | null = null;
  let disabledText: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'disabled')) {
    if (typeof row.disabled === 'boolean') disabled = row.disabled;
    else if (typeof row.disabled === 'string') disabledText = row.disabled;
  }

  let commissionStore: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'commission_store')) {
    if (typeof row.commission_store === 'number') {
      commissionStore = String(row.commission_store);
    } else if (row.commission_store !== undefined) {
      extra.commission_store = row.commission_store;
    }
  }

  const brandId =
    row.brand_id instanceof Types.ObjectId
      ? row.brand_id.toHexString()
      : typeof row.brand_id === 'string' && /^[0-9a-f]{24}$/i.test(row.brand_id)
        ? row.brand_id.toLowerCase()
        : null;
  if (row.brand_id !== undefined && brandId === null && row.brand_id !== null) {
    extra.brand_id = row.brand_id;
  }

  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, offer_name, disabled, disabled_text, status,
       countries_iso, countries, commission_store, tracking_link,
       brand_id, product_type, datetime_created,
       extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7::jsonb, $8, $9, $10,
       $11, $12::jsonb, $13::timestamptz,
       $14::jsonb, $15::timestamptz, $16::timestamptz
     )`,
    [
      String(row._id).toLowerCase(),
      row.offer_id !== undefined ? Number(row.offer_id) : null,
      typeof row.offer_name === 'string' ? row.offer_name : null,
      disabled,
      disabledText,
      typeof row.status === 'string' ? row.status : null,
      row.countries_iso !== undefined
        ? JSON.stringify(row.countries_iso)
        : null,
      typeof row.countries === 'string' ? row.countries : null,
      commissionStore,
      typeof row.tracking_link === 'string' ? row.tracking_link : null,
      brandId,
      row.product_type !== undefined ? JSON.stringify(row.product_type) : null,
      row.datetime_created instanceof Date
        ? asIsoOrNull(row.datetime_created)
        : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      row.createdAt instanceof Date ? asIsoOrNull(row.createdAt) : null,
      row.updatedAt instanceof Date ? asIsoOrNull(row.updatedAt) : null,
    ],
  );
}

async function readStoredRails(pool: Pool, schema: string): Promise<Row[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, rail_id, title, emoji, link, card_variant,
            position, position_kind, position_text,
            enabled, enabled_kind, enabled_text,
            market, market_kind,
            brands, brands_desktop, brands_mobile,
            null_fields, extra, version,
            ${utcCol('created_at')}, ${utcCol('updated_at')}
     FROM "${schema}".landing_rail_configs
     ORDER BY seq ASC NULLS LAST, id ASC`,
  );
  return result.rows.map((row) => {
    const nulls = new Set((row.null_fields as string[] | null) ?? []);
    const out: Row = { _id: row.id, railId: row.rail_id };
    if (row.title !== null) out.title = row.title;
    else if (nulls.has('title')) out.title = null;
    if (row.emoji !== null) out.emoji = row.emoji;
    else if (nulls.has('emoji')) out.emoji = null;
    if (row.link !== null) out.link = row.link;
    else if (nulls.has('link')) out.link = null;
    if (row.card_variant !== null) out.cardVariant = row.card_variant;
    else if (nulls.has('cardVariant')) out.cardVariant = null;
    if (row.position_kind === 'null') out.position = null;
    else if (row.position_kind === 'string') out.position = row.position_text;
    else if (row.position_kind === 'number')
      out.position = Number(row.position);
    if (row.enabled_kind === 'null') out.enabled = null;
    else if (row.enabled_kind === 'string') out.enabled = row.enabled_text;
    else if (row.enabled_kind === 'boolean') out.enabled = row.enabled;
    if (row.market_kind === 'null') out.market = null;
    else if (row.market_kind === 'string') out.market = row.market;
    if (row.brands !== null) out.brands = row.brands;
    if (row.brands_desktop !== null) out.brandsDesktop = row.brands_desktop;
    if (row.brands_mobile !== null) out.brandsMobile = row.brands_mobile;
    if (row.created_at !== null)
      out.createdAt = new Date(String(row.created_at));
    if (row.updated_at !== null)
      out.updatedAt = new Date(String(row.updated_at));
    if (row.version !== null) out.__v = Number(row.version);
    if (
      row.extra !== null &&
      typeof row.extra === 'object' &&
      !Array.isArray(row.extra)
    ) {
      Object.assign(out, row.extra);
    }
    return out;
  });
}

async function readStoredOffers(pool: Pool, schema: string): Promise<Row[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, offer_id, offer_name, disabled, disabled_text, status,
            countries_iso, countries, commission_store, tracking_link,
            brand_id, product_type, ${utcCol('datetime_created')},
            extra, ${utcCol('created_at')}, ${utcCol('updated_at')}
     FROM "${schema}".offers
     ORDER BY seq ASC NULLS LAST, id ASC`,
  );
  return result.rows.map((row) => {
    const out: Row = { _id: row.id };
    if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
    if (row.offer_name !== null) out.offer_name = row.offer_name;
    if (row.disabled !== null) out.disabled = row.disabled;
    else if (row.disabled_text !== null) out.disabled = row.disabled_text;
    if (row.status !== null) out.status = row.status;
    if (row.countries_iso !== null) out.countries_iso = row.countries_iso;
    if (row.countries !== null) out.countries = row.countries;
    if (row.commission_store !== null)
      out.commission_store = Number(row.commission_store);
    if (row.tracking_link !== null) out.tracking_link = row.tracking_link;
    if (row.brand_id !== null) out.brand_id = row.brand_id;
    if (row.product_type !== null) out.product_type = row.product_type;
    if (row.datetime_created !== null) {
      out.datetime_created = new Date(String(row.datetime_created));
    }
    if (row.created_at !== null)
      out.createdAt = new Date(String(row.created_at));
    if (row.updated_at !== null)
      out.updatedAt = new Date(String(row.updated_at));
    if (
      row.extra !== null &&
      typeof row.extra === 'object' &&
      !Array.isArray(row.extra)
    ) {
      Object.assign(out, row.extra);
    }
    return out;
  });
}

function offerAsSchemaRead(row: Row): Row {
  const plain = plainRows([row])[0] as Row;
  const out: Row = {
    is_require_approval: 0,
    tracking_period_mode: 'auto',
    flow_type: 'three_step',
    marketplace_store_offer: false,
    competitor_rates: [],
    extra_point: 1,
    upsize_start_date: null,
    upsize_end_date: null,
    upsize_start_time: null,
    upsize_end_time: null,
    upsize_special_commission: null,
    upsize_max_cap: null,
    source: 'involve',
    partner_availability: 'unknown',
    partner_last_sync_state: 'never',
    affiliate_network_id: null,
    deeplink_store_id: null,
    status: 'approved',
    is_global: false,
    is_platform: false,
    ...plain,
  };
  if (typeof out.commission_store === 'string') {
    const parsed = Number(out.commission_store);
    if (Number.isFinite(parsed)) out.commission_store = parsed;
  }
  if (typeof out.disabled === 'string') {
    if (out.disabled === 'true') out.disabled = true;
    else if (out.disabled === 'false') out.disabled = false;
  }
  return out;
}

describePostgres('PostgresAdminCuratedListsAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('curated');
    brokenSchema = await server.createSchema('curatedbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".landing_rail_configs AS
         SELECT ''::text AS id, ''::text AS rail_id, ''::text AS title,
                ''::text AS emoji, ''::text AS link, ''::text AS card_variant,
                0::double precision AS position, ''::text AS position_kind,
                ''::text AS position_text, false AS enabled, ''::text AS enabled_kind,
                ''::text AS enabled_text, ''::text AS market, ''::text AS market_kind,
                NULL::jsonb AS brands, NULL::jsonb AS brands_desktop,
                NULL::jsonb AS brands_mobile, NULL::text[] AS null_fields,
                NULL::jsonb AS extra, 0::integer AS version, 0::bigint AS seq,
                now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
         SELECT ''::text AS id, 0::bigint AS offer_id, 0::bigint AS merchant_id,
                ''::text AS offer_name, ''::text AS description, ''::text AS preview_url,
                ARRAY[]::text[] AS merchant_domains, ''::text AS shop_now_url,
                false AS allows_deep_linking, 0 AS is_require_approval,
                ''::text AS currency, ''::text AS cap_currency, ''::text AS logo,
                NULL::jsonb AS logo_asset, ''::text AS lookup_value,
                0::numeric AS validation_terms, 0::numeric AS payment_terms,
                ''::text AS tracking_period_mode, ''::text AS tracking_mode,
                ''::text AS confirm_mode, 0::numeric AS tracking_days,
                0::numeric AS confirm_days, ''::text AS flow_type,
                ''::text AS tracking_subtitle, ''::text AS confirm_subtitle,
                now() AS datetime_updated, now() AS datetime_created,
                false AS marketplace_store_offer, ''::text AS categories,
                ''::text AS categories_normalized, ''::text AS countries,
                NULL::jsonb AS countries_iso, NULL::jsonb AS commissions,
                NULL::jsonb AS special_commissions, ''::text AS tracking_link,
                0::bigint AS provider_offer_id, 0::bigint AS provider_merchant_id,
                0::bigint AS manual_policy_reserved_by_offer_id,
                ''::text AS commission_tracking, ''::text AS tracking_type,
                ''::text AS directory_page, ''::text AS logo_desktop,
                ''::text AS logo_mobile, ''::text AS offer_name_display,
                ''::text AS brand_color, ''::text AS banner, NULL::jsonb AS banner_asset,
                ''::text AS logo_circle, false AS disabled, ''::text AS disabled_text,
                0::numeric AS commission_store, ''::text AS fee_mode,
                NULL::jsonb AS competitor_rates, 0::numeric AS max_cap,
                ''::text AS banner_mobile, ''::text AS "type",
                false AS extra_store, 0 AS extra_store_sort, 0::numeric AS extra_point,
                NULL::jsonb AS product_type, false AS all_product_types,
                ''::text AS upsize_start_date, ''::text AS upsize_end_date,
                ''::text AS upsize_start_time, ''::text AS upsize_end_time,
                0::numeric AS upsize_special_commission, 0::numeric AS upsize_max_cap,
                NULL::jsonb AS partner_currency_held, false AS upsize_all_product_types,
                NULL::jsonb AS upsize_product_types, ''::text AS source,
                ''::text AS sync_mode, ''::text AS provider_external_id,
                ''::text AS partner_display_name, ''::text AS partner_description,
                ''::text AS partner_availability, now() AS partner_last_synced_at,
                ''::text AS partner_last_sync_state, ''::text AS partner_last_sync_error,
                ''::text AS partner_hidden_reason, now() AS partner_hidden_at,
                ''::text AS partner_hidden_by_type, ''::text AS partner_hidden_by_id,
                ''::text AS partner_hidden_by_label, false AS partner_hidden_was_live,
                ''::text AS tracking_hop_class, now() AS tracking_hop_probed_at,
                0 AS tracking_hop_status, ''::text AS tracking_hop_host,
                ''::text AS tracking_hop_error, 0::bigint AS tracking_hop_remap_previous_offer_id,
                0::bigint AS tracking_hop_remap_next_offer_id, now() AS tracking_relinked_at,
                0::bigint AS tracking_relink_from_offer_id, 0::bigint AS tracking_relink_to_offer_id,
                ''::text AS tracking_liveness_applied_by_type, ''::text AS tracking_liveness_applied_by_id,
                ''::text AS tracking_liveness_applied_by_label, now() AS tracking_liveness_applied_at,
                ''::text AS tracking_liveness_unhide_override_reason,
                false AS tracking_liveness_skip_auto_hide, false AS cashback_allowed,
                0 AS consecutive_mint_failures, now() AS mint_circuit_last_failure_at,
                now() AS mint_circuit_updated_at, ''::text AS affiliate_network_id,
                ''::text AS deeplink_store_id, ''::text AS status, ''::text AS reviewed_by,
                now() AS reviewed_at, ''::text AS rejection_reason, now() AS ops_alerted_at,
                ''::text AS brand_id, false AS is_global, false AS is_platform,
                ''::text AS default_country, ''::text AS policy_category_id,
                ''::text AS custom_terms, ''::text AS note_to_user, ''::text AS app_deeplink,
                NULL::jsonb AS offer_display_tags, NULL::jsonb AS terms,
                NULL::jsonb AS extra, 0::bigint AS seq,
                now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminCuratedListsPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminCuratedListsAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".landing_rail_configs, "${schema}".offers`,
      );
    },
    store: async (kind: CuratedStore, ...rows: Row[]) => {
      for (const row of rows) {
        if (kind === 'rails') await seedRail(pool, schema, row);
        else await seedOffer(pool, schema, row);
      }
    },
    stored: async (kind: CuratedStore) =>
      kind === 'rails'
        ? readStoredRails(pool, schema)
        : readStoredOffers(pool, schema),
    offerAsRead: offerAsSchemaRead,
    refuseDuplicateTitle: async () => {
      const idx = `test_only_unique_title_${Date.now()}`;
      await pool.query(
        `CREATE UNIQUE INDEX "${idx}" ON "${schema}".landing_rail_configs (title)`,
      );
      return async () => {
        await pool.query(`DROP INDEX IF EXISTS "${schema}"."${idx}"`);
      };
    },
    brokenPort: () => new PostgresAdminCuratedListsAdapter(pool, brokenSchema),
  }));

  it('preserves UTC timestamps under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminCuratedListsAdapter(tzPool, schema);
    await pool.query(`TRUNCATE "${schema}".landing_rail_configs`);

    await tzAdapter.writeLandingRail(
      { by: 'market', market: 'TH' },
      {
        railId: 'tz-rail',
        title: 'TZ Rail',
        emoji: '',
        link: '/tz',
        cardVariant: 'brandLogoBadge',
        position: 1,
        enabled: true,
        brands: [],
        brandsDesktop: [],
        brandsMobile: [],
      },
    );
    const [read] = await tzAdapter.landingRails({ by: 'market', market: 'TH' });
    const [storedRow] = await readStoredRails(pool, schema);
    expect(read.createdAt).toBeInstanceOf(Date);
    expect((read.createdAt as Date).toISOString()).toBe(
      (storedRow.createdAt as Date).toISOString(),
    );
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminCuratedListsAdapter(
          {} as PgPoolConnection,
          'Bad-Schema',
        ),
    ).toThrow(/schema/);
  });

  it('maps SQLSTATE helpers consistently', () => {
    expect(sqlStateOf({ code: '23505' })).toBe('23505');
  });
});
