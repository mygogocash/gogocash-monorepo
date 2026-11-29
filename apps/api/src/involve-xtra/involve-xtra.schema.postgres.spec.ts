import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';

/**
 * #6413 Part 2a: `involve_shops` and `involve_campaigns` on PostgreSQL.
 * DDL only. Every refusal is an answer: SQLSTATE and the constraint name,
 * then the row count. Times are bound as ISO strings cast to timestamptz
 * and read with `to_char(... AT TIME ZONE 'UTC')`, never as a `Date`.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve xtra schema] skipped: ${skipReason}`);
}

const SHOP = 'involve_shops';
const CAMPAIGN = 'involve_campaigns';
const UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const SHOP_A = '65e0000000000000000000a1';
const SHOP_B = '65e0000000000000000000a2';
const SHOP_C = '65e0000000000000000000a3';
const SHOP_D = '65e0000000000000000000a4';
const SHOP_E = '65e0000000000000000000a5';
const CAMPAIGN_A = '65f0000000000000000000b1';
const CAMPAIGN_B = '65f0000000000000000000b2';
const CAMPAIGN_C = '65f0000000000000000000b3';
const OFFER = '65c0000000000000000000c1';

interface SqlAnswer {
  code: string | null;
  constraint: string | null;
}

type TableName = typeof SHOP | typeof CAMPAIGN;

const INSTANT = '2026-11-15T22:30:00.123Z';
const ABOVE_INT4 = '2147483648';

interface Refusal {
  why: string;
  table: TableName;
  row: Record<string, unknown>;
  constraint: string;
}

function refuse(
  why: string,
  table: TableName,
  row: Record<string, unknown>,
  constraint: string,
): Refusal {
  return { why, table, row, constraint };
}

/** One refused shape per CHECK branch. A `CHECK (TRUE)` mutant fails that row. */
const CHECK_REFUSALS: readonly Refusal[] = [
  refuse(
    'uppercase',
    SHOP,
    { id: '65E0000000000000000000A1' },
    'involve_shops_id_objectid',
  ),
  refuse(
    '20 characters',
    SHOP,
    { id: '65e00000000000000000' },
    'involve_shops_id_objectid',
  ),
  refuse(
    '23 characters',
    SHOP,
    { id: '65e0000000000000000000a' },
    'involve_shops_id_objectid',
  ),
  refuse(
    '25 characters',
    SHOP,
    { id: '65e0000000000000000000a11' },
    'involve_shops_id_objectid',
  ),
  refuse(
    'a leading space',
    SHOP,
    { id: ' 65e0000000000000000000a1' },
    'involve_shops_id_objectid',
  ),
  refuse(
    'a trailing newline',
    SHOP,
    { id: '65e0000000000000000000a1\n' },
    'involve_shops_id_objectid',
  ),
  refuse(
    'uppercase',
    CAMPAIGN,
    { id: '65F0000000000000000000B1' },
    'involve_campaigns_id_objectid',
  ),
  refuse(
    '20 characters',
    CAMPAIGN,
    { id: '65f00000000000000000' },
    'involve_campaigns_id_objectid',
  ),
  refuse(
    '23 characters',
    CAMPAIGN,
    { id: '65f0000000000000000000b' },
    'involve_campaigns_id_objectid',
  ),
  refuse(
    '25 characters',
    CAMPAIGN,
    { id: '65f0000000000000000000b11' },
    'involve_campaigns_id_objectid',
  ),
  refuse(
    'a leading space',
    CAMPAIGN,
    { id: ' 65f0000000000000000000b1' },
    'involve_campaigns_id_objectid',
  ),
  refuse(
    'a trailing newline',
    CAMPAIGN,
    { id: '65f0000000000000000000b1\n' },
    'involve_campaigns_id_objectid',
  ),
  refuse(
    'a value with no kind',
    SHOP,
    { id: SHOP_A, shop_id: '1' },
    'involve_shops_shop_id_pair',
  ),
  refuse(
    'kind bogus',
    SHOP,
    { id: SHOP_A, shop_id: '1', shop_id_kind: 'bogus' },
    'involve_shops_shop_id_pair',
  ),
  refuse(
    'kind string with no value',
    SHOP,
    { id: SHOP_A, shop_id_kind: 'string' },
    'involve_shops_shop_id_pair',
  ),
  refuse(
    'kind number with no value',
    SHOP,
    { id: SHOP_A, shop_id_kind: 'number' },
    'involve_shops_shop_id_pair',
  ),
  refuse(
    'a leading zero as a number',
    SHOP,
    { id: SHOP_A, shop_id: '0921', shop_id_kind: 'number' },
    'involve_shops_shop_id_pair',
  ),
  refuse(
    'an id with no kind',
    SHOP,
    { id: SHOP_A, offer_id: OFFER },
    'involve_shops_offer_id_pair',
  ),
  refuse(
    'kind null with an id',
    SHOP,
    { id: SHOP_A, offer_id: OFFER, offer_id_kind: 'null' },
    'involve_shops_offer_id_pair',
  ),
  refuse(
    'kind objectid with no id',
    SHOP,
    { id: SHOP_A, offer_id_kind: 'objectid' },
    'involve_shops_offer_id_pair',
  ),
  refuse(
    'a value with no kind',
    SHOP,
    { id: SHOP_A, category_key: 'fashion' },
    'involve_shops_category_key_pair',
  ),
  refuse(
    'kind string with no value',
    SHOP,
    { id: SHOP_A, category_key_kind: 'string' },
    'involve_shops_category_key_pair',
  ),
  refuse(
    'kind null with a value',
    SHOP,
    { id: SHOP_A, category_key: 'fashion', category_key_kind: 'null' },
    'involve_shops_category_key_pair',
  ),
  refuse(
    'a value with no kind',
    SHOP,
    { id: SHOP_A, synced_at: INSTANT },
    'involve_shops_synced_at_pair',
  ),
  refuse(
    'kind instant with no value',
    SHOP,
    { id: SHOP_A, synced_at_kind: 'instant' },
    'involve_shops_synced_at_pair',
  ),
  refuse(
    'kind null with a value',
    SHOP,
    { id: SHOP_A, synced_at: INSTANT, synced_at_kind: 'null' },
    'involve_shops_synced_at_pair',
  ),
  refuse(
    'a value with no kind',
    SHOP,
    { id: SHOP_A, period_end: INSTANT },
    'involve_shops_period_end_pair',
  ),
  refuse(
    'kind instant with no value',
    SHOP,
    { id: SHOP_A, period_end_kind: 'instant' },
    'involve_shops_period_end_pair',
  ),
  refuse(
    'kind null with a value',
    SHOP,
    { id: SHOP_A, period_end: INSTANT, period_end_kind: 'null' },
    'involve_shops_period_end_pair',
  ),
  refuse(
    'kind number with a text',
    SHOP,
    {
      id: SHOP_A,
      cashback_rate: '1.5',
      cashback_rate_text: 'x',
      cashback_rate_kind: 'number',
    },
    'involve_shops_cashback_rate_pair',
  ),
  refuse(
    'kind string with a number',
    SHOP,
    { id: SHOP_A, cashback_rate: '1.5', cashback_rate_kind: 'string' },
    'involve_shops_cashback_rate_pair',
  ),
  refuse(
    'kind string with no text',
    SHOP,
    { id: SHOP_A, cashback_rate_kind: 'string' },
    'involve_shops_cashback_rate_pair',
  ),
  refuse(
    'a rate with no kind',
    SHOP,
    { id: SHOP_A, cashback_rate: '1.5' },
    'involve_shops_cashback_rate_pair',
  ),
  refuse(
    'a text with no kind',
    SHOP,
    { id: SHOP_A, cashback_rate_text: 'x' },
    'involve_shops_cashback_rate_pair',
  ),
  refuse(
    'kind number with no rate',
    SHOP,
    { id: SHOP_A, cashback_rate_kind: 'number' },
    'involve_shops_cashback_rate_pair',
  ),
  refuse(
    'a boolean with no kind',
    SHOP,
    { id: SHOP_A, active: true },
    'involve_shops_active_pair',
  ),
  refuse(
    'a text with no kind',
    SHOP,
    { id: SHOP_A, active_text: 'true' },
    'involve_shops_active_pair',
  ),
  refuse(
    'kind bool with no boolean',
    SHOP,
    { id: SHOP_A, active_kind: 'bool' },
    'involve_shops_active_pair',
  ),
  refuse(
    'kind bool with a text',
    SHOP,
    { id: SHOP_A, active: true, active_text: 'true', active_kind: 'bool' },
    'involve_shops_active_pair',
  ),
  refuse(
    'kind string with a boolean',
    SHOP,
    { id: SHOP_A, active: true, active_kind: 'string' },
    'involve_shops_active_pair',
  ),
  refuse(
    'kind bogus',
    SHOP,
    { id: SHOP_A, active_kind: 'bogus' },
    'involve_shops_active_pair',
  ),
  refuse(
    'Mall',
    SHOP,
    { id: SHOP_A, shop_type: 'Mall' },
    'involve_shops_shop_type',
  ),
  refuse(
    'an empty string',
    SHOP,
    { id: SHOP_A, shop_type: '' },
    'involve_shops_shop_type',
  ),
  refuse(
    'an id with no kind',
    CAMPAIGN,
    { id: CAMPAIGN_A, offer_id: OFFER },
    'involve_campaigns_offer_id_pair',
  ),
  refuse(
    'kind null with an id',
    CAMPAIGN,
    { id: CAMPAIGN_A, offer_id: OFFER, offer_id_kind: 'null' },
    'involve_campaigns_offer_id_pair',
  ),
  refuse(
    'kind objectid with no id',
    CAMPAIGN,
    { id: CAMPAIGN_A, offer_id_kind: 'objectid' },
    'involve_campaigns_offer_id_pair',
  ),
  refuse(
    'a value with no kind',
    CAMPAIGN,
    { id: CAMPAIGN_A, category_key: 'fashion' },
    'involve_campaigns_category_key_pair',
  ),
  refuse(
    'kind string with no value',
    CAMPAIGN,
    { id: CAMPAIGN_A, category_key_kind: 'string' },
    'involve_campaigns_category_key_pair',
  ),
  refuse(
    'kind null with a value',
    CAMPAIGN,
    {
      id: CAMPAIGN_A,
      category_key: 'fashion',
      category_key_kind: 'null',
    },
    'involve_campaigns_category_key_pair',
  ),
  refuse(
    'a value with no kind',
    CAMPAIGN,
    { id: CAMPAIGN_A, date_start: INSTANT },
    'involve_campaigns_date_start_pair',
  ),
  refuse(
    'kind instant with no value',
    CAMPAIGN,
    { id: CAMPAIGN_A, date_start_kind: 'instant' },
    'involve_campaigns_date_start_pair',
  ),
  refuse(
    'kind null with a value',
    CAMPAIGN,
    { id: CAMPAIGN_A, date_start: INSTANT, date_start_kind: 'null' },
    'involve_campaigns_date_start_pair',
  ),
  refuse(
    'a value with no kind',
    CAMPAIGN,
    { id: CAMPAIGN_A, date_end: INSTANT },
    'involve_campaigns_date_end_pair',
  ),
  refuse(
    'kind instant with no value',
    CAMPAIGN,
    { id: CAMPAIGN_A, date_end_kind: 'instant' },
    'involve_campaigns_date_end_pair',
  ),
  refuse(
    'kind null with a value',
    CAMPAIGN,
    { id: CAMPAIGN_A, date_end: INSTANT, date_end_kind: 'null' },
    'involve_campaigns_date_end_pair',
  ),
];

const COLUMN_TYPES: ReadonlyArray<{
  table: TableName;
  column: string;
  type: string;
}> = [
  { table: CAMPAIGN, column: 'id', type: 'text' },
  { table: CAMPAIGN, column: 'source', type: 'text' },
  { table: CAMPAIGN, column: 'campaign_banner_id', type: 'bigint' },
  { table: CAMPAIGN, column: 'offer_id_numeric', type: 'bigint' },
  { table: CAMPAIGN, column: 'merchant_id', type: 'bigint' },
  { table: CAMPAIGN, column: 'offer_name', type: 'text' },
  { table: CAMPAIGN, column: 'campaign_name', type: 'text' },
  { table: CAMPAIGN, column: 'description', type: 'text' },
  { table: CAMPAIGN, column: 'voucher_code', type: 'text' },
  { table: CAMPAIGN, column: 'date_start', type: 'timestamp with time zone' },
  { table: CAMPAIGN, column: 'date_start_kind', type: 'text' },
  { table: CAMPAIGN, column: 'date_end', type: 'timestamp with time zone' },
  { table: CAMPAIGN, column: 'date_end_kind', type: 'text' },
  { table: CAMPAIGN, column: 'banner_image_url', type: 'text' },
  { table: CAMPAIGN, column: 'tracking_link', type: 'text' },
  { table: CAMPAIGN, column: 'category_key', type: 'text' },
  { table: CAMPAIGN, column: 'category_key_kind', type: 'text' },
  { table: CAMPAIGN, column: 'with_banner', type: 'boolean' },
  { table: CAMPAIGN, column: 'offer_id', type: 'text' },
  { table: CAMPAIGN, column: 'offer_id_kind', type: 'text' },
  { table: CAMPAIGN, column: 'country', type: 'text' },
  { table: CAMPAIGN, column: 'source_hash', type: 'text' },
  { table: CAMPAIGN, column: 'synced_at', type: 'timestamp with time zone' },
  { table: CAMPAIGN, column: 'active', type: 'boolean' },
  { table: CAMPAIGN, column: 'created_at', type: 'timestamp with time zone' },
  { table: CAMPAIGN, column: 'updated_at', type: 'timestamp with time zone' },
  { table: SHOP, column: 'id', type: 'text' },
  { table: SHOP, column: 'source', type: 'text' },
  { table: SHOP, column: 'shop_id', type: 'text' },
  { table: SHOP, column: 'shop_id_kind', type: 'text' },
  { table: SHOP, column: 'marketplace', type: 'text' },
  { table: SHOP, column: 'shop_name', type: 'text' },
  { table: SHOP, column: 'shop_type', type: 'text' },
  { table: SHOP, column: 'shop_link', type: 'text' },
  { table: SHOP, column: 'shop_image', type: 'text' },
  { table: SHOP, column: 'shop_banner', type: 'text[]' },
  { table: SHOP, column: 'parent_offer_name', type: 'text' },
  { table: SHOP, column: 'offer_id', type: 'text' },
  { table: SHOP, column: 'offer_id_kind', type: 'text' },
  { table: SHOP, column: 'country', type: 'text' },
  { table: SHOP, column: 'cashback_rate', type: 'exact_decimal' },
  { table: SHOP, column: 'cashback_rate_text', type: 'text' },
  { table: SHOP, column: 'cashback_rate_kind', type: 'text' },
  { table: SHOP, column: 'commission_rate_raw', type: 'text' },
  { table: SHOP, column: 'period_start', type: 'timestamp with time zone' },
  { table: SHOP, column: 'period_end', type: 'timestamp with time zone' },
  { table: SHOP, column: 'period_end_kind', type: 'text' },
  { table: SHOP, column: 'tracking_link', type: 'text' },
  { table: SHOP, column: 'category_key', type: 'text' },
  { table: SHOP, column: 'category_key_kind', type: 'text' },
  { table: SHOP, column: 'source_hash', type: 'text' },
  { table: SHOP, column: 'synced_at', type: 'timestamp with time zone' },
  { table: SHOP, column: 'synced_at_kind', type: 'text' },
  { table: SHOP, column: 'active', type: 'boolean' },
  { table: SHOP, column: 'active_text', type: 'text' },
  { table: SHOP, column: 'active_kind', type: 'text' },
  { table: SHOP, column: 'created_at', type: 'timestamp with time zone' },
  { table: SHOP, column: 'updated_at', type: 'timestamp with time zone' },
];

function quoteIdent(name: string): string {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`refusing to interpolate ${name}`);
  }
  return `"${name}"`;
}

describeLive('involve_shops and involve_campaigns (#6413 Part 2a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let client: PoolClient;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('involveextra');
    await applyAllMigrations(pool, schema);
    client = await pool.connect();
    await client.query('SELECT set_config($1, $2, false)', [
      'search_path',
      schema,
    ]);
  });

  afterAll(async () => {
    client?.release();
    await server?.stop();
  });

  beforeEach(async () => {
    await client.query(
      `TRUNCATE ${quoteIdent(schema)}.${quoteIdent(SHOP)}, ${quoteIdent(schema)}.${quoteIdent(CAMPAIGN)}`,
    );
  });

  async function count(table: TableName): Promise<number> {
    const result = await client.query(
      `SELECT count(*)::int AS n FROM ${quoteIdent(schema)}.${quoteIdent(table)}`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  async function insert(
    table: TableName,
    row: Record<string, unknown>,
  ): Promise<void> {
    const columns = Object.keys(row);
    for (const column of columns) quoteIdent(column);
    const cast: Record<string, string> = {
      period_start: '::timestamptz',
      period_end: '::timestamptz',
      synced_at: '::timestamptz',
      date_start: '::timestamptz',
      date_end: '::timestamptz',
      created_at: '::timestamptz',
      updated_at: '::timestamptz',
      shop_banner: '::text[]',
    };
    await client.query(
      `INSERT INTO ${quoteIdent(schema)}.${quoteIdent(table)}
         (${columns.map(quoteIdent).join(', ')})
       VALUES (${columns
         .map((column, index) => `$${index + 1}${cast[column] ?? ''}`)
         .join(', ')})`,
      columns.map((column) => row[column]),
    );
  }

  async function answerOf(run: () => Promise<unknown>): Promise<SqlAnswer> {
    try {
      await run();
      return { code: null, constraint: null };
    } catch (error) {
      const row = error as { code?: unknown; constraint?: unknown };
      return {
        code: typeof row.code === 'string' ? row.code : null,
        constraint: typeof row.constraint === 'string' ? row.constraint : null,
      };
    }
  }

  async function one(
    table: TableName,
    id: string,
    select: string,
  ): Promise<Record<string, unknown>> {
    const result = await client.query(
      `SELECT ${select} FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE id = $1`,
      [id],
    );
    return result.rows[0] as Record<string, unknown>;
  }

  it('counts each shop row after it is stored, and stores no mongoose fill on an id-only row', async () => {
    expect(await count(SHOP)).toBe(0);

    await insert(SHOP, { id: SHOP_A });

    expect(await count(SHOP)).toBe(1);
    expect(
      await one(
        SHOP,
        SHOP_A,
        'source, shop_id, shop_id_kind, marketplace, shop_banner, offer_id, offer_id_kind, category_key, category_key_kind, active, active_kind, cashback_rate::text AS cashback_rate',
      ),
    ).toEqual({
      source: null,
      shop_id: null,
      shop_id_kind: null,
      marketplace: null,
      shop_banner: null,
      offer_id: null,
      offer_id_kind: null,
      category_key: null,
      category_key_kind: null,
      active: null,
      active_kind: null,
      cashback_rate: null,
    });

    expect(await answerOf(() => insert(SHOP, { id: SHOP_B }))).toEqual({
      code: '23505',
      constraint: 'source_1_shopId_1',
    });
    expect(await count(SHOP)).toBe(1);
  });

  it('refuses the same source and shop id, and keeps that shop id under another source and another BSON kind', async () => {
    await insert(SHOP, {
      id: SHOP_A,
      source: 'involve_shopeextra',
      shop_id: '921',
      shop_id_kind: 'number',
    });
    expect(await count(SHOP)).toBe(1);

    expect(
      await answerOf(() =>
        insert(SHOP, {
          id: SHOP_B,
          source: 'involve_shopeextra',
          shop_id: '921',
          shop_id_kind: 'number',
        }),
      ),
    ).toEqual({ code: '23505', constraint: 'source_1_shopId_1' });
    expect(await count(SHOP)).toBe(1);

    await insert(SHOP, {
      id: SHOP_C,
      source: 'other_source',
      shop_id: '921',
      shop_id_kind: 'number',
    });
    await insert(SHOP, {
      id: SHOP_D,
      source: 'involve_shopeextra',
      shop_id: '921',
      shop_id_kind: 'string',
    });
    expect(await count(SHOP)).toBe(3);
    expect(
      await answerOf(() =>
        insert(SHOP, {
          id: SHOP_E,
          shop_id: '1.5',
          shop_id_kind: 'number',
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'involve_shops_shop_id_pair' });
    expect(await count(SHOP)).toBe(3);
  });

  it('refuses the same campaign identity, and keeps the same banner id under another source', async () => {
    await insert(CAMPAIGN, {
      id: CAMPAIGN_A,
      source: 'involve_campaigns',
      campaign_banner_id: 701,
    });
    expect(await count(CAMPAIGN)).toBe(1);
    expect(
      await answerOf(() =>
        insert(CAMPAIGN, {
          id: CAMPAIGN_B,
          source: 'involve_campaigns',
          campaign_banner_id: 701,
        }),
      ),
    ).toEqual({
      code: '23505',
      constraint: 'source_1_campaignBannerId_1',
    });
    expect(await count(CAMPAIGN)).toBe(1);
    await insert(CAMPAIGN, {
      id: CAMPAIGN_C,
      source: 'other_source',
      campaign_banner_id: 701,
    });
    await insert(CAMPAIGN, {
      id: '65f0000000000000000000b4',
      source: 'involve_campaigns',
    });
    expect(await count(CAMPAIGN)).toBe(3);
    expect(
      await answerOf(() =>
        insert(CAMPAIGN, {
          id: '65f0000000000000000000b5',
          source: 'involve_campaigns',
        }),
      ),
    ).toEqual({
      code: '23505',
      constraint: 'source_1_campaignBannerId_1',
    });
    expect(await count(CAMPAIGN)).toBe(3);
  });

  it('keeps TH and th as two shop countries, and does not treat THA as TH', async () => {
    await insert(SHOP, {
      id: SHOP_A,
      source: 's',
      shop_id: '1',
      shop_id_kind: 'number',
      country: 'TH',
    });
    await insert(SHOP, {
      id: SHOP_B,
      source: 's',
      shop_id: '2',
      shop_id_kind: 'number',
      country: 'th',
    });
    await insert(SHOP, {
      id: SHOP_C,
      source: 's',
      shop_id: '3',
      shop_id_kind: 'number',
      country: 'THA',
    });
    expect(await count(SHOP)).toBe(3);
    const exact = await client.query(
      `SELECT country FROM ${quoteIdent(schema)}.${quoteIdent(SHOP)}
        WHERE country = 'TH' ORDER BY shop_id`,
    );
    expect(exact.rows).toEqual([{ country: 'TH' }]);
  });

  it('keeps Thailand and thailand as two campaign countries', async () => {
    await insert(CAMPAIGN, {
      id: CAMPAIGN_A,
      source: 's',
      campaign_banner_id: 1,
      country: 'Thailand',
    });
    await insert(CAMPAIGN, {
      id: CAMPAIGN_B,
      source: 's',
      campaign_banner_id: 2,
      country: 'thailand',
    });
    expect(await count(CAMPAIGN)).toBe(2);
    const exact = await client.query(
      `SELECT country FROM ${quoteIdent(schema)}.${quoteIdent(CAMPAIGN)}
        WHERE country = 'Thailand'`,
    );
    expect(exact.rows).toEqual([{ country: 'Thailand' }]);
  });

  it('builds the shop indexes, including cashback_rate DESC NULLS LAST, and no shop_name text index', async () => {
    expect(await indexDefs(SHOP)).toEqual([
      ['cashbackRate_-1', 'USING btree (cashback_rate DESC NULLS LAST)'],
      ['involve_shops_pkey', 'USING btree (id)'],
      [
        'marketplace_1_country_1_active_1',
        'USING btree (marketplace, country, active)',
      ],
      ['offerId_1_active_1', 'USING btree (offer_id, active)'],
      [
        'source_1_shopId_1',
        'USING btree (source, shop_id, shop_id_kind) NULLS NOT DISTINCT',
      ],
    ]);
  });

  it('builds the campaign serving indexes', async () => {
    expect(await indexDefs(CAMPAIGN)).toEqual([
      ['active_1_dateEnd_1', 'USING btree (active, date_end)'],
      ['categoryKey_1_active_1', 'USING btree (category_key, active)'],
      ['involve_campaigns_pkey', 'USING btree (id)'],
      [
        'source_1_campaignBannerId_1',
        'USING btree (source, campaign_banner_id) NULLS NOT DISTINCT',
      ],
      ['source_1_country_1_active_1', 'USING btree (source, country, active)'],
    ]);
  });

  async function indexDefs(table: TableName): Promise<string[][]> {
    const result = await client.query(
      `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = $2
        ORDER BY c.relname`,
      [schema, table],
    );
    return (result.rows as Array<{ name: string; def: string }>).map((row) => [
      row.name,
      row.def.slice(row.def.indexOf('USING ')),
    ]);
  }

  it('reads every shop column back, shop_banner included, as the UTC instant', async () => {
    await insert(SHOP, {
      id: SHOP_A,
      source: 'source-only',
      shop_id: '424242',
      shop_id_kind: 'number',
      marketplace: 'marketplace-only',
      shop_name: 'shop-name-only',
      shop_type: 'mall',
      shop_link: 'https://link-only.example/shop',
      shop_image: 'https://image-only.example/shop.png',
      shop_banner: ['banner-only'],
      parent_offer_name: 'parent-only',
      offer_id: OFFER,
      offer_id_kind: 'objectid',
      country: 'country-only',
      cashback_rate: '0.4242',
      cashback_rate_kind: 'number',
      commission_rate_raw: 'raw-only',
      period_start: '2026-01-02T03:04:05.111Z',
      period_end: '2026-02-03T04:05:06.222Z',
      period_end_kind: 'instant',
      tracking_link: 'https://track-only.example/shop',
      category_key: 'category-only',
      category_key_kind: 'string',
      source_hash: 'hash-only',
      synced_at: '2026-03-04T05:06:07.333Z',
      synced_at_kind: 'instant',
      active: false,
      active_kind: 'bool',
      created_at: '2026-04-05T06:07:08.444Z',
      updated_at: '2026-05-06T07:08:09.555Z',
    });
    expect(await count(SHOP)).toBe(1);
    expect(await one(SHOP, SHOP_A, shopSelect())).toEqual({
      id: SHOP_A,
      source: 'source-only',
      shop_id: '424242',
      shop_id_kind: 'number',
      marketplace: 'marketplace-only',
      shop_name: 'shop-name-only',
      shop_type: 'mall',
      shop_link: 'https://link-only.example/shop',
      shop_image: 'https://image-only.example/shop.png',
      shop_banner: ['banner-only'],
      parent_offer_name: 'parent-only',
      offer_id: OFFER,
      offer_id_kind: 'objectid',
      country: 'country-only',
      cashback_rate: '0.4242',
      cashback_rate_text: null,
      cashback_rate_kind: 'number',
      commission_rate_raw: 'raw-only',
      period_start: '2026-01-02T03:04:05.111Z',
      period_end: '2026-02-03T04:05:06.222Z',
      period_end_kind: 'instant',
      tracking_link: 'https://track-only.example/shop',
      category_key: 'category-only',
      category_key_kind: 'string',
      source_hash: 'hash-only',
      synced_at: '2026-03-04T05:06:07.333Z',
      synced_at_kind: 'instant',
      active: false,
      active_text: null,
      active_kind: 'bool',
      created_at: '2026-04-05T06:07:08.444Z',
      updated_at: '2026-05-06T07:08:09.555Z',
    });
  });

  it('reads every campaign column back as the UTC instant', async () => {
    await insert(CAMPAIGN, {
      id: CAMPAIGN_A,
      source: 'campaign-source-only',
      campaign_banner_id: 808080,
      offer_id_numeric: 707070,
      merchant_id: 606060,
      offer_name: 'offer-name-only',
      campaign_name: 'campaign-name-only',
      description: 'description-only',
      voucher_code: 'voucher-only',
      date_start: '2026-06-07T08:09:10.121Z',
      date_start_kind: 'instant',
      date_end: '2026-07-08T09:10:11.131Z',
      date_end_kind: 'instant',
      banner_image_url: 'https://banner-only.example/deal.png',
      tracking_link: 'https://track-only.example/deal',
      category_key: 'deal-category-only',
      category_key_kind: 'string',
      with_banner: true,
      offer_id: OFFER,
      offer_id_kind: 'objectid',
      country: 'deal-country-only',
      source_hash: 'deal-hash-only',
      synced_at: '2026-08-09T10:11:12.141Z',
      active: false,
      created_at: '2026-09-10T11:12:13.151Z',
      updated_at: '2026-10-11T12:13:14.161Z',
    });
    expect(await count(CAMPAIGN)).toBe(1);
    expect(await one(CAMPAIGN, CAMPAIGN_A, campaignSelect())).toEqual({
      id: CAMPAIGN_A,
      source: 'campaign-source-only',
      campaign_banner_id: '808080',
      offer_id_numeric: '707070',
      merchant_id: '606060',
      offer_name: 'offer-name-only',
      campaign_name: 'campaign-name-only',
      description: 'description-only',
      voucher_code: 'voucher-only',
      date_start: '2026-06-07T08:09:10.121Z',
      date_start_kind: 'instant',
      date_end: '2026-07-08T09:10:11.131Z',
      date_end_kind: 'instant',
      banner_image_url: 'https://banner-only.example/deal.png',
      tracking_link: 'https://track-only.example/deal',
      category_key: 'deal-category-only',
      category_key_kind: 'string',
      with_banner: true,
      offer_id: OFFER,
      offer_id_kind: 'objectid',
      country: 'deal-country-only',
      source_hash: 'deal-hash-only',
      synced_at: '2026-08-09T10:11:12.141Z',
      active: false,
      created_at: '2026-09-10T11:12:13.151Z',
      updated_at: '2026-10-11T12:13:14.161Z',
    });
  });

  function at(column: string): string {
    return `to_char(${column} AT TIME ZONE 'UTC', '${UTC}') AS ${column}`;
  }

  function shopSelect(): string {
    return [
      'id',
      'source',
      'shop_id',
      'shop_id_kind',
      'marketplace',
      'shop_name',
      'shop_type',
      'shop_link',
      'shop_image',
      'shop_banner',
      'parent_offer_name',
      'offer_id',
      'offer_id_kind',
      'country',
      'cashback_rate::text AS cashback_rate',
      'cashback_rate_text',
      'cashback_rate_kind',
      'commission_rate_raw',
      at('period_start'),
      at('period_end'),
      'period_end_kind',
      'tracking_link',
      'category_key',
      'category_key_kind',
      'source_hash',
      at('synced_at'),
      'synced_at_kind',
      'active',
      'active_text',
      'active_kind',
      at('created_at'),
      at('updated_at'),
    ].join(', ');
  }

  function campaignSelect(): string {
    return [
      'id',
      'source',
      'campaign_banner_id::text AS campaign_banner_id',
      'offer_id_numeric::text AS offer_id_numeric',
      'merchant_id::text AS merchant_id',
      'offer_name',
      'campaign_name',
      'description',
      'voucher_code',
      at('date_start'),
      'date_start_kind',
      at('date_end'),
      'date_end_kind',
      'banner_image_url',
      'tracking_link',
      'category_key',
      'category_key_kind',
      'with_banner',
      'offer_id',
      'offer_id_kind',
      'country',
      'source_hash',
      at('synced_at'),
      'active',
      at('created_at'),
      at('updated_at'),
    ].join(', ');
  }

  it('keeps a stored-null period end, synced_at, offer id and category apart from a missing one', async () => {
    await insert(SHOP, {
      id: SHOP_A,
      source: 's',
      shop_id: '1',
      shop_id_kind: 'number',
      period_end: null,
      period_end_kind: 'null',
      synced_at: null,
      synced_at_kind: 'null',
      offer_id: null,
      offer_id_kind: 'null',
      category_key: null,
      category_key_kind: 'null',
    });
    await insert(SHOP, {
      id: SHOP_B,
      source: 's',
      shop_id: '2',
      shop_id_kind: 'number',
    });
    expect(await count(SHOP)).toBe(2);
    expect(
      await one(
        SHOP,
        SHOP_A,
        'period_end_kind, synced_at_kind, offer_id_kind, category_key_kind',
      ),
    ).toEqual({
      period_end_kind: 'null',
      synced_at_kind: 'null',
      offer_id_kind: 'null',
      category_key_kind: 'null',
    });
    expect(
      await one(
        SHOP,
        SHOP_B,
        'period_end_kind, synced_at_kind, offer_id_kind, category_key_kind',
      ),
    ).toEqual({
      period_end_kind: null,
      synced_at_kind: null,
      offer_id_kind: null,
      category_key_kind: null,
    });
    expect(
      await answerOf(() =>
        insert(SHOP, {
          id: SHOP_C,
          source: 's',
          shop_id: '3',
          shop_id_kind: 'number',
          period_end: '2026-11-15T22:30:00.123Z',
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'involve_shops_period_end_pair' });
    expect(await count(SHOP)).toBe(2);
  });

  it('keeps a stored-null campaign date and category apart from a missing one', async () => {
    await insert(CAMPAIGN, {
      id: CAMPAIGN_A,
      source: 's',
      campaign_banner_id: 1,
      date_end: null,
      date_end_kind: 'null',
      date_start: null,
      date_start_kind: 'null',
      category_key: null,
      category_key_kind: 'null',
      offer_id: null,
      offer_id_kind: 'null',
    });
    await insert(CAMPAIGN, {
      id: CAMPAIGN_B,
      source: 's',
      campaign_banner_id: 2,
    });
    expect(await count(CAMPAIGN)).toBe(2);
    expect(
      await one(
        CAMPAIGN,
        CAMPAIGN_A,
        'date_end_kind, date_start_kind, category_key_kind, offer_id_kind',
      ),
    ).toEqual({
      date_end_kind: 'null',
      date_start_kind: 'null',
      category_key_kind: 'null',
      offer_id_kind: 'null',
    });
    expect(
      await one(
        CAMPAIGN,
        CAMPAIGN_B,
        'date_end_kind, date_start_kind, category_key_kind, offer_id_kind',
      ),
    ).toEqual({
      date_end_kind: null,
      date_start_kind: null,
      category_key_kind: null,
      offer_id_kind: null,
    });
  });

  it('stores a string cashback rate and a string active flag beside the typed values', async () => {
    await insert(SHOP, {
      id: SHOP_A,
      source: 's',
      shop_id: '1',
      shop_id_kind: 'number',
      cashback_rate_text: 'x',
      cashback_rate_kind: 'string',
      active_text: 'true',
      active_kind: 'string',
    });
    await insert(SHOP, {
      id: SHOP_B,
      source: 's',
      shop_id: '2',
      shop_id_kind: 'number',
      cashback_rate: '1.5',
      cashback_rate_kind: 'number',
      active: true,
      active_kind: 'bool',
    });
    expect(await count(SHOP)).toBe(2);
    expect(
      await one(
        SHOP,
        SHOP_A,
        'cashback_rate::text AS cashback_rate, cashback_rate_text, cashback_rate_kind, active, active_text, active_kind',
      ),
    ).toEqual({
      cashback_rate: null,
      cashback_rate_text: 'x',
      cashback_rate_kind: 'string',
      active: null,
      active_text: 'true',
      active_kind: 'string',
    });
  });

  it('does not trim the ten shop paths mongoose trims', async () => {
    const spaced = '  spaced  ';
    await insert(SHOP, {
      id: SHOP_A,
      source: spaced,
      shop_id: '1',
      shop_id_kind: 'number',
      marketplace: spaced,
      shop_name: spaced,
      shop_link: spaced,
      shop_image: spaced,
      parent_offer_name: spaced,
      country: spaced,
      commission_rate_raw: spaced,
      tracking_link: spaced,
      source_hash: spaced,
    });
    expect(await count(SHOP)).toBe(1);
    expect(
      await one(
        SHOP,
        SHOP_A,
        'source, marketplace, shop_name, shop_link, shop_image, parent_offer_name, country, commission_rate_raw, tracking_link, source_hash',
      ),
    ).toEqual({
      source: spaced,
      marketplace: spaced,
      shop_name: spaced,
      shop_link: spaced,
      shop_image: spaced,
      parent_offer_name: spaced,
      country: spaced,
      commission_rate_raw: spaced,
      tracking_link: spaced,
      source_hash: spaced,
    });
  });

  it('refuses an id that is not 24 lowercase hex', async () => {
    expect(
      await answerOf(() => insert(SHOP, { id: '65E0000000000000000000A1' })),
    ).toEqual({ code: '23514', constraint: 'involve_shops_id_objectid' });
    expect(
      await answerOf(() => insert(CAMPAIGN, { id: '65f0000000000000000000b' })),
    ).toEqual({
      code: '23514',
      constraint: 'involve_campaigns_id_objectid',
    });
    expect(await count(SHOP)).toBe(0);
    expect(await count(CAMPAIGN)).toBe(0);
  });

  it('refuses a shop type outside mall and preferred, a non-objectid offer, NaN and Infinity', async () => {
    expect(
      await answerOf(() =>
        insert(SHOP, {
          id: SHOP_A,
          shop_type: 'Mall',
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'involve_shops_shop_type' });
    expect(
      await answerOf(() =>
        insert(SHOP, {
          id: SHOP_A,
          offer_id: 'not-an-objectid',
          offer_id_kind: 'objectid',
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'involve_shops_offer_id_pair' });
    expect(
      await answerOf(() =>
        insert(SHOP, {
          id: SHOP_A,
          cashback_rate: 'NaN',
          cashback_rate_kind: 'number',
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'exact_decimal_finite' });
    expect(
      await answerOf(() =>
        insert(SHOP, {
          id: SHOP_A,
          cashback_rate: 'Infinity',
          cashback_rate_kind: 'number',
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'exact_decimal_finite' });
    expect(await count(SHOP)).toBe(0);
  });

  it.each(CHECK_REFUSALS)(
    '$constraint refuses $why on $table',
    async ({ table, row, constraint }) => {
      expect(await count(table)).toBe(0);
      expect(await answerOf(() => insert(table, row))).toEqual({
        code: '23514',
        constraint,
      });
      expect(await count(table)).toBe(0);
    },
  );

  it('stores shop_type preferred and an empty shop_banner array', async () => {
    await insert(SHOP, {
      id: SHOP_A,
      shop_id: '1',
      shop_id_kind: 'number',
      shop_type: 'preferred',
      shop_banner: [],
    });
    expect(await count(SHOP)).toBe(1);
    expect(await one(SHOP, SHOP_A, 'shop_type, shop_banner')).toEqual({
      shop_type: 'preferred',
      shop_banner: [],
    });
  });

  it('stores a campaign banner id above the int4 ceiling', async () => {
    await insert(CAMPAIGN, {
      id: CAMPAIGN_A,
      campaign_banner_id: ABOVE_INT4,
      offer_id_numeric: ABOVE_INT4,
      merchant_id: ABOVE_INT4,
    });
    expect(await count(CAMPAIGN)).toBe(1);
    expect(
      await one(
        CAMPAIGN,
        CAMPAIGN_A,
        'campaign_banner_id::text AS campaign_banner_id, offer_id_numeric::text AS offer_id_numeric, merchant_id::text AS merchant_id',
      ),
    ).toEqual({
      campaign_banner_id: ABOVE_INT4,
      offer_id_numeric: ABOVE_INT4,
      merchant_id: ABOVE_INT4,
    });
  });

  it('stores each column as its declared type', async () => {
    const result = await client.query(
      `SELECT t.relname AS table, a.attname AS column,
              format_type(a.atttypid, a.atttypmod) AS type
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = ANY($2::text[])
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY t.relname, a.attnum`,
      [schema, [SHOP, CAMPAIGN]],
    );
    expect(result.rows).toEqual([...COLUMN_TYPES]);
  });

  it('refuses a NUL in shop_name', async () => {
    expect(
      await answerOf(() => insert(SHOP, { id: SHOP_A, shop_name: 'a\u0000b' })),
    ).toEqual({ code: '22021', constraint: null });
    expect(await count(SHOP)).toBe(0);
  });

  it('collates exact-text columns as C and gives no column a default', async () => {
    const collations = await client.query(
      `SELECT t.relname AS table, a.attname AS column, co.collname AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1 AND t.relname = ANY($2::text[])
          AND a.attnum > 0 AND NOT a.attisdropped
          AND ty.typcategory IN ('S')
        ORDER BY t.relname, a.attname`,
      [schema, [SHOP, CAMPAIGN]],
    );
    const wrong = (
      collations.rows as Array<{
        table: string;
        column: string;
        collation: string | null;
      }>
    ).filter((row) => row.collation !== 'C');
    expect(wrong).toEqual([]);

    const defaults = await client.query(
      `SELECT t.relname AS table, a.attname AS column
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND t.relname = ANY($2::text[])
          AND a.attnum > 0 AND NOT a.attisdropped`,
      [schema, [SHOP, CAMPAIGN]],
    );
    expect(defaults.rows).toEqual([]);
  });

  it('has no __v column', async () => {
    const result = await client.query(
      `SELECT t.relname AS table, a.attname AS column
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = ANY($2::text[])
          AND a.attname = '__v' AND NOT a.attisdropped`,
      [schema, [SHOP, CAMPAIGN]],
    );
    expect(result.rows).toEqual([]);
  });
});
