import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

/**
 * #6412 Part 4a: `brands` and `brand_routes` on PostgreSQL, DDL only.
 *
 * Every refusal is an answer: SQLSTATE, constraint name, and the rows still
 * stored (a decoy included). A partial unique key keeps two explicit nulls.
 * Mongoose defaults stay in the API; omitted columns store NULL. Times are
 * read with to_char in UTC, never as a node-pg Date.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brands schema] skipped: ${skipReason}`);
}

const UTC_TEXT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const BRAND_COLUMNS = [
  'id',
  'brand_name',
  'brand_slug',
  'former_slugs',
  'default_country',
  'is_global',
  'countries',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
  'description',
  'categories',
  'shop_slug',
  'shop_status',
  'shop_visible',
  'fulfillment_owner',
  'support_email',
  'support_url',
  'return_policy',
  'shipping_policy',
  'disabled',
  'route_mode',
  'main_links',
  'program_orders',
  'switched_off',
  'created_at',
  'updated_at',
  'extra',
  'seq',
  'logo_raw',
  'stored_null_keys',
  'version',
  'countries_kind',
  'countries_raw',
  'logo_asset_raw',
  'logo_circle_asset_raw',
  'banner_asset_raw',
  'brand_name_key',
] as const;

const ROUTE_COLUMNS = [
  'id',
  'brand_id',
  'integration_id',
  'country',
  'priority',
  'enabled',
  'created_at',
  'updated_at',
] as const;

type BrandColumn = (typeof BRAND_COLUMNS)[number];
type RouteColumn = (typeof ROUTE_COLUMNS)[number];
type BrandRow = Partial<Record<BrandColumn, unknown>> & { id: string | null };
type RouteRow = Partial<Record<RouteColumn, unknown>> & { id: string | null };
type SqlAnswer = { code: string; constraint: string };

const JSONB = new Set<string>([
  'logo_asset',
  'logo_circle_asset',
  'banner_asset',
  'main_links',
  'program_orders',
  'switched_off',
]);
const TEXT_ARRAY = new Set<string>(['former_slugs', 'countries', 'categories']);
const INSTANT = new Set<string>(['created_at', 'updated_at']);

/** 24 hex characters. `n` picks the row; the prefix keeps one column's ids off another's. */
function hex(n: number): string {
  return n.toString(16).padStart(24, '0');
}

function quoteIdent(name: string): string {
  return `"${name}"`;
}

describeLive('brands and brand_routes on PostgreSQL (#6412 Part 4a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('brands');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE ${quoteIdent(schema)}.brand_routes, ${quoteIdent(schema)}.brands`,
    );
  });

  function placeholder(column: string, index: number): string {
    const n = `$${index + 1}`;
    if (INSTANT.has(column)) return `${n}::timestamptz`;
    if (JSONB.has(column)) return `${n}::jsonb`;
    if (TEXT_ARRAY.has(column)) return `${n}::text[]`;
    return n;
  }

  function bound(column: string, value: unknown): unknown {
    if (value === null || value === undefined) return null;
    if (JSONB.has(column)) return JSON.stringify(value);
    return value;
  }

  async function insert(
    table: 'brands' | 'brand_routes',
    row: BrandRow | RouteRow,
  ): Promise<void> {
    const allowed = table === 'brands' ? BRAND_COLUMNS : ROUTE_COLUMNS;
    const columns = Object.keys(row);
    for (const column of columns) {
      if (!(allowed as readonly string[]).includes(column)) {
        throw new Error(`${table}.${column} is not a column`);
      }
    }
    await pool.query(
      `INSERT INTO ${quoteIdent(schema)}.${quoteIdent(table)} (${columns
        .map(quoteIdent)
        .join(', ')}) VALUES (${columns
        .map((column, index) => placeholder(column, index))
        .join(', ')})`,
      columns.map((column) => bound(column, row[column as keyof typeof row])),
    );
  }

  async function caught(run: () => Promise<void>): Promise<SqlAnswer | null> {
    try {
      await run();
      return null;
    } catch (error) {
      const row = error as { code?: unknown; constraint?: unknown };
      return {
        code: typeof row.code === 'string' ? row.code : '',
        constraint: typeof row.constraint === 'string' ? row.constraint : '',
      };
    }
  }

  /** A write that must be kept. A refusal fails this assertion, not the test runner. */
  async function kept(run: () => Promise<void>): Promise<void> {
    expect(await caught(run)).toBeNull();
  }

  async function count(table: 'brands' | 'brand_routes'): Promise<number> {
    const result = await pool.query(
      `SELECT count(*)::int AS n FROM ${quoteIdent(schema)}.${quoteIdent(table)}`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  async function counts(): Promise<{ brands: number; brand_routes: number }> {
    return {
      brands: await count('brands'),
      brand_routes: await count('brand_routes'),
    };
  }

  async function brands(): Promise<Array<Record<string, unknown>>> {
    const result = await pool.query(
      `SELECT id, brand_name, brand_slug, former_slugs, default_country, is_global,
              countries, logo, logo_asset, logo_circle, logo_circle_asset, banner,
              banner_asset, description, categories, shop_slug, shop_status,
              shop_visible, fulfillment_owner, support_email, support_url,
              return_policy, shipping_policy, disabled, route_mode, main_links,
              program_orders, switched_off,
              to_char(created_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS created_at,
              to_char(updated_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS updated_at
         FROM ${quoteIdent(schema)}.brands
        ORDER BY id`,
    );
    return result.rows as Array<Record<string, unknown>>;
  }

  async function routes(): Promise<Array<Record<string, unknown>>> {
    const result = await pool.query(
      `SELECT id, brand_id, integration_id, country, priority, enabled,
              to_char(created_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS created_at,
              to_char(updated_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS updated_at
         FROM ${quoteIdent(schema)}.brand_routes
        ORDER BY id`,
    );
    return result.rows as Array<Record<string, unknown>>;
  }

  const decoy: BrandRow = {
    id: hex(9),
    brand_name: 'decoy-brand',
    brand_slug: 'decoy-slug',
    shop_slug: 'decoy-shop',
  };

  async function withDecoy(): Promise<void> {
    await insert('brands', decoy);
  }

  it('keeps a decoy brand and reports both table counts after every insert', async () => {
    await withDecoy();
    expect(await counts()).toEqual({ brands: 1, brand_routes: 0 });
    expect(await brands()).toEqual([
      expect.objectContaining({
        id: decoy.id,
        brand_name: 'decoy-brand',
        brand_slug: 'decoy-slug',
        shop_slug: 'decoy-shop',
      }),
    ]);

    await insert('brand_routes', {
      id: hex(101),
      brand_id: hex(201),
      integration_id: hex(301),
      country: 'TH',
    });
    expect(await counts()).toEqual({ brands: 1, brand_routes: 1 });
    expect(await brands()).toHaveLength(1);
    expect((await routes())[0]).toMatchObject({
      id: hex(101),
      country: 'TH',
    });
  });

  it('refuses a second brand_slug with 23505 and brand_slug_1, and keeps the decoy', async () => {
    await withDecoy();
    await insert('brands', { id: hex(2), brand_slug: 'same-slug' });
    expect(
      await caught(() =>
        insert('brands', { id: hex(3), brand_slug: 'same-slug' }),
      ),
    ).toEqual({ code: '23505', constraint: 'brand_slug_1' });
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    expect((await brands()).map((row) => row.brand_slug)).toEqual([
      'same-slug',
      'decoy-slug',
    ]);
  });

  it('refuses a second shop_slug with 23505 and shop_slug_1, and keeps the decoy', async () => {
    await withDecoy();
    await insert('brands', { id: hex(2), shop_slug: 'same-shop' });
    expect(
      await caught(() =>
        insert('brands', { id: hex(3), shop_slug: 'same-shop' }),
      ),
    ).toEqual({ code: '23505', constraint: 'shop_slug_1' });
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    expect((await brands()).map((row) => [row.id, row.shop_slug])).toEqual([
      [hex(2), 'same-shop'],
      [decoy.id, 'decoy-shop'],
    ]);
  });

  it('keeps two brands whose brand_slug is an explicit null', async () => {
    await insert('brands', { id: hex(2), brand_slug: null, brand_name: 'one' });
    expect(
      await caught(() =>
        insert('brands', { id: hex(3), brand_slug: null, brand_name: 'two' }),
      ),
    ).toBeNull();
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    expect((await brands()).map((row) => row.brand_slug)).toEqual([null, null]);
  });

  it('keeps a second brand with a null shop_slug', async () => {
    await insert('brands', { id: hex(2), shop_slug: null, brand_name: 'one' });
    expect(
      await caught(() =>
        insert('brands', { id: hex(3), shop_slug: null, brand_name: 'two' }),
      ),
    ).toBeNull();
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    expect((await brands()).map((row) => row.shop_slug)).toEqual([null, null]);
  });

  it('refuses a second empty brand_slug: an empty string is stored, so the partial key covers it', async () => {
    await insert('brands', { id: hex(2), brand_slug: '' });
    expect(
      await caught(() => insert('brands', { id: hex(3), brand_slug: '' })),
    ).toEqual({ code: '23505', constraint: 'brand_slug_1' });
    expect(await counts()).toEqual({ brands: 1, brand_routes: 0 });
  });

  it('keeps Shop and shop as two slugs under collation C', async () => {
    await insert('brands', {
      id: hex(2),
      brand_slug: 'Shop',
      shop_slug: 'Shop',
    });
    expect(
      await caught(() =>
        insert('brands', {
          id: hex(3),
          brand_slug: 'shop',
          shop_slug: 'shop',
        }),
      ),
    ).toBeNull();
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    expect(
      (await brands()).map((row) => [row.brand_slug, row.shop_slug]),
    ).toEqual([
      ['Shop', 'Shop'],
      ['shop', 'shop'],
    ]);
  });

  it('does not treat a brand_slug prefix as the same key', async () => {
    await insert('brands', { id: hex(2), brand_slug: 'shop' });
    expect(
      await caught(() =>
        insert('brands', { id: hex(3), brand_slug: 'shopping' }),
      ),
    ).toBeNull();
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    expect((await brands()).map((row) => row.brand_slug)).toEqual([
      'shop',
      'shopping',
    ]);
  });

  it('stores an untrimmed, unlowercased slug as written', async () => {
    await kept(() =>
      insert('brands', {
        id: hex(2),
        brand_name: '  Shopee Official  ',
        brand_slug: '  Shop  ',
        shop_slug: '  Shop  ',
        default_country: '  TH  ',
        logo: '  logo  ',
        logo_circle: '  circle  ',
        banner: '  banner  ',
        description: '  about  ',
        support_email: '  help@example.invalid  ',
        support_url: '  https://help.example  ',
        return_policy: '  returns  ',
        shipping_policy: '  shipping  ',
      }),
    );
    await kept(() =>
      insert('brand_routes', {
        id: hex(101),
        brand_id: hex(201),
        integration_id: hex(301),
        country: '  TH  ',
      }),
    );
    expect(await counts()).toEqual({ brands: 1, brand_routes: 1 });
    expect((await brands())[0]).toMatchObject({
      brand_name: '  Shopee Official  ',
      brand_slug: '  Shop  ',
      shop_slug: '  Shop  ',
      default_country: '  TH  ',
      logo: '  logo  ',
      logo_circle: '  circle  ',
      banner: '  banner  ',
      description: '  about  ',
      support_email: '  help@example.invalid  ',
      support_url: '  https://help.example  ',
      return_policy: '  returns  ',
      shipping_policy: '  shipping  ',
    });
    expect((await routes())[0]).toMatchObject({ country: '  TH  ' });
  });

  it('refuses the same brand, country and integration with 23505 and brand_route_country_integration_unique', async () => {
    const first: RouteRow = {
      id: hex(101),
      brand_id: hex(201),
      integration_id: hex(301),
      country: 'TH',
    };
    const decoyRoute: RouteRow = {
      id: hex(109),
      brand_id: hex(209),
      integration_id: hex(309),
      country: 'SG',
    };
    await insert('brand_routes', decoyRoute);
    await insert('brand_routes', first);
    expect(
      await caught(() =>
        insert('brand_routes', {
          id: hex(102),
          brand_id: hex(201),
          integration_id: hex(301),
          country: 'TH',
        }),
      ),
    ).toEqual({
      code: '23505',
      constraint: 'brand_route_country_integration_unique',
    });
    expect(await counts()).toEqual({ brands: 0, brand_routes: 2 });
    expect((await routes()).map((row) => row.id)).toEqual([hex(101), hex(109)]);
  });

  it('keeps the same country under another integration, and TH apart from th', async () => {
    await insert('brand_routes', {
      id: hex(101),
      brand_id: hex(201),
      integration_id: hex(301),
      country: 'TH',
    });
    expect(
      await caught(() =>
        insert('brand_routes', {
          id: hex(102),
          brand_id: hex(201),
          integration_id: hex(302),
          country: 'TH',
        }),
      ),
    ).toBeNull();
    expect(
      await caught(() =>
        insert('brand_routes', {
          id: hex(103),
          brand_id: hex(201),
          integration_id: hex(301),
          country: 'th',
        }),
      ),
    ).toBeNull();
    expect(await counts()).toEqual({ brands: 0, brand_routes: 3 });
    expect(
      (await routes()).map((row) => [row.country, row.integration_id]),
    ).toEqual([
      ['TH', hex(301)],
      ['TH', hex(302)],
      ['th', hex(301)],
    ]);
  });

  it('builds only the planned indexes, with the partial predicates and the resolver columns', async () => {
    const names = await pool.query(
      `SELECT c.relname AS name
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = ANY($2::text[])
        ORDER BY c.relname`,
      [schema, ['brands', 'brand_routes']],
    );
    expect(names.rows.map((row: { name: string }) => row.name)).toEqual([
      'brand_route_country_integration_unique',
      'brand_route_resolver_priority',
      'brand_routes_pkey',
      'brand_slug_1',
      'brands_pkey',
      // 0061: the live brand lookup.
      'idx_brands_active',
      'idx_brands_brand_name_key',
      'shop_slug_1',
    ]);

    const defs = await pool.query(
      `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1
          AND c.relname = ANY($2::text[])`,
      [
        schema,
        [
          'brand_slug_1',
          'shop_slug_1',
          'brand_route_country_integration_unique',
          'brand_route_resolver_priority',
          'idx_brands_active',
        ],
      ],
    );
    const byName = new Map(
      (defs.rows as Array<{ name: string; def: string }>).map((row) => [
        row.name,
        row.def,
      ]),
    );
    expect(byName.get('brand_slug_1')).toContain(
      'USING btree (brand_slug) WHERE (brand_slug IS NOT NULL)',
    );
    expect(byName.get('shop_slug_1')).toContain(
      'USING btree (shop_slug) WHERE (shop_slug IS NOT NULL)',
    );
    expect(byName.get('brand_route_country_integration_unique')).toContain(
      'USING btree (brand_id, country, integration_id)',
    );
    expect(byName.get('brand_route_resolver_priority')).toContain(
      'USING btree (brand_id, country, enabled, priority, created_at)',
    );
    expect(byName.get('idx_brands_active')).toContain(
      'USING btree (id) WHERE (disabled IS NOT TRUE)',
    );
  });

  it('names only the required identity and country not-null constraints', async () => {
    const result = await pool.query(
      `SELECT t.relname AS table, c.conname AS name
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1
          AND t.relname = ANY($2::text[])
          AND c.contype = 'n'
        ORDER BY 1, 2`,
      [schema, ['brands', 'brand_routes']],
    );
    expect(result.rows).toEqual([
      { table: 'brand_routes', name: 'brand_routes_brand_id_not_null' },
      { table: 'brand_routes', name: 'brand_routes_country_not_null' },
      { table: 'brand_routes', name: 'brand_routes_id_not_null' },
      { table: 'brand_routes', name: 'brand_routes_integration_id_not_null' },
      { table: 'brands', name: 'brands_id_not_null' },
    ]);
  });

  it('stores exact-text keys with collation C', async () => {
    const result = await pool.query(
      `SELECT t.relname AS table, a.attname AS column,
              co.collname AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1
          AND t.relname = ANY($2::text[])
          AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attcollation <> 0
          AND a.attcollation <> ty.typcollation
        ORDER BY 1, 2`,
      [schema, ['brands', 'brand_routes']],
    );
    expect(result.rows).toEqual([
      { table: 'brand_routes', column: 'brand_id', collation: 'C' },
      { table: 'brand_routes', column: 'country', collation: 'C' },
      { table: 'brand_routes', column: 'id', collation: 'C' },
      { table: 'brand_routes', column: 'integration_id', collation: 'C' },
      { table: 'brands', column: 'banner', collation: 'C' },
      { table: 'brands', column: 'brand_name', collation: 'C' },
      { table: 'brands', column: 'brand_name_key', collation: 'C' },
      { table: 'brands', column: 'brand_slug', collation: 'C' },
      { table: 'brands', column: 'categories', collation: 'C' },
      { table: 'brands', column: 'countries', collation: 'C' },
      { table: 'brands', column: 'countries_kind', collation: 'C' },
      { table: 'brands', column: 'default_country', collation: 'C' },
      { table: 'brands', column: 'description', collation: 'C' },
      { table: 'brands', column: 'former_slugs', collation: 'C' },
      { table: 'brands', column: 'fulfillment_owner', collation: 'C' },
      { table: 'brands', column: 'id', collation: 'C' },
      { table: 'brands', column: 'logo', collation: 'C' },
      { table: 'brands', column: 'logo_circle', collation: 'C' },
      { table: 'brands', column: 'return_policy', collation: 'C' },
      { table: 'brands', column: 'route_mode', collation: 'C' },
      { table: 'brands', column: 'shipping_policy', collation: 'C' },
      { table: 'brands', column: 'shop_slug', collation: 'C' },
      { table: 'brands', column: 'shop_status', collation: 'C' },
      { table: 'brands', column: 'stored_null_keys', collation: 'C' },
      { table: 'brands', column: 'support_email', collation: 'C' },
      { table: 'brands', column: 'support_url', collation: 'C' },
    ]);
  });

  it('stores NULL for every omitted optional column, without applying API defaults', async () => {
    await kept(() => insert('brands', { id: hex(2) }));
    await kept(() =>
      insert('brand_routes', {
        id: hex(101),
        brand_id: hex(201),
        integration_id: hex(301),
        country: 'TH',
      }),
    );
    expect(await counts()).toEqual({ brands: 1, brand_routes: 1 });
    expect((await brands())[0]).toEqual({
      id: hex(2),
      brand_name: null,
      brand_slug: null,
      former_slugs: null,
      default_country: null,
      is_global: null,
      countries: null,
      logo: null,
      logo_asset: null,
      logo_circle: null,
      logo_circle_asset: null,
      banner: null,
      banner_asset: null,
      description: null,
      categories: null,
      shop_slug: null,
      shop_status: null,
      shop_visible: null,
      fulfillment_owner: null,
      support_email: null,
      support_url: null,
      return_policy: null,
      shipping_policy: null,
      disabled: null,
      route_mode: null,
      main_links: null,
      program_orders: null,
      switched_off: null,
      created_at: null,
      updated_at: null,
    });
    expect((await routes())[0]).toEqual({
      id: hex(101),
      brand_id: hex(201),
      integration_id: hex(301),
      country: 'TH',
      priority: null,
      enabled: null,
      created_at: null,
      updated_at: null,
    });
  });

  it('keeps explicit NULL for API-defaulted brand and route fields', async () => {
    await insert('brands', {
      id: hex(2),
      is_global: null,
      categories: null,
      shop_status: null,
      shop_visible: null,
      fulfillment_owner: null,
      disabled: null,
      route_mode: null,
    });
    await kept(() =>
      insert('brand_routes', {
        id: hex(101),
        brand_id: hex(201),
        integration_id: hex(301),
        country: 'TH',
        priority: null,
        enabled: null,
      }),
    );
    expect(await counts()).toEqual({ brands: 1, brand_routes: 1 });
    expect((await routes())[0]).toMatchObject({
      priority: null,
      enabled: null,
    });
    expect((await brands())[0]).toMatchObject({
      is_global: null,
      categories: null,
      shop_status: null,
      shop_visible: null,
      fulfillment_owner: null,
      disabled: null,
      route_mode: null,
    });
  });

  it.each<[string, () => Promise<void>, SqlAnswer]>([
    [
      'a brand id that is not 24 lowercase hex',
      () => insert('brands', { id: 'not-an-object-id' }),
      { code: '23514', constraint: 'brands_id_objectid' },
    ],
    [
      'an uppercase brand id',
      () => insert('brands', { id: 'AAAAAAAAAAAAAAAAAAAAAAAA' }),
      { code: '23514', constraint: 'brands_id_objectid' },
    ],
    [
      'a main_links value that is not an array',
      () => insert('brands', { id: hex(2), main_links: { country: 'TH' } }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'a main_links offer_id that is not 24 hex',
      () =>
        insert('brands', {
          id: hex(2),
          main_links: [{ country: 'TH', offer_id: 'offer-1' }],
        }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'a program_orders offer id that is not 24 hex',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ country: 'TH', offer_ids: ['offer-1'] }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a program_orders value that is not an array',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: { country: 'TH' },
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a non-hex in_use_offer_id',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ country: 'TH', in_use_offer_id: 'offer-1' }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a main_links entry that is not an object',
      () =>
        insert('brands', {
          id: hex(2),
          main_links: ['not-a-link'],
        }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'a logo_asset that is not an object',
      () => insert('brands', { id: hex(2), logo_asset: 'not-an-asset' }),
      { code: '23514', constraint: 'brands_logo_asset_object' },
    ],
    [
      'a logo_circle_asset that is not an object',
      () => insert('brands', { id: hex(2), logo_circle_asset: 'not-an-asset' }),
      { code: '23514', constraint: 'brands_logo_circle_asset_object' },
    ],
    [
      'a banner_asset that is not an object',
      () => insert('brands', { id: hex(2), banner_asset: 'not-an-asset' }),
      { code: '23514', constraint: 'brands_banner_asset_object' },
    ],
    [
      'a route id that is not 24 lowercase hex',
      () =>
        insert('brand_routes', {
          id: 'route',
          brand_id: hex(201),
          integration_id: hex(301),
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_id_objectid' },
    ],
    [
      'a brand_id that is not 24 lowercase hex',
      () =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: 'brand',
          integration_id: hex(301),
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_brand_id_objectid' },
    ],
    [
      'an integration_id that is not 24 lowercase hex',
      () =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: hex(201),
          integration_id: 'offer',
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_integration_id_objectid' },
    ],
    [
      'a null main_links offer_id',
      () => insert('brands', { id: hex(2), main_links: [{ offer_id: null }] }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'an array as a main_links entry',
      () => insert('brands', { id: hex(2), main_links: [[]] }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'a null program_orders offer_ids element',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ offer_ids: [null] }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a non-array program_orders offer_ids',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ offer_ids: 'not-an-array' }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'an array as a program_orders entry',
      () => insert('brands', { id: hex(2), program_orders: [[]] }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a scalar program_orders entry',
      () => insert('brands', { id: hex(2), program_orders: [7] }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    // jsonb renders 1e23 as 24 digits, which satisfies the id regex.
    // These numbers isolate the string-type guards from the regex guards.
    [
      'a 24-digit numeric main_links offer_id',
      () => insert('brands', { id: hex(2), main_links: [{ offer_id: 1e23 }] }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'a 24-digit numeric program_orders offer_ids element',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ offer_ids: [1e23] }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a 24-digit numeric in_use_offer_id',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ in_use_offer_id: 1e23 }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a numeric in_use_offer_id',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ in_use_offer_id: 7 }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a prefixed brand id',
      () => insert('brands', { id: 'x' + hex(311) }),
      { code: '23514', constraint: 'brands_id_objectid' },
    ],
    [
      'a prefixed route id',
      () =>
        insert('brand_routes', {
          id: 'x' + hex(311),
          brand_id: hex(201),
          integration_id: hex(301),
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_id_objectid' },
    ],
    [
      'a prefixed route brand_id',
      () =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: 'x' + hex(311),
          integration_id: hex(301),
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_brand_id_objectid' },
    ],
    [
      'a prefixed route integration_id',
      () =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: hex(201),
          integration_id: 'x' + hex(311),
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_integration_id_objectid' },
    ],
    [
      'a prefixed main_links offer_id',
      () =>
        insert('brands', {
          id: hex(2),
          main_links: [{ offer_id: 'x' + hex(311) }],
        }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'a prefixed program_orders offer_ids',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ offer_ids: ['x' + hex(311)] }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a prefixed program_orders in_use_offer_id',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ in_use_offer_id: 'x' + hex(311) }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a suffixed brand id',
      () => insert('brands', { id: hex(311) + 'x' }),
      { code: '23514', constraint: 'brands_id_objectid' },
    ],
    [
      'a suffixed route id',
      () =>
        insert('brand_routes', {
          id: hex(311) + 'x',
          brand_id: hex(201),
          integration_id: hex(301),
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_id_objectid' },
    ],
    [
      'a suffixed route brand_id',
      () =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: hex(311) + 'x',
          integration_id: hex(301),
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_brand_id_objectid' },
    ],
    [
      'a suffixed route integration_id',
      () =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: hex(201),
          integration_id: hex(311) + 'x',
          country: 'TH',
        }),
      { code: '23514', constraint: 'brand_routes_integration_id_objectid' },
    ],
    [
      'a suffixed main_links offer_id',
      () =>
        insert('brands', {
          id: hex(2),
          main_links: [{ offer_id: hex(311) + 'x' }],
        }),
      { code: '23514', constraint: 'brands_main_links_shape' },
    ],
    [
      'a suffixed program_orders offer_ids',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ offer_ids: [hex(311) + 'x'] }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
    [
      'a suffixed program_orders in_use_offer_id',
      () =>
        insert('brands', {
          id: hex(2),
          program_orders: [{ in_use_offer_id: hex(311) + 'x' }],
        }),
      { code: '23514', constraint: 'brands_program_orders_shape' },
    ],
  ])('refuses %s', async (_label, run, answer) => {
    await withDecoy();
    expect(await caught(run)).toEqual(answer);
    expect(await counts()).toEqual({ brands: 1, brand_routes: 0 });
    expect((await brands())[0]?.id).toBe(decoy.id);
  });

  it.each([
    ['shop_status', 'live'],
    ['fulfillment_owner', 'merchant'],
    ['route_mode', 'priority'],
  ] as const)('keeps %s outside the API enum', async (column, value) => {
    await withDecoy();
    await kept(() => insert('brands', { id: hex(2), [column]: value }));
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    expect((await brands()).find((row) => row.id === hex(2))?.[column]).toBe(
      value,
    );
    expect((await brands()).find((row) => row.id === decoy.id)).toMatchObject(
      decoy,
    );
  });

  it.each([
    ['a country longer than 120 characters', 'x'.repeat(121), 100],
    ['an empty country', '', 100],
    ['a negative priority', 'TH', -1],
    ['a fractional legacy priority', 'TH', 0.5],
    ['a priority above the integer range', 'TH', 2147483648],
    ['a priority at the largest finite Number', 'TH', Number.MAX_VALUE],
  ] as const)(
    'keeps %s with validation left to the API',
    async (_label, country, priority) => {
      await withDecoy();
      await kept(() =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: hex(201),
          integration_id: hex(301),
          country,
          priority,
        }),
      );
      expect(await counts()).toEqual({ brands: 1, brand_routes: 1 });
      expect((await routes())[0]).toMatchObject({
        country,
        priority,
        enabled: null,
      });
      expect((await brands())[0]).toMatchObject(decoy);
    },
  );

  it('leaves omitted switch flags outside equality-filtered readers', async () => {
    await kept(() => insert('brands', { id: hex(2) }));
    await kept(() => insert('brands', { id: hex(3), disabled: false }));
    await kept(() =>
      insert('brand_routes', {
        id: hex(101),
        brand_id: hex(2),
        integration_id: hex(301),
        country: 'TH',
      }),
    );
    await kept(() =>
      insert('brand_routes', {
        id: hex(102),
        brand_id: hex(2),
        integration_id: hex(302),
        country: 'TH',
        enabled: true,
      }),
    );
    expect(await counts()).toEqual({ brands: 2, brand_routes: 2 });
    expect(
      (
        await pool.query(
          `SELECT id FROM ${quoteIdent(schema)}.brands WHERE disabled = false ORDER BY id`,
        )
      ).rows,
    ).toEqual([{ id: hex(3) }]);
    expect(
      (
        await pool.query(
          `SELECT id FROM ${quoteIdent(schema)}.brand_routes WHERE enabled = true ORDER BY id`,
        )
      ).rows,
    ).toEqual([{ id: hex(102) }]);
  });

  it.each([
    ['brands', 'id'],
    ['brand_routes', 'id'],
    ['brand_routes', 'brand_id'],
    ['brand_routes', 'integration_id'],
    ['brand_routes', 'country'],
  ] as const)('refuses NULL in %s.%s with 23502', async (table, column) => {
    await withDecoy();
    const row =
      table === 'brands'
        ? { id: hex(2) }
        : {
            id: hex(101),
            brand_id: hex(201),
            integration_id: hex(301),
            country: 'TH',
          };
    expect(
      await caught(() => insert(table, { ...row, [column]: null })),
    ).toEqual({ code: '23502', constraint: '' });
    expect(await counts()).toEqual({ brands: 1, brand_routes: 0 });
    expect((await brands())[0]).toMatchObject(decoy);
  });

  it('keeps a null main_links entry, a null program order, and a null in_use_offer_id', async () => {
    const link = { country: 'TH', offer_id: hex(311) };
    const order = {
      country: 'TH',
      offer_ids: [hex(312)],
      in_use_offer_id: null,
    };
    await kept(() =>
      insert('brands', {
        id: hex(2),
        main_links: [link, null],
        program_orders: [null, order],
      }),
    );
    expect(await counts()).toEqual({ brands: 1, brand_routes: 0 });
    expect((await brands())[0]).toMatchObject({
      main_links: [link, null],
      program_orders: [null, order],
    });
  });

  it("keeps shop_status 'archived'", async () => {
    await kept(() => insert('brands', { id: hex(2), shop_status: 'archived' }));
    expect(await counts()).toEqual({ brands: 1, brand_routes: 0 });
    expect((await brands())[0]).toMatchObject({ shop_status: 'archived' });
  });

  it("records each column's type, null rule, collation and lack of default", async () => {
    const result = await pool.query(
      `SELECT t.relname AS table, a.attname AS column,
              format_type(a.atttypid, a.atttypmod) AS type,
              a.attnotnull AS not_null, coll.collname AS collation,
              pg_get_expr(d.adbin, d.adrelid) AS "default"
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_collation coll ON coll.oid = a.attcollation
         LEFT JOIN pg_attrdef d
           ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1
          AND t.relname = ANY($2::text[])
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY t.relname, a.attnum`,
      [schema, ['brands', 'brand_routes']],
    );
    const column = (
      table: string,
      name: string,
      type: string,
      notNull: boolean,
      fallback: string | null = null,
    ) => ({
      table,
      column: name,
      type,
      not_null: notNull,
      collation: type === 'text' || type === 'text[]' ? 'C' : null,
      default: fallback,
    });
    expect(result.rows).toEqual([
      column('brand_routes', 'id', 'text', true),
      column('brand_routes', 'brand_id', 'text', true),
      column('brand_routes', 'integration_id', 'text', true),
      column('brand_routes', 'country', 'text', true),
      column('brand_routes', 'priority', 'double precision', false),
      column('brand_routes', 'enabled', 'boolean', false),
      column('brand_routes', 'created_at', 'timestamp with time zone', false),
      column('brand_routes', 'updated_at', 'timestamp with time zone', false),
      column('brands', 'id', 'text', true),
      column('brands', 'brand_name', 'text', false),
      column('brands', 'brand_slug', 'text', false),
      column('brands', 'former_slugs', 'text[]', false),
      column('brands', 'default_country', 'text', false),
      column('brands', 'is_global', 'boolean', false),
      column('brands', 'countries', 'text[]', false),
      column('brands', 'logo', 'text', false),
      column('brands', 'logo_asset', 'jsonb', false),
      column('brands', 'logo_circle', 'text', false),
      column('brands', 'logo_circle_asset', 'jsonb', false),
      column('brands', 'banner', 'text', false),
      column('brands', 'banner_asset', 'jsonb', false),
      column('brands', 'description', 'text', false),
      column('brands', 'categories', 'text[]', false),
      column('brands', 'shop_slug', 'text', false),
      column('brands', 'shop_status', 'text', false),
      column('brands', 'shop_visible', 'boolean', false),
      column('brands', 'fulfillment_owner', 'text', false),
      column('brands', 'support_email', 'text', false),
      column('brands', 'support_url', 'text', false),
      column('brands', 'return_policy', 'text', false),
      column('brands', 'shipping_policy', 'text', false),
      column('brands', 'disabled', 'boolean', false),
      column('brands', 'route_mode', 'text', false),
      column('brands', 'main_links', 'jsonb', false),
      column('brands', 'program_orders', 'jsonb', false),
      column('brands', 'switched_off', 'jsonb', false),
      column('brands', 'created_at', 'timestamp with time zone', false),
      column('brands', 'updated_at', 'timestamp with time zone', false),
      column('brands', 'extra', 'jsonb', false),
      column('brands', 'seq', 'bigint', false),
      column('brands', 'logo_raw', 'jsonb', false),
      column('brands', 'stored_null_keys', 'text[]', false),
      column('brands', 'version', 'integer', false),
      column('brands', 'countries_kind', 'text', false),
      column('brands', 'countries_raw', 'jsonb', false),
      column('brands', 'logo_asset_raw', 'jsonb', false),
      column('brands', 'logo_circle_asset_raw', 'jsonb', false),
      column('brands', 'banner_asset_raw', 'jsonb', false),
      column('brands', 'brand_name_key', 'text', false),
    ]);
  });

  it('keeps a country of 120 characters and a priority of 0', async () => {
    const country = 'y'.repeat(120);
    await kept(() =>
      insert('brand_routes', {
        id: hex(101),
        brand_id: hex(201),
        integration_id: hex(301),
        country,
        priority: 0,
        enabled: false,
      }),
    );
    expect(await counts()).toEqual({ brands: 0, brand_routes: 1 });
    expect((await routes())[0]).toMatchObject({
      country,
      priority: 0,
      enabled: false,
    });
  });

  it('reads every column of one brand and one route back with a value no neighbour holds', async () => {
    const createdAt = '2026-07-04T18:05:06.007Z';
    const updatedAt = '2026-08-09T10:11:12.013Z';
    const mainSetAt = '2026-01-02T03:04:05.006Z';
    const orderSetAt = '2026-02-03T04:05:06.008Z';
    const switchedAt = '2026-03-04T05:06:07.009Z';
    const uploadedAt = '2026-04-05T06:07:08.010Z';
    const offerMain = hex(311);
    const offerInUse = hex(312);
    const offerOther = hex(313);
    const offerHidden = hex(314);
    await kept(() =>
      insert('brands', {
        id: hex(2),
        brand_name: 'name-only',
        brand_slug: 'slug-only',
        former_slugs: ['former-only-a', 'former-only-b'],
        default_country: 'country-only',
        is_global: true,
        countries: ['SG', 'VN'],
        logo: 'logo-only',
        logo_asset: {
          provider: 'r2',
          ownership: 'command-owned',
          url: 'https://cdn.example/logo-only',
          owner_key: 'owner-key-only',
          owner_attempt_token: 'attempt-only',
          bucket: 'bucket-only',
          object_key: 'object-only',
          sha256: 'a'.repeat(64),
          original_name: 'logo-only.png',
          content_type: 'image/png',
          uploaded_at: uploadedAt,
          width: 11,
          height: 22,
          size_bytes: 33,
        },
        logo_circle: 'circle-only',
        logo_circle_asset: {
          provider: 'legacy-unverified',
          ownership: 'legacy-unverified',
          url: 'https://cdn.example/circle-only',
          width: 44,
          height: 55,
          size_bytes: 66,
        },
        banner: 'banner-only',
        banner_asset: {
          provider: 'r2',
          ownership: 'command-owned',
          url: 'https://cdn.example/banner-only',
          sha256: 'b'.repeat(64),
        },
        description: 'description-only',
        categories: ['cat-only-a', 'cat-only-b'],
        shop_slug: 'shop-only',
        shop_status: 'published',
        shop_visible: true,
        fulfillment_owner: 'gogocash',
        support_email: 'support-only@example.invalid',
        support_url: 'https://support-only.example',
        return_policy: 'return-only',
        shipping_policy: 'shipping-only',
        disabled: true,
        route_mode: 'route-priority',
        main_links: [
          {
            country: 'TH',
            offer_id: offerMain,
            set_by: 'setter-main',
            set_at: mainSetAt,
          },
        ],
        program_orders: [
          {
            country: 'SG',
            offer_ids: [offerInUse, offerOther],
            in_use_offer_id: offerInUse,
            set_by: 'setter-order',
            set_at: orderSetAt,
          },
        ],
        switched_off: {
          reason: 'reason-only',
          by_id: 'admin-only',
          by: 'admin-only-name',
          at: switchedAt,
          offer_ids: [offerHidden],
        },
        created_at: createdAt,
        updated_at: updatedAt,
      }),
    );
    const routeCreated = '2026-05-06T07:08:09.011Z';
    const routeUpdated = '2026-06-07T08:09:10.012Z';
    await kept(() =>
      insert('brand_routes', {
        id: hex(101),
        brand_id: hex(201),
        integration_id: hex(301),
        country: 'country-only-route',
        priority: 7,
        enabled: false,
        created_at: routeCreated,
        updated_at: routeUpdated,
      }),
    );
    expect(await counts()).toEqual({ brands: 1, brand_routes: 1 });
    expect((await brands())[0]).toEqual({
      id: hex(2),
      brand_name: 'name-only',
      brand_slug: 'slug-only',
      former_slugs: ['former-only-a', 'former-only-b'],
      default_country: 'country-only',
      is_global: true,
      countries: ['SG', 'VN'],
      logo: 'logo-only',
      logo_asset: {
        provider: 'r2',
        ownership: 'command-owned',
        url: 'https://cdn.example/logo-only',
        owner_key: 'owner-key-only',
        owner_attempt_token: 'attempt-only',
        bucket: 'bucket-only',
        object_key: 'object-only',
        sha256: 'a'.repeat(64),
        original_name: 'logo-only.png',
        content_type: 'image/png',
        uploaded_at: uploadedAt,
        width: 11,
        height: 22,
        size_bytes: 33,
      },
      logo_circle: 'circle-only',
      logo_circle_asset: {
        provider: 'legacy-unverified',
        ownership: 'legacy-unverified',
        url: 'https://cdn.example/circle-only',
        width: 44,
        height: 55,
        size_bytes: 66,
      },
      banner: 'banner-only',
      banner_asset: {
        provider: 'r2',
        ownership: 'command-owned',
        url: 'https://cdn.example/banner-only',
        sha256: 'b'.repeat(64),
      },
      description: 'description-only',
      categories: ['cat-only-a', 'cat-only-b'],
      shop_slug: 'shop-only',
      shop_status: 'published',
      shop_visible: true,
      fulfillment_owner: 'gogocash',
      support_email: 'support-only@example.invalid',
      support_url: 'https://support-only.example',
      return_policy: 'return-only',
      shipping_policy: 'shipping-only',
      disabled: true,
      route_mode: 'route-priority',
      main_links: [
        {
          country: 'TH',
          offer_id: offerMain,
          set_by: 'setter-main',
          set_at: mainSetAt,
        },
      ],
      program_orders: [
        {
          country: 'SG',
          offer_ids: [offerInUse, offerOther],
          in_use_offer_id: offerInUse,
          set_by: 'setter-order',
          set_at: orderSetAt,
        },
      ],
      switched_off: {
        reason: 'reason-only',
        by_id: 'admin-only',
        by: 'admin-only-name',
        at: switchedAt,
        offer_ids: [offerHidden],
      },
      created_at: createdAt,
      updated_at: updatedAt,
    });
    expect((await routes())[0]).toEqual({
      id: hex(101),
      brand_id: hex(201),
      integration_id: hex(301),
      country: 'country-only-route',
      priority: 7,
      enabled: false,
      created_at: routeCreated,
      updated_at: routeUpdated,
    });
  });

  it('clears an optional column back to null and leaves the decoy untouched', async () => {
    await withDecoy();
    await insert('brands', {
      id: hex(2),
      brand_name: 'kept-name',
      brand_slug: 'kept-slug',
      shop_slug: 'clear-me',
      former_slugs: ['clear-me'],
      logo_asset: { url: 'https://cdn.example/clear-me' },
      description: 'clear-me',
    });
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    await pool.query(
      `UPDATE ${quoteIdent(schema)}.brands
          SET shop_slug = NULL, former_slugs = NULL, logo_asset = NULL,
              description = NULL
        WHERE id = $1`,
      [hex(2)],
    );
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    const rows = await brands();
    expect(rows.find((row) => row.id === hex(2))).toMatchObject({
      brand_name: 'kept-name',
      brand_slug: 'kept-slug',
      shop_slug: null,
      former_slugs: null,
      logo_asset: null,
      description: null,
    });
    expect(rows.find((row) => row.id === decoy.id)).toMatchObject({
      brand_slug: 'decoy-slug',
      shop_slug: 'decoy-shop',
    });
  });

  it('keeps the instants inside the row and its jsonb under to_char in UTC', async () => {
    const createdAt = '2026-07-04T18:05:06.007Z';
    const updatedAt = '2026-08-09T10:11:12.013Z';
    const mainSetAt = '2026-01-02T03:04:05.006Z';
    const orderSetAt = '2026-02-03T04:05:06.008Z';
    const switchedAt = '2026-03-04T05:06:07.009Z';
    const uploadedAt = '2026-04-05T06:07:08.010Z';
    const routeCreated = '2026-05-06T07:08:09.011Z';
    const routeUpdated = '2026-06-07T08:09:10.012Z';
    await kept(() =>
      insert('brands', {
        id: hex(2),
        created_at: createdAt,
        updated_at: updatedAt,
        logo_asset: { uploaded_at: uploadedAt },
        main_links: [{ country: 'TH', offer_id: hex(311), set_at: mainSetAt }],
        program_orders: [
          { country: 'SG', offer_ids: [hex(312)], set_at: orderSetAt },
        ],
        switched_off: {
          reason: 'off',
          by_id: 'admin',
          by: 'admin',
          at: switchedAt,
          offer_ids: [],
        },
      }),
    );
    await insert('brand_routes', {
      id: hex(101),
      brand_id: hex(201),
      integration_id: hex(301),
      country: 'TH',
      created_at: routeCreated,
      updated_at: routeUpdated,
    });
    const result = await pool.query(
      `SELECT to_char(b.created_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS created_at,
              to_char(b.updated_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS updated_at,
              to_char((b.logo_asset->>'uploaded_at')::timestamptz AT TIME ZONE 'UTC', '${UTC_TEXT}') AS uploaded_at,
              to_char((b.main_links->0->>'set_at')::timestamptz AT TIME ZONE 'UTC', '${UTC_TEXT}') AS main_set_at,
              to_char((b.program_orders->0->>'set_at')::timestamptz AT TIME ZONE 'UTC', '${UTC_TEXT}') AS order_set_at,
              to_char((b.switched_off->>'at')::timestamptz AT TIME ZONE 'UTC', '${UTC_TEXT}') AS switched_at,
              to_char(r.created_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS route_created_at,
              to_char(r.updated_at AT TIME ZONE 'UTC', '${UTC_TEXT}') AS route_updated_at
         FROM ${quoteIdent(schema)}.brands b
         JOIN ${quoteIdent(schema)}.brand_routes r ON true`,
    );
    expect(result.rows).toEqual([
      {
        created_at: createdAt,
        updated_at: updatedAt,
        uploaded_at: uploadedAt,
        main_set_at: mainSetAt,
        order_set_at: orderSetAt,
        switched_at: switchedAt,
        route_created_at: routeCreated,
        route_updated_at: routeUpdated,
      },
    ]);
  });

  it('stores the loose jsonb shapes reader contracts already seed', async () => {
    await kept(() =>
      insert('brands', {
        id: hex(2),
        brand_name: 'loose',
        switched_off: false,
        main_links: [{ url: 'https://brand-2.example', region: 'TH' }],
        program_orders: [{ country: 'TH', order: 1 }],
      }),
    );
    await insert('brands', {
      id: hex(3),
      brand_name: 'text-off',
      switched_off: 'synthetic text',
    });
    expect(await counts()).toEqual({ brands: 2, brand_routes: 0 });
    const rows = await brands();
    expect(rows.find((row) => row.id === hex(2))).toMatchObject({
      switched_off: false,
      main_links: [{ url: 'https://brand-2.example', region: 'TH' }],
      program_orders: [{ country: 'TH', order: 1 }],
    });
    expect(rows.find((row) => row.id === hex(3))).toMatchObject({
      switched_off: 'synthetic text',
    });
  });

  it('refuses a second id with 23505 and the primary key, on both tables', async () => {
    await insert('brands', { id: hex(2), brand_name: 'kept' });
    expect(
      await caught(() => insert('brands', { id: hex(2), brand_name: 'other' })),
    ).toEqual({ code: '23505', constraint: 'brands_pkey' });
    await insert('brand_routes', {
      id: hex(101),
      brand_id: hex(201),
      integration_id: hex(301),
      country: 'TH',
    });
    expect(
      await caught(() =>
        insert('brand_routes', {
          id: hex(101),
          brand_id: hex(202),
          integration_id: hex(302),
          country: 'SG',
        }),
      ),
    ).toEqual({ code: '23505', constraint: 'brand_routes_pkey' });
    expect(await counts()).toEqual({ brands: 1, brand_routes: 1 });
    expect((await brands())[0]).toMatchObject({ brand_name: 'kept' });
    expect((await routes())[0]).toMatchObject({ country: 'TH' });
  });
});
