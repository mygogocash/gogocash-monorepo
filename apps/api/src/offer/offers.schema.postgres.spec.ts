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
]);

const DECIMAL_COLUMNS = new Set<Column>([
  'commission_store',
  'max_cap',
  'upsize_special_commission',
  'upsize_max_cap',
]);

const JSONB_COLUMNS = new Set<Column>([
  'logo_asset',
  'banner_asset',
  'commissions',
  'special_commissions',
  'product_type',
  'upsize_product_types',
  'competitor_rates',
  'partner_currency_held',
  'offer_display_tags',
]);

const EXPLICIT_C: readonly Column[] = [
  'id',
  'brand_id',
  'source',
  'provider_external_id',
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
];

const ENUMS: ReadonlyArray<{
  column: Column;
  constraint: string;
  bad: string;
}> = [
  { column: 'source', constraint: 'offers_source_check', bad: 'Involve' },
  {
    column: 'cap_currency',
    constraint: 'offers_cap_currency_check',
    bad: 'thb',
  },
  {
    column: 'tracking_period_mode',
    constraint: 'offers_tracking_period_mode_check',
    bad: 'AUTO',
  },
  {
    column: 'tracking_mode',
    constraint: 'offers_tracking_mode_check',
    bad: 'Auto',
  },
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
  { column: 'fee_mode', constraint: 'offers_fee_mode_check', bad: 'AUTO' },
  { column: 'sync_mode', constraint: 'offers_sync_mode_check', bad: 'Manual' },
  {
    column: 'partner_availability',
    constraint: 'offers_partner_availability_check',
    bad: 'Available',
  },
  {
    column: 'partner_last_sync_state',
    constraint: 'offers_partner_last_sync_state_check',
    bad: 'Succeeded',
  },
  {
    column: 'partner_hidden_reason',
    constraint: 'offers_partner_hidden_reason_check',
    bad: 'other',
  },
  {
    column: 'partner_hidden_by_type',
    constraint: 'offers_partner_hidden_by_type_check',
    bad: 'Admin',
  },
  {
    column: 'tracking_hop_class',
    constraint: 'offers_tracking_hop_class_check',
    bad: 'Merchant',
  },
  {
    column: 'tracking_liveness_applied_by_type',
    constraint: 'offers_tracking_liveness_applied_by_type_check',
    bad: 'Admin',
  },
  { column: 'status', constraint: 'offers_status_check', bad: 'Approved' },
];

const LENGTHS: ReadonlyArray<{
  column: Column;
  constraint: string;
  max: number;
}> = [
  {
    column: 'partner_display_name',
    constraint: 'offers_partner_display_name_len',
    max: 300,
  },
  {
    column: 'partner_description',
    constraint: 'offers_partner_description_len',
    max: 4000,
  },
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
    column: 'tracking_hop_host',
    constraint: 'offers_tracking_hop_host_len',
    max: 253,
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
  {
    column: 'tracking_liveness_applied_by_label',
    constraint: 'offers_tracking_liveness_applied_by_label_len',
    max: 320,
  },
  {
    column: 'tracking_liveness_unhide_override_reason',
    constraint: 'offers_tracking_liveness_unhide_override_reason_len',
    max: 500,
  },
];

const TIME_SET = new Set<string>(TIME_COLUMNS);

function instant(ms: number): string {
  return `2026-08-15T17:04:05.${String(ms).padStart(3, '0')}Z`;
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

  it('builds the primary key and the two unique keys, and no other index', async () => {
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
      'offer_source_provider_external_identity_unique',
      'offers_pkey',
      'source_1_offer_id_1',
    ]);
    expect(defs.get('source_1_offer_id_1')).toContain('NULLS NOT DISTINCT');
    expect(defs.get('source_1_offer_id_1')).not.toContain('WHERE');
    expect(
      defs.get('offer_source_provider_external_identity_unique'),
    ).toContain('NULLS NOT DISTINCT');
    expect(
      defs.get('offer_source_provider_external_identity_unique'),
    ).toContain('WHERE (provider_external_id IS NOT NULL)');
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

  it('stores an omitted default as the mongoose default, and an explicit null as null', async () => {
    const bareId = nextId();
    const before = await count();
    await insert({ id: bareId, offer_name: 'bare' });
    expect(await count()).toBe(before + 1);
    const [bare] = await stored([bareId]);
    expect(bare).toMatchObject({
      id: bareId,
      offer_name: 'bare',
      offer_id: null,
      merchant_id: null,
      is_require_approval: 0,
      tracking_period_mode: 'auto',
      flow_type: 'three_step',
      marketplace_store_offer: false,
      competitor_rates: [],
      extra_point: 1,
      source: 'involve',
      partner_availability: 'unknown',
      partner_last_sync_state: 'never',
      status: 'approved',
      is_global: false,
      is_platform: false,
      cashback_allowed: null,
      upsize_start_date: null,
      upsize_end_date: null,
      upsize_start_time: null,
      upsize_end_time: null,
      upsize_special_commission: null,
      upsize_max_cap: null,
      created_at: null,
      updated_at: null,
      provider_external_id: null,
    });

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
      validation_terms: 11,
      payment_terms: 12,
      tracking_period_mode: 'manual',
      tracking_mode: 'manual',
      confirm_mode: 'manual',
      tracking_days: 13,
      confirm_days: 14,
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
      extra_point: 16,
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
      is_platform: false,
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
    });
    expect(Object.keys(full).sort()).toEqual([...COLUMNS].sort());
    const before = await count();
    await insert(full);
    expect(await count()).toBe(before + 1);
    const [storedRow] = await stored([String(full.id)]);
    expect(storedRow).toEqual({
      ...full,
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

  it('refuses a null offer_name with offers_offer_name_not_null (23502) and keeps the decoy', async () => {
    const decoy = row({ offer_name: 'kept-name', offer_id: 6201 });
    const before = await count();
    await insert(decoy);
    await expect(
      insert({
        id: nextId(),
        offer_name: null,
        offer_id: 6202,
        source: 'manual',
      }),
    ).rejects.toMatchObject({ code: '23502' });
    // A not-null violation names the column in the server text, which the
    // test pool redacts. The constraint name is the catalog's answer.
    const named = await pool.query(
      `SELECT conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'offers'
          AND c.conname = 'offers_offer_name_not_null'`,
      [schema],
    );
    expect(named.rows).toEqual([{ conname: 'offers_offer_name_not_null' }]);
    expect(await count()).toBe(before + 1);
    const [kept] = await stored([String(decoy.id)]);
    expect(kept.offer_name).toBe('kept-name');
    expect(kept.offer_id).toBe('6201');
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
      const atLimit = 'x'.repeat(max);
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
});
