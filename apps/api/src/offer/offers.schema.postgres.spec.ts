import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from '../data-access/postgres/money-core.testing';

/**
 * #6412 Part 5a: the `offers` table, DDL only. Every assertion is a stored
 * row, a SQLSTATE, or a constraint name. A refused insert leaves the rows
 * already stored, so an empty answer cannot pass.
 *
 * Times are read with `to_char(... AT TIME ZONE 'UTC')`, never as a Date.
 * The file runs once with TZ=Asia/Bangkok and once with TZ=UTC.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offers schema] skipped: ${skipReason}`);
}

const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** Column order is the table's order. `__v` is the named exclusion. */
const COLUMNS = [
  'id',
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
  'created_at',
  'updated_at',
  'seq',
  'terms',
  'extra',
  'disabled_text',
  'version',
  'stored_null_keys',
  'countries_raw',
  'offer_id_raw',
  'provider_offer_id_kind',
  'provider_offer_id_raw',
  'provider_merchant_id_kind',
  'provider_merchant_id_raw',
  'countries_kind',
  'offer_id_kind',
  'max_cap_kind',
  'max_cap_raw',
  'commission_store_kind',
  'commission_store_raw',
  'upsize_max_cap_kind',
  'upsize_max_cap_raw',
  'source_kind',
  'brand_id_kind',
  'brand_id_raw',
  'validation_terms_kind',
  'validation_terms_raw',
  'payment_terms_kind',
  'payment_terms_raw',
  'upsize_special_commission_kind',
  'upsize_special_commission_raw',
  'upsize_max_cap_is_null',
] as const;

type Column = (typeof COLUMNS)[number];

const TIME_COLUMNS: readonly Column[] = [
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
  'created_at',
  'updated_at',
];

const BIGINT_COLUMNS = new Set<Column>([
  'offer_id',
  'merchant_id',
  'provider_offer_id',
  'provider_merchant_id',
  'manual_policy_reserved_by_offer_id',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
  'seq',
]);

const DECIMAL_COLUMNS = new Set<Column>([
  'commission_store',
  'max_cap',
  'upsize_special_commission',
  'upsize_max_cap',
  'extra_point',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
]);

const JSONB_COLUMNS = new Set<Column>([
  'logo_asset',
  'banner_asset',
  'countries_iso',
  'commissions',
  'special_commissions',
  'product_type',
  'upsize_product_types',
  'competitor_rates',
  'partner_currency_held',
  'offer_display_tags',
  'terms',
  'extra',
  'countries_raw',
  'offer_id_raw',
  'provider_offer_id_raw',
  'provider_merchant_id_raw',
]);

const EXPLICIT_C: readonly Column[] = [
  'id',
  'brand_id',
  'source',
  'provider_external_id',
  'offer_name',
  'offer_name_display',
  'countries',
  'categories_normalized',
  'policy_category_id',
  'cap_currency',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'flow_type',
  'fee_mode',
  'sync_mode',
  'partner_availability',
  'partner_last_sync_state',
  'partner_hidden_reason',
  'partner_hidden_by_type',
  'tracking_hop_class',
  'tracking_liveness_applied_by_type',
  'status',
  'disabled_text',
  'stored_null_keys',
  'provider_offer_id_kind',
  'provider_merchant_id_kind',
  'countries_kind',
  'offer_id_kind',
  'max_cap_kind',
  'commission_store_kind',
  'upsize_max_cap_kind',
  'source_kind',
  'brand_id_kind',
  'validation_terms_kind',
  'payment_terms_kind',
  'upsize_special_commission_kind',
];

const ENUMS: ReadonlyArray<{
  column: Column;
  constraint: string;
  bad: string;
}> = [
  {
    column: 'confirm_mode',
    constraint: 'offers_confirm_mode_check',
    bad: 'Auto',
  },
  {
    column: 'flow_type',
    constraint: 'offers_flow_type_check',
    bad: 'one_step',
  },
  { column: 'sync_mode', constraint: 'offers_sync_mode_check', bad: 'Manual' },
  {
    column: 'partner_availability',
    constraint: 'offers_partner_availability_check',
    bad: 'Available',
  },
  {
    column: 'partner_hidden_by_type',
    constraint: 'offers_partner_hidden_by_type_check',
    bad: 'Admin',
  },
  {
    column: 'tracking_liveness_applied_by_type',
    constraint: 'offers_tracking_liveness_applied_by_type_check',
    bad: 'Admin',
  },
];

/** Every value a closed CHECK allows. Dropping one fails the stored-row read. */
const ACCEPTED: ReadonlyArray<{ column: Column; value: string }> = [
  { column: 'confirm_mode', value: 'auto' },
  { column: 'confirm_mode', value: 'manual' },
  { column: 'flow_type', value: 'three_step' },
  { column: 'flow_type', value: 'two_step' },
  { column: 'sync_mode', value: 'manual' },
  { column: 'sync_mode', value: 'managed' },
  { column: 'partner_availability', value: 'unknown' },
  { column: 'partner_availability', value: 'available' },
  { column: 'partner_availability', value: 'unavailable' },
  { column: 'partner_hidden_by_type', value: 'admin' },
  { column: 'partner_hidden_by_type', value: 'system' },
  { column: 'tracking_liveness_applied_by_type', value: 'admin' },
  { column: 'tracking_liveness_applied_by_type', value: 'system' },
];

const COLUMN_TYPES: Record<Column, string> = {
  id: 'text',
  offer_id: 'bigint',
  merchant_id: 'bigint',
  offer_name: 'text',
  description: 'text',
  preview_url: 'text',
  merchant_domains: 'text[]',
  shop_now_url: 'text',
  allows_deep_linking: 'boolean',
  is_require_approval: 'integer',
  currency: 'text',
  cap_currency: 'text',
  logo: 'text',
  logo_asset: 'jsonb',
  lookup_value: 'text',
  validation_terms: 'exact_decimal',
  payment_terms: 'exact_decimal',
  tracking_period_mode: 'text',
  tracking_mode: 'text',
  confirm_mode: 'text',
  tracking_days: 'exact_decimal',
  confirm_days: 'exact_decimal',
  flow_type: 'text',
  tracking_subtitle: 'text',
  confirm_subtitle: 'text',
  datetime_updated: 'timestamp with time zone',
  datetime_created: 'timestamp with time zone',
  marketplace_store_offer: 'boolean',
  categories: 'text',
  categories_normalized: 'text',
  countries: 'text',
  countries_iso: 'jsonb',
  commissions: 'jsonb',
  special_commissions: 'jsonb',
  tracking_link: 'text',
  provider_offer_id: 'bigint',
  provider_merchant_id: 'bigint',
  manual_policy_reserved_by_offer_id: 'bigint',
  commission_tracking: 'text',
  tracking_type: 'text',
  directory_page: 'text',
  logo_desktop: 'text',
  logo_mobile: 'text',
  offer_name_display: 'text',
  brand_color: 'text',
  banner: 'text',
  banner_asset: 'jsonb',
  logo_circle: 'text',
  disabled: 'boolean',
  commission_store: 'exact_decimal',
  fee_mode: 'text',
  competitor_rates: 'jsonb',
  max_cap: 'exact_decimal',
  banner_mobile: 'text',
  type: 'text',
  extra_store: 'boolean',
  extra_store_sort: 'integer',
  extra_point: 'exact_decimal',
  product_type: 'jsonb',
  all_product_types: 'boolean',
  upsize_start_date: 'text',
  upsize_end_date: 'text',
  upsize_start_time: 'text',
  upsize_end_time: 'text',
  upsize_special_commission: 'exact_decimal',
  upsize_max_cap: 'exact_decimal',
  partner_currency_held: 'jsonb',
  upsize_all_product_types: 'boolean',
  upsize_product_types: 'jsonb',
  source: 'text',
  sync_mode: 'text',
  provider_external_id: 'text',
  partner_display_name: 'text',
  partner_description: 'text',
  partner_availability: 'text',
  partner_last_synced_at: 'timestamp with time zone',
  partner_last_sync_state: 'text',
  partner_last_sync_error: 'text',
  partner_hidden_reason: 'text',
  partner_hidden_at: 'timestamp with time zone',
  partner_hidden_by_type: 'text',
  partner_hidden_by_id: 'text',
  partner_hidden_by_label: 'text',
  partner_hidden_was_live: 'boolean',
  tracking_hop_class: 'text',
  tracking_hop_probed_at: 'timestamp with time zone',
  tracking_hop_status: 'integer',
  tracking_hop_host: 'text',
  tracking_hop_error: 'text',
  tracking_hop_remap_previous_offer_id: 'bigint',
  tracking_hop_remap_next_offer_id: 'bigint',
  tracking_relinked_at: 'timestamp with time zone',
  tracking_relink_from_offer_id: 'bigint',
  tracking_relink_to_offer_id: 'bigint',
  tracking_liveness_applied_by_type: 'text',
  tracking_liveness_applied_by_id: 'text',
  tracking_liveness_applied_by_label: 'text',
  tracking_liveness_applied_at: 'timestamp with time zone',
  tracking_liveness_unhide_override_reason: 'text',
  tracking_liveness_skip_auto_hide: 'boolean',
  cashback_allowed: 'boolean',
  consecutive_mint_failures: 'integer',
  mint_circuit_last_failure_at: 'timestamp with time zone',
  mint_circuit_updated_at: 'timestamp with time zone',
  affiliate_network_id: 'text',
  deeplink_store_id: 'text',
  status: 'text',
  reviewed_by: 'text',
  reviewed_at: 'timestamp with time zone',
  rejection_reason: 'text',
  ops_alerted_at: 'timestamp with time zone',
  brand_id: 'text',
  is_global: 'boolean',
  is_platform: 'boolean',
  default_country: 'text',
  policy_category_id: 'text',
  custom_terms: 'text',
  note_to_user: 'text',
  app_deeplink: 'text',
  offer_display_tags: 'jsonb',
  created_at: 'timestamp with time zone',
  updated_at: 'timestamp with time zone',
  seq: 'bigint',
  terms: 'jsonb',
  extra: 'jsonb',
  disabled_text: 'text',
  version: 'integer',
  stored_null_keys: 'text[]',
  countries_raw: 'jsonb',
  offer_id_raw: 'jsonb',
  provider_offer_id_kind: 'text',
  provider_offer_id_raw: 'jsonb',
  provider_merchant_id_kind: 'text',
  provider_merchant_id_raw: 'jsonb',
  countries_kind: 'text',
  offer_id_kind: 'text',
  max_cap_kind: 'text',
  max_cap_raw: 'jsonb',
  commission_store_kind: 'text',
  commission_store_raw: 'jsonb',
  upsize_max_cap_kind: 'text',
  upsize_max_cap_raw: 'jsonb',
  source_kind: 'text',
  brand_id_kind: 'text',
  brand_id_raw: 'jsonb',
  validation_terms_kind: 'text',
  validation_terms_raw: 'jsonb',
  payment_terms_kind: 'text',
  payment_terms_raw: 'jsonb',
  upsize_special_commission_kind: 'text',
  upsize_special_commission_raw: 'jsonb',
  upsize_max_cap_is_null: 'boolean',
};

const LENGTHS: ReadonlyArray<{
  column: Column;
  constraint: string;
  max: number;
}> = [
  {
    column: 'partner_last_sync_error',
    constraint: 'offers_partner_last_sync_error_len',
    max: 1000,
  },
  {
    column: 'partner_hidden_by_id',
    constraint: 'offers_partner_hidden_by_id_len',
    max: 128,
  },
  {
    column: 'partner_hidden_by_label',
    constraint: 'offers_partner_hidden_by_label_len',
    max: 320,
  },
  {
    column: 'tracking_hop_error',
    constraint: 'offers_tracking_hop_error_len',
    max: 200,
  },
  {
    column: 'tracking_liveness_applied_by_id',
    constraint: 'offers_tracking_liveness_applied_by_id_len',
    max: 128,
  },
];

const TIME_SET = new Set<string>(TIME_COLUMNS);

function instant(ms: number): string {
  return `2026-08-15T17:04:05.${String(ms).padStart(3, '0')}Z`;
}

/** One inserted id, every other column null, including Mongoose defaults. */
function bareRow(id: string): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const column of COLUMNS) row[column] = null;
  row.id = id;
  return row;
}

function selectList(): string {
  return COLUMNS.map((column) => {
    if (TIME_SET.has(column)) {
      return `to_char("${column}" AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS "${column}"`;
    }
    if (BIGINT_COLUMNS.has(column) || DECIMAL_COLUMNS.has(column)) {
      return `"${column}"::text AS "${column}"`;
    }
    return `"${column}"`;
  }).join(', ');
}

describeLive('the offers table (#6412 Part 5a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let serial = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('offers');
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  function nextId(): string {
    serial += 1;
    return `64f0a${serial.toString(16).padStart(19, '0')}`;
  }

  async function count(): Promise<number> {
    const result = await pool.query(
      `SELECT count(*)::int AS n FROM "${schema}".offers`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  async function insert(row: Record<string, unknown>): Promise<void> {
    const columns = Object.keys(row);
    const values = columns.map((column) => {
      const value = row[column];
      if (
        value !== null &&
        value !== undefined &&
        JSONB_COLUMNS.has(column as Column)
      ) {
        return JSON.stringify(value);
      }
      return value;
    });
    const placeholders = columns.map((column, index) => {
      if (TIME_SET.has(column)) return `$${index + 1}::timestamptz`;
      if (JSONB_COLUMNS.has(column as Column)) return `$${index + 1}::jsonb`;
      return `$${index + 1}`;
    });
    await pool.query(
      `INSERT INTO "${schema}".offers (${columns
        .map((column) => `"${column}"`)
        .join(', ')}) VALUES (${placeholders.join(', ')})`,
      values,
    );
  }

  async function stored(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    const result = await pool.query(
      `SELECT ${selectList()} FROM "${schema}".offers WHERE id = ANY($1::text[]) ORDER BY id`,
      [ids],
    );
    return result.rows as Record<string, unknown>[];
  }

  /** A valid row. Overrides replace the base, including an explicit null. */
  function row(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    serial += 1;
    return {
      id: `64f0a${serial.toString(16).padStart(19, '0')}`,
      offer_name: `name-${serial}`,
      offer_id: 1000 + serial,
      source: 'manual',
      ...overrides,
    };
  }

  it('builds exactly these columns, in this order, and no __v', async () => {
    const result = await pool.query(
      `SELECT a.attname AS name
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'offers'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [schema],
    );
    expect(
      (result.rows as Array<{ name: string }>).map((item) => item.name),
    ).toEqual([...COLUMNS]);
  });

  it('builds the primary key and the three unique keys, and no other index', async () => {
    const result = await pool.query(
      `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'offers'
        ORDER BY c.relname`,
      [schema],
    );
    const defs = new Map(
      (result.rows as Array<{ name: string; def: string }>).map((item) => [
        item.name,
        item.def,
      ]),
    );
    expect([...defs.keys()].sort()).toEqual([
      'categories_normalized_1',
      // 0061: the brand shop and market catalog lookups.
      'idx_offers_brand_disabled',
      'idx_offers_country_disabled',
      'manual_offer_provider_identity_unique_v1',
      'offer_source_provider_external_identity_unique',
      'offers_pkey',
      'policy_category_id_1',
      'source_1_offer_id_1',
    ]);
    expect(defs.get('idx_offers_brand_disabled')).toContain(
      '(brand_id, disabled) WHERE (brand_id IS NOT NULL)',
    );
    expect(defs.get('idx_offers_country_disabled')).toContain(
      '(default_country, disabled) WHERE (default_country IS NOT NULL)',
    );
    expect(defs.get('source_1_offer_id_1')).toContain('NULLS NOT DISTINCT');
    expect(defs.get('source_1_offer_id_1')).not.toContain('WHERE');
    expect(
      defs.get('offer_source_provider_external_identity_unique'),
    ).toContain('NULLS NOT DISTINCT');
    expect(
      defs.get('offer_source_provider_external_identity_unique'),
    ).toContain('WHERE (provider_external_id IS NOT NULL)');
    const manual = defs.get('manual_offer_provider_identity_unique_v1') ?? '';
    expect(manual).toContain(
      '(source, provider_offer_id, provider_merchant_id)',
    );
    expect(manual).toContain("source = 'manual'::text");
    expect(manual).toContain('provider_offer_id IS NOT NULL');
    expect(manual).toContain('provider_merchant_id IS NOT NULL');
  });

  it('has no foreign key', async () => {
    const result = await pool.query(
      `SELECT c.conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'offers' AND c.contype = 'f'`,
      [schema],
    );
    expect(result.rows).toEqual([]);
  });

  it('puts COLLATE C on the exact-text keys and the enum columns, not the database default', async () => {
    const result = await pool.query(
      `SELECT a.attname AS name, co.collname AS collation,
              (a.attcollation <> ty.typcollation) AS explicit
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1 AND t.relname = 'offers'
          AND a.attname = ANY($2::text[])
        ORDER BY a.attname`,
      [schema, [...EXPLICIT_C]],
    );
    expect(result.rows).toEqual(
      [...EXPLICIT_C]
        .map((name) => ({ name, collation: 'C', explicit: true }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );
  });

  it('gives no timestamptz column DEFAULT now(), and lists each of them', async () => {
    const times = await pool.query(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'offers'
          AND data_type = 'timestamp with time zone'
        ORDER BY column_name`,
      [schema],
    );
    expect(
      (times.rows as Array<{ column_name: string }>).map(
        (item) => item.column_name,
      ),
    ).toEqual([...TIME_COLUMNS].sort());
    const defaults = await pool.query(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'offers'
          AND data_type = 'timestamp with time zone'
          AND column_default IS NOT NULL`,
      [schema],
    );
    expect(defaults.rows).toEqual([]);
  });

  it('pins each column name, type, nullability, collation and absence of defaults', async () => {
    const result = await pool.query(
      `SELECT a.attname AS column,
              CASE WHEN ty.typtype = 'd' AND ty.typnamespace = n.oid
                   THEN ty.typname::text
                   ELSE format_type(a.atttypid, a.atttypmod) END AS type,
              a.attnotnull AS notnull,
              CASE WHEN a.attcollation <> 0 AND a.attcollation <> ty.typcollation
                   THEN co.collname ELSE '' END AS collation,
              pg_get_expr(d.adbin, d.adrelid) AS default
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND t.relname = 'offers'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attname`,
      [schema],
    );
    const explicit = new Set<string>(EXPLICIT_C);
    expect(result.rows).toEqual(
      [...COLUMNS]
        .map((column) => ({
          column,
          type: COLUMN_TYPES[column],
          notnull: column === 'id',
          collation: explicit.has(column) ? 'C' : '',
          default: null,
        }))
        .sort((a, b) => a.column.localeCompare(b.column)),
    );
  });

  it('stores omitted fields and explicit nulls as null, leaving defaults to the API', async () => {
    const bareId = nextId();
    const before = await count();
    await insert({ id: bareId });
    expect(await count()).toBe(before + 1);
    const [bare] = await stored([bareId]);
    expect(bare).toEqual({ ...bareRow(bareId), seq: expect.any(String) });

    const cleared = row({
      source: null,
      status: null,
      partner_availability: null,
      partner_last_sync_state: null,
      flow_type: null,
      tracking_period_mode: null,
      extra_point: null,
      is_global: null,
      is_platform: null,
      competitor_rates: null,
      is_require_approval: null,
      marketplace_store_offer: null,
      merchant_domains: null,
      countries_iso: null,
      commissions: null,
      special_commissions: null,
      product_type: null,
    });
    await insert(cleared);
    const [explicit] = await stored([String(cleared.id)]);
    expect(explicit).toMatchObject({
      source: null,
      status: null,
      partner_availability: null,
      partner_last_sync_state: null,
      flow_type: null,
      tracking_period_mode: null,
      extra_point: null,
      is_global: null,
      is_platform: null,
      competitor_rates: null,
      is_require_approval: null,
      marketplace_store_offer: null,
      merchant_domains: null,
      countries_iso: null,
      commissions: null,
      special_commissions: null,
      product_type: null,
    });
    expect(await count()).toBe(before + 2);
  });

  it('reads one row with every column set to a distinguishing value', async () => {
    const logoAsset = {
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: 'logo-owner',
      owner_attempt_token: 'logo-attempt',
      url: 'https://cdn.example/logo.png',
      bucket: 'logo-bucket',
      object_key: 'logos/one.png',
      sha256: 'a'.repeat(64),
      original_name: 'logo.png',
      content_type: 'image/png',
      uploaded_at: '2026-08-01T01:02:03.004Z',
      width: 120,
      height: 80,
      size_bytes: 4096,
    };
    const bannerAsset = {
      provider: 'legacy-unverified',
      ownership: 'legacy-unverified',
      owner_key: 'banner-owner',
      owner_attempt_token: 'banner-attempt',
      url: 'https://cdn.example/banner.png',
      bucket: 'banner-bucket',
      object_key: 'banners/one.png',
      sha256: 'b'.repeat(64),
      original_name: 'banner.png',
      content_type: 'image/jpeg',
      uploaded_at: '2026-08-02T04:05:06.007Z',
      width: 1200,
      height: 400,
      size_bytes: 8192,
    };
    const full = row({
      offer_id: 501,
      merchant_id: 502,
      offer_name: 'distinguishing-name',
      description: 'distinguishing-description',
      preview_url: 'https://shop.example/preview',
      merchant_domains: ['delta.example', 'epsilon.example'],
      shop_now_url: 'https://shop.example/now',
      allows_deep_linking: true,
      is_require_approval: 2,
      currency: 'XYZ',
      cap_currency: 'USD',
      logo: 'logo-token',
      logo_asset: logoAsset,
      lookup_value: 'lookup-token',
      validation_terms: '11',
      payment_terms: '12',
      tracking_period_mode: 'manual',
      tracking_mode: 'manual',
      confirm_mode: 'manual',
      tracking_days: '13',
      confirm_days: '14',
      flow_type: 'two_step',
      tracking_subtitle: 'tracking-subtitle',
      confirm_subtitle: 'confirm-subtitle',
      datetime_updated: instant(1),
      datetime_created: instant(2),
      marketplace_store_offer: true,
      categories: 'categories-token',
      categories_normalized: 'categories-normalized-token',
      countries: 'countries-token',
      countries_iso: ['TH', 'SG'],
      commissions: [{ name: 'commission-row', rate: '1.5%' }],
      special_commissions: [{ kind: 'special-row' }],
      tracking_link: 'https://track.example/one',
      provider_offer_id: 21,
      provider_merchant_id: 22,
      manual_policy_reserved_by_offer_id: 23,
      commission_tracking: 'commission-tracking',
      tracking_type: 'tracking-type',
      directory_page: 'directory-page',
      logo_desktop: 'logo-desktop',
      logo_mobile: 'logo-mobile',
      offer_name_display: 'display-name',
      brand_color: '#112233',
      banner: 'banner-token',
      banner_asset: bannerAsset,
      logo_circle: 'logo-circle',
      disabled: true,
      commission_store: '1.11',
      fee_mode: 'manual',
      competitor_rates: [
        {
          platform: 'shopback',
          net_rate_percent: 2.5,
          as_of: '2026-04-01',
          caveat: 'in_app_only',
        },
      ],
      max_cap: '2.22',
      banner_mobile: 'banner-mobile',
      type: 'new',
      extra_store: true,
      extra_store_sort: 15,
      extra_point: '16.5',
      product_type: [{ line: 'product-line' }],
      all_product_types: true,
      upsize_start_date: '2026-05-01',
      upsize_end_date: '2026-05-31',
      upsize_start_time: '09:15',
      upsize_end_time: '18:45',
      upsize_special_commission: '3.33',
      upsize_max_cap: '4.44',
      partner_currency_held: {
        currency: 'USD',
        kept: 'THB',
        since: '2026-06-01T03:04:05.006Z',
      },
      upsize_all_product_types: false,
      upsize_product_types: [{ line: 'upsize-line' }],
      source: 'impact',
      sync_mode: 'managed',
      provider_external_id: 'external-identity-one',
      partner_display_name: 'Partner Display',
      partner_description: 'Partner description',
      partner_availability: 'available',
      partner_last_synced_at: instant(3),
      partner_last_sync_state: 'succeeded',
      partner_last_sync_error: 'sync-error',
      partner_hidden_reason: 'link_paused',
      partner_hidden_at: instant(4),
      partner_hidden_by_type: 'admin',
      partner_hidden_by_id: 'hidden-by-id',
      partner_hidden_by_label: 'Hidden By',
      partner_hidden_was_live: true,
      tracking_hop_class: 'paused_interstitial',
      tracking_hop_probed_at: instant(5),
      tracking_hop_status: 17,
      tracking_hop_host: 'hop.example',
      tracking_hop_error: 'hop-error',
      tracking_hop_remap_previous_offer_id: 24,
      tracking_hop_remap_next_offer_id: 25,
      tracking_relinked_at: instant(6),
      tracking_relink_from_offer_id: 26,
      tracking_relink_to_offer_id: 27,
      tracking_liveness_applied_by_type: 'system',
      tracking_liveness_applied_by_id: 'liveness-id',
      tracking_liveness_applied_by_label: 'Liveness',
      tracking_liveness_applied_at: instant(7),
      tracking_liveness_unhide_override_reason: 'override-reason',
      tracking_liveness_skip_auto_hide: false,
      cashback_allowed: true,
      consecutive_mint_failures: 18,
      mint_circuit_last_failure_at: instant(8),
      mint_circuit_updated_at: instant(9),
      affiliate_network_id: 'involve_asia',
      deeplink_store_id: 'shopee_cps',
      status: 'pending_review',
      reviewed_by: 'reviewer-1',
      reviewed_at: instant(10),
      rejection_reason: 'rejection-reason',
      ops_alerted_at: instant(11),
      brand_id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
      is_global: true,
      is_platform: true,
      default_country: 'TH',
      policy_category_id: 'policy-category',
      custom_terms: 'custom-terms',
      note_to_user: 'note-to-user',
      app_deeplink: 'gogocash://shop/one',
      offer_display_tags: {
        brand_category_enabled: true,
        brand_category_label: 'Fashion',
        extra_cashback_tag: false,
        grab_coupon_tag: true,
        expire_in_days_enabled: true,
        expire_in_days: 6,
      },
      created_at: instant(12),
      updated_at: instant(13),
      terms: { title: 'Terms' },
      extra: { note: 'legacy' },
      disabled_text: 'off',
      version: 1,
      stored_null_keys: ['max_cap'],
      countries_raw: ['Thailand'],
      offer_id_raw: { legacy: '501' },
      provider_offer_id_kind: 'string',
      provider_offer_id_raw: { raw: '21' },
      provider_merchant_id_kind: 'string',
      provider_merchant_id_raw: { raw: '22' },
      countries_kind: 'array',
      offer_id_kind: 'number',
      max_cap_kind: 'number',
      max_cap_raw: { raw: '50' },
      commission_store_kind: 'number',
      commission_store_raw: { raw: '5' },
      upsize_max_cap_kind: 'number',
      upsize_max_cap_raw: { raw: '100' },
      source_kind: 'string',
      brand_id_kind: 'objectid',
      brand_id_raw: { raw: 'shop-brand' },
      validation_terms_kind: 'number',
      validation_terms_raw: { raw: 'Valid orders' },
      payment_terms_kind: 'number',
      payment_terms_raw: { raw: 'Monthly' },
      upsize_special_commission_kind: 'number',
      upsize_special_commission_raw: { raw: '10%' },
      upsize_max_cap_is_null: true,
    });
    expect(Object.keys(full).sort()).toEqual(
      COLUMNS.filter((column) => column !== 'seq').sort(),
    );
    const before = await count();
    await insert(full);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(full.id)]);
    expect(storedRow).toEqual({
      ...full,
      seq: expect.any(String),
      offer_id: '501',
      merchant_id: '502',
      provider_offer_id: '21',
      provider_merchant_id: '22',
      manual_policy_reserved_by_offer_id: '23',
      tracking_hop_remap_previous_offer_id: '24',
      tracking_hop_remap_next_offer_id: '25',
      tracking_relink_from_offer_id: '26',
      tracking_relink_to_offer_id: '27',
    });
  });

  it('stores cashback_allowed as true, false, and null', async () => {
    const yes = row({ cashback_allowed: true, offer_id: 6101 });
    const no = row({ cashback_allowed: false, offer_id: 6102 });
    const unanswered = row({ cashback_allowed: null, offer_id: 6103 });
    const before = await count();
    await insert(yes);
    await insert(no);
    await insert(unanswered);
    expect(await count()).toBe(before + 3);
    const rows = await stored([
      String(yes.id),
      String(no.id),
      String(unanswered.id),
    ]);
    expect(rows.map((item) => item.cashback_allowed)).toEqual([
      true,
      false,
      null,
    ]);
  });

  it('stores a null offer_name and keeps the named decoy', async () => {
    const decoy = row({ offer_name: 'kept-name', offer_id: 6201 });
    const namelessId = nextId();
    const before = await count();
    await insert(decoy);
    await insert({
      id: namelessId,
      offer_name: null,
      offer_id: 6202,
      source: 'manual',
    });
    expect(await count()).toBe(before + 2);
    const rows = await stored([String(decoy.id), namelessId]);
    expect(rows.map((item) => [item.offer_name, item.offer_id])).toEqual([
      ['kept-name', '6201'],
      [null, '6202'],
    ]);
  });

  it('stores an empty offer_name, which mongoose required would refuse', async () => {
    const kept = row({ offer_name: '', offer_id: 6203 });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.offer_name).toBe('');
  });

  it('refuses a duplicate (source, offer_id), including two null sources, with source_1_offer_id_1 (23505)', async () => {
    const first = row({
      source: 'involve',
      offer_id: 6301,
      offer_name: 'first',
    });
    const otherSource = row({
      source: 'optimise',
      offer_id: 6301,
      offer_name: 'other-source',
    });
    const nullSource = row({
      source: null,
      offer_id: 6302,
      offer_name: 'null-source',
    });
    const before = await count();
    await insert(first);
    await insert(otherSource);
    await insert(nullSource);
    await expect(
      insert(row({ source: 'involve', offer_id: 6301, offer_name: 'dup' })),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'source_1_offer_id_1',
    });
    await expect(
      insert(row({ source: null, offer_id: 6302, offer_name: 'dup-null' })),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'source_1_offer_id_1',
    });
    expect(await count()).toBe(before + 3);
    const rows = await stored([
      String(first.id),
      String(otherSource.id),
      String(nullSource.id),
    ]);
    expect(
      rows.map((item) => [item.offer_name, item.source, item.offer_id]),
    ).toEqual([
      ['first', 'involve', '6301'],
      ['other-source', 'optimise', '6301'],
      ['null-source', null, '6302'],
    ]);
  });

  it('keeps two null provider_external_id rows and refuses a repeated string with offer_source_provider_external_identity_unique (23505)', async () => {
    const firstNull = row({
      source: 'accesstrade',
      provider_external_id: null,
      offer_name: 'null-ext-1',
    });
    const secondNull = row({
      source: 'accesstrade',
      provider_external_id: null,
      offer_name: 'null-ext-2',
    });
    const involveCase = row({
      source: 'accesstrade',
      provider_external_id: 'Involve',
      offer_name: 'case-upper',
    });
    const involveLower = row({
      source: 'accesstrade',
      provider_external_id: 'involve',
      offer_name: 'case-lower',
    });
    const prefix = row({
      source: 'accesstrade',
      provider_external_id: 'ab',
      offer_name: 'prefix-short',
    });
    const longer = row({
      source: 'accesstrade',
      provider_external_id: 'abc',
      offer_name: 'prefix-long',
    });
    const otherSource = row({
      source: 'impact',
      provider_external_id: 'involve',
      offer_name: 'other-source-ext',
    });
    const emptyExt = row({
      source: 'accesstrade',
      provider_external_id: '',
      offer_name: 'empty-ext',
    });
    const before = await count();
    for (const item of [
      firstNull,
      secondNull,
      involveCase,
      involveLower,
      prefix,
      longer,
      otherSource,
      emptyExt,
    ]) {
      await insert(item);
    }
    await expect(
      insert(
        row({
          source: 'accesstrade',
          provider_external_id: 'involve',
          offer_name: 'dup-ext',
        }),
      ),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'offer_source_provider_external_identity_unique',
    });
    await expect(
      insert(
        row({
          source: 'accesstrade',
          provider_external_id: '',
          offer_name: 'empty-ext-again',
        }),
      ),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'offer_source_provider_external_identity_unique',
    });
    expect(await count()).toBe(before + 8);
    const rows = await stored([
      String(firstNull.id),
      String(secondNull.id),
      String(involveCase.id),
      String(involveLower.id),
      String(prefix.id),
      String(longer.id),
      String(otherSource.id),
      String(emptyExt.id),
    ]);
    expect(
      rows.map((item) => [
        item.offer_name,
        item.source,
        item.provider_external_id,
      ]),
    ).toEqual([
      ['null-ext-1', 'accesstrade', null],
      ['null-ext-2', 'accesstrade', null],
      ['case-upper', 'accesstrade', 'Involve'],
      ['case-lower', 'accesstrade', 'involve'],
      ['prefix-short', 'accesstrade', 'ab'],
      ['prefix-long', 'accesstrade', 'abc'],
      ['other-source-ext', 'impact', 'involve'],
      ['empty-ext', 'accesstrade', ''],
    ]);
  });

  it('stores untrimmed provider_external_id, partner_display_name, and partner_description', async () => {
    const kept = row({
      provider_external_id: '  ext  ',
      partner_display_name: '  Name  ',
      partner_description: '  desc  ',
      offer_name: 'untrimmed',
    });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.provider_external_id).toBe('  ext  ');
    expect(storedRow.partner_display_name).toBe('  Name  ');
    expect(storedRow.partner_description).toBe('  desc  ');
  });

  it('refuses an id that is not 24 lowercase hex, and a non-hex brand_id, and keeps a null brand_id', async () => {
    const decoy = row({
      brand_id: null,
      offer_name: 'no-brand',
      offer_id: 6401,
    });
    const before = await count();
    await insert(decoy);
    await expect(
      insert(row({ id: 'not-an-objectid', offer_id: 6402 })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_id_objectid',
    });
    await expect(
      insert(row({ id: '64F0A00000000000000000AA', offer_id: 6403 })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_id_objectid',
    });
    await expect(
      insert(
        row({ brand_id: 'brand-1', offer_id: 6404, offer_name: 'bad-brand' }),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_brand_id_objectid',
    });
    expect(await count()).toBe(before + 1);
    const [kept] = await stored([String(decoy.id)]);
    expect(kept.brand_id).toBeNull();
    expect(kept.offer_name).toBe('no-brand');
  });

  it.each(ENUMS)(
    'refuses $column value $bad with $constraint (23514) and keeps the decoy',
    async ({ column, constraint, bad }) => {
      const decoy = row();
      const before = await count();
      await insert(decoy);
      await expect(insert(row({ [column]: bad }))).rejects.toMatchObject({
        code: '23514',
        constraint,
      });
      expect(await count()).toBe(before + 1);
      const [kept] = await stored([String(decoy.id)]);
      expect(kept.offer_name).toBe(decoy.offer_name);
    },
  );

  it.each(LENGTHS)(
    'stores $max characters of $column and refuses one more with $constraint (23514)',
    async ({ column, constraint, max }) => {
      const atLimit = 'ก'.repeat(max);
      const kept = row({ [column]: atLimit });
      const before = await count();
      await insert(kept);
      expect(await count()).toBe(before + 1);
      const [storedRow] = await stored([String(kept.id)]);
      expect(storedRow[column]).toBe(atLimit);
      await expect(
        insert(row({ [column]: `${atLimit}y` })),
      ).rejects.toMatchObject({ code: '23514', constraint });
      expect(await count()).toBe(before + 1);
      const [still] = await stored([String(kept.id)]);
      expect(still[column]).toBe(atLimit);
    },
  );

  it.each(ACCEPTED)(
    'stores $column value $value',
    async ({ column, value }) => {
      const kept = row({ [column]: value });
      const before = await count();
      await insert(kept);
      expect(await count()).toBe(before + 1);
      const [storedRow] = await stored([String(kept.id)]);
      expect(storedRow[column]).toBe(value);
    },
  );

  it('stores legacy source, status, fee_mode and cap_currency values the closed lists do not name', async () => {
    const kept = row({
      source: 'sponsor',
      status: 'live',
      fee_mode: 'partner',
      cap_currency: 'EUR',
      offer_name: 'legacy-values',
      offer_id: 7101,
    });
    const active = row({
      status: 'active',
      offer_name: 'status-active',
      offer_id: 7102,
    });
    const before = await count();
    await insert(kept);
    await insert(active);
    expect(await count()).toBe(before + 2);
    const rows = await stored([String(kept.id), String(active.id)]);
    expect(rows.map((item) => item.source)).toEqual(['sponsor', 'manual']);
    expect(rows.map((item) => item.status)).toEqual(['live', 'active']);
    expect(rows[0].fee_mode).toBe('partner');
    expect(rows[0].cap_currency).toBe('EUR');
  });

  it('stores a partner name of 301 characters and a description of 4001', async () => {
    const kept = row({
      partner_display_name: 'n'.repeat(301),
      partner_description: 'd'.repeat(4001),
      offer_name: 'long-partner-copy',
    });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.partner_display_name).toBe('n'.repeat(301));
    expect(storedRow.partner_description).toBe('d'.repeat(4001));
  });

  it('stores extra_point 1.5', async () => {
    const kept = row({ extra_point: '1.5', offer_name: 'fractional-point' });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.extra_point).toBe('1.5');
  });

  it('stores a number inside countries_iso and the parallel kind marker', async () => {
    const kept = row({
      countries_iso: ['TH', 'vn', 7],
      offer_name: 'mixed-countries',
    });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.countries_iso).toEqual(['TH', 'vn', 7]);
  });

  it('refuses a second manual provider identity with manual_offer_provider_identity_unique_v1 (23505) and keeps the decoys', async () => {
    const first = row({
      source: 'manual',
      provider_offer_id: 10,
      provider_merchant_id: 20,
      offer_id: 7201,
      offer_name: 'manual-first',
    });
    const otherSource = row({
      source: 'involve',
      provider_offer_id: 10,
      provider_merchant_id: 20,
      offer_id: 7202,
      offer_name: 'other-source-provider',
    });
    const nullOffer = row({
      source: 'manual',
      provider_offer_id: null,
      provider_merchant_id: 20,
      offer_id: 7203,
      offer_name: 'null-provider-offer',
    });
    const nullOfferAgain = row({
      source: 'manual',
      provider_offer_id: null,
      provider_merchant_id: 20,
      offer_id: 7204,
      offer_name: 'null-provider-offer-again',
    });
    const otherMerchant = row({
      source: 'manual',
      provider_offer_id: 10,
      provider_merchant_id: 21,
      offer_id: 7205,
      offer_name: 'other-merchant',
    });
    const before = await count();
    for (const item of [
      first,
      otherSource,
      nullOffer,
      nullOfferAgain,
      otherMerchant,
    ]) {
      await insert(item);
    }
    await expect(
      insert(
        row({
          source: 'manual',
          provider_offer_id: 10,
          provider_merchant_id: 20,
          offer_id: 7206,
          offer_name: 'manual-dup',
        }),
      ),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'manual_offer_provider_identity_unique_v1',
    });
    expect(await count()).toBe(before + 5);
    const rows = await stored([
      String(first.id),
      String(otherSource.id),
      String(nullOffer.id),
      String(nullOfferAgain.id),
      String(otherMerchant.id),
    ]);
    expect(rows.map((item) => item.offer_name)).toEqual([
      'manual-first',
      'other-source-provider',
      'null-provider-offer',
      'null-provider-offer-again',
      'other-merchant',
    ]);
  });

  it('refuses a 25-character id, a prefixed id, and an uppercase brand_id', async () => {
    const decoy = row({ offer_name: 'id-decoy', offer_id: 7301 });
    const before = await count();
    await insert(decoy);
    await expect(
      insert(row({ id: 'a'.repeat(25), offer_id: 7302 })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_id_objectid',
    });
    await expect(
      insert(row({ id: `x${'a'.repeat(24)}`, offer_id: 7303 })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_id_objectid',
    });
    await expect(
      insert(
        row({
          brand_id: 'BBBBBBBBBBBBBBBBBBBBBBBB',
          offer_id: 7304,
          offer_name: 'upper-brand',
        }),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_brand_id_objectid',
    });
    expect(await count()).toBe(before + 1);
    const [kept] = await stored([String(decoy.id)]);
    expect(kept.offer_name).toBe('id-decoy');
  });

  it('refuses a null id and a duplicate id', async () => {
    const decoy = row({ offer_name: 'id-kept', offer_id: 7401 });
    const before = await count();
    await insert(decoy);
    await expect(
      insert({ id: null, offer_name: 'no-id', offer_id: 7402 }),
    ).rejects.toMatchObject({ code: '23502' });
    const named = await pool.query(
      `SELECT conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'offers'
          AND c.conname = 'offers_id_not_null'`,
      [schema],
    );
    expect(named.rows).toEqual([{ conname: 'offers_id_not_null' }]);
    await expect(
      insert({
        id: decoy.id,
        offer_name: 'same-id',
        offer_id: 7403,
        source: 'optimise',
      }),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'offers_pkey',
    });
    expect(await count()).toBe(before + 1);
    const [kept] = await stored([String(decoy.id)]);
    expect(kept.offer_name).toBe('id-kept');
  });

  it('refuses a brand_id that wraps 24 hex characters', async () => {
    const hex = 'c'.repeat(24);
    const decoy = row({
      brand_id: hex,
      offer_name: 'brand-ok',
      offer_id: 7501,
    });
    const before = await count();
    await insert(decoy);
    await expect(
      insert(
        row({ brand_id: `x${hex}`, offer_id: 7502, offer_name: 'prefixed' }),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_brand_id_objectid',
    });
    await expect(
      insert(
        row({ brand_id: `${hex}y`, offer_id: 7503, offer_name: 'suffixed' }),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'offers_brand_id_objectid',
    });
    expect(await count()).toBe(before + 1);
    const [kept] = await stored([String(decoy.id)]);
    expect(kept.brand_id).toBe(hex);
  });

  it('stores the contract enum values the closed lists do not name', async () => {
    const kept = row({
      tracking_period_mode: 'custom',
      tracking_mode: 'days',
      partner_last_sync_state: 'ok',
      partner_hidden_reason: 'manual',
      tracking_hop_class: 'other_class',
      offer_name: 'open-enums',
      offer_id: 7601,
    });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.tracking_period_mode).toBe('custom');
    expect(storedRow.tracking_mode).toBe('days');
    expect(storedRow.partner_last_sync_state).toBe('ok');
    expect(storedRow.partner_hidden_reason).toBe('manual');
    expect(storedRow.tracking_hop_class).toBe('other_class');
  });

  it('stores a hop host, an actor label and an unhide reason past the old limits', async () => {
    const hearts = '❤️'.repeat(300);
    const kept = row({
      tracking_hop_host: 'h'.repeat(254),
      tracking_liveness_applied_by_label: 'L'.repeat(321),
      tracking_liveness_unhide_override_reason: hearts,
      offer_name: 'past-old-limits',
      offer_id: 7701,
    });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.tracking_hop_host).toBe('h'.repeat(254));
    expect(storedRow.tracking_liveness_applied_by_label).toBe('L'.repeat(321));
    expect(storedRow.tracking_liveness_unhide_override_reason).toBe(hearts);
  });

  it('stores two manual rows that share a provider offer id and a null merchant id', async () => {
    const first = row({
      source: 'manual',
      provider_offer_id: 44,
      provider_merchant_id: null,
      offer_id: 7801,
      offer_name: 'null-merchant-1',
    });
    const second = row({
      source: 'manual',
      provider_offer_id: 44,
      provider_merchant_id: null,
      offer_id: 7802,
      offer_name: 'null-merchant-2',
    });
    const before = await count();
    await insert(first);
    await insert(second);
    expect(await count()).toBe(before + 2);
    const rows = await stored([String(first.id), String(second.id)]);
    expect(rows.map((item) => item.offer_name)).toEqual([
      'null-merchant-1',
      'null-merchant-2',
    ]);
  });

  it('stores a fractional day count from the partner sync', async () => {
    const kept = row({
      validation_terms: '30.5',
      payment_terms: '45.5',
      tracking_days: '14.5',
      confirm_days: '7.5',
      offer_name: 'fractional-days',
      offer_id: 7901,
    });
    const before = await count();
    await insert(kept);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(kept.id)]);
    expect(storedRow.validation_terms).toBe('30.5');
    expect(storedRow.payment_terms).toBe('45.5');
    expect(storedRow.tracking_days).toBe('14.5');
    expect(storedRow.confirm_days).toBe('7.5');
  });
});
