import {
  asIsoOrNull,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminBannersPortContract,
  type BannerStore,
} from './admin-banners.port.contract';
import { PostgresAdminBannersAdapter } from './admin-banners.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-banners postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const TABLE_OF: Record<BannerStore, string> = {
  home: 'banners',
  page: 'specific_page_banners',
  legacy: 'all_brand_banners',
};

const KNOWN_COLUMNS = new Set([
  '_id',
  'target',
  'market',
  'start_date',
  'end_date',
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
  'link_1',
  'link_2',
  'link_3',
  'link_4',
  'link_5',
  'link_kind_1',
  'link_kind_2',
  'link_kind_3',
  'link_kind_4',
  'link_kind_5',
  'enabled_1',
  'enabled_2',
  'enabled_3',
  'enabled_4',
  'enabled_5',
  'start_date_1',
  'start_date_2',
  'start_date_3',
  'start_date_4',
  'start_date_5',
  'end_date_1',
  'end_date_2',
  'end_date_3',
  'end_date_4',
  'end_date_5',
  'createdAt',
  'updatedAt',
  '__v',
]);

const TEXT_SLOT_COLS = [
  'start_date',
  'end_date',
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
  'link_1',
  'link_2',
  'link_3',
  'link_4',
  'link_5',
  'link_kind_1',
  'link_kind_2',
  'link_kind_3',
  'link_kind_4',
  'link_kind_5',
  'start_date_1',
  'start_date_2',
  'start_date_3',
  'start_date_4',
  'start_date_5',
  'end_date_1',
  'end_date_2',
  'end_date_3',
  'end_date_4',
  'end_date_5',
] as const;

const BOOL_SLOT_COLS = [
  'enabled_1',
  'enabled_2',
  'enabled_3',
  'enabled_4',
  'enabled_5',
] as const;

async function seedBannerRow(
  pool: Pool,
  schema: string,
  kind: BannerStore,
  row: Row,
): Promise<void> {
  const table = TABLE_OF[kind];
  const nullFields: string[] = [];
  const extra: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(row)) {
    if (!KNOWN_COLUMNS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  if (kind !== 'page' && row.target !== undefined) {
    extra.target = row.target;
  }

  let market: string | null = null;
  let marketKind: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'market')) {
    if (row.market === null) {
      marketKind = 'null';
    } else if (row.market !== undefined) {
      market = String(row.market);
      marketKind = 'string';
    }
  }

  const cols: string[] = [
    'id',
    'market',
    'market_kind',
    'version',
    'extra',
    'created_at',
    'updated_at',
  ];
  const vals: unknown[] = [
    String(row._id).toLowerCase(),
    market,
    marketKind,
    typeof row.__v === 'number' ? row.__v : null,
    Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    asIsoOrNull(row.createdAt),
    asIsoOrNull(row.updatedAt),
  ];

  if (kind === 'page') {
    cols.push('target');
    vals.push(String(row.target));
  }

  for (const col of TEXT_SLOT_COLS) {
    if (
      Object.prototype.hasOwnProperty.call(row, col) &&
      row[col] !== undefined
    ) {
      cols.push(col);
      if (row[col] === null) {
        vals.push(null);
        nullFields.push(col);
      } else {
        vals.push(String(row[col]));
      }
    }
  }
  for (const col of BOOL_SLOT_COLS) {
    if (
      Object.prototype.hasOwnProperty.call(row, col) &&
      row[col] !== undefined
    ) {
      cols.push(col);
      if (row[col] === null) {
        vals.push(null);
        nullFields.push(col);
      } else {
        vals.push(Boolean(row[col]));
      }
    }
  }

  cols.push('null_fields');
  vals.push(nullFields.length > 0 ? nullFields : null);

  const placeholders = cols.map((col, idx) => {
    const p = `$${idx + 1}`;
    if (col === 'extra') return `${p}::jsonb`;
    if (col === 'created_at' || col === 'updated_at')
      return `${p}::timestamptz`;
    if (col === 'null_fields') return `${p}::text[]`;
    return p;
  });

  await pool.query(
    `INSERT INTO "${schema}"."${table}" (${cols.join(', ')})
     VALUES (${placeholders.join(', ')})`,
    vals,
  );
}

async function readStoredBanners(
  pool: Pool,
  schema: string,
  kind: BannerStore,
): Promise<Row[]> {
  const table = TABLE_OF[kind];
  const targetCol = kind === 'page' ? 'target, ' : '';
  const slotCols = [...TEXT_SLOT_COLS, ...BOOL_SLOT_COLS].join(', ');
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, ${targetCol}market, market_kind, ${slotCols},
            null_fields, extra, version,
            ${utcCol('created_at')}, ${utcCol('updated_at')}
     FROM "${schema}"."${table}"
     ORDER BY seq ASC NULLS LAST, id ASC`,
  );

  return result.rows.map((row) => {
    const nulls = new Set((row.null_fields as string[] | null) ?? []);
    const out: Row = { _id: row.id };
    if (kind === 'page' && row.target !== null) out.target = row.target;
    if (row.market_kind === 'null') out.market = null;
    else if (row.market_kind === 'string' && row.market !== null) {
      out.market = row.market;
    }
    for (const col of [...TEXT_SLOT_COLS, ...BOOL_SLOT_COLS]) {
      if (row[col] !== null && row[col] !== undefined) out[col] = row[col];
      else if (nulls.has(col)) out[col] = null;
    }
    if (row.created_at !== null)
      out.createdAt = new Date(String(row.created_at));
    if (row.updated_at !== null)
      out.updatedAt = new Date(String(row.updated_at));
    if (row.version !== null && row.version !== undefined) {
      out.__v = Number(row.version);
    }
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

describePostgres('PostgresAdminBannersAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('banners');
    brokenSchema = await server.createSchema('bannersbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    const commonBrokenCols = `''::text AS id, ''::text AS market, ''::text AS market_kind,
      ''::text AS start_date, ''::text AS end_date,
      ''::text AS image_1, ''::text AS image_2, ''::text AS image_3, ''::text AS image_4, ''::text AS image_5,
      ''::text AS link_1, ''::text AS link_2, ''::text AS link_3, ''::text AS link_4, ''::text AS link_5,
      ''::text AS link_kind_1, ''::text AS link_kind_2, ''::text AS link_kind_3, ''::text AS link_kind_4, ''::text AS link_kind_5,
      false AS enabled_1, false AS enabled_2, false AS enabled_3, false AS enabled_4, false AS enabled_5,
      ''::text AS start_date_1, ''::text AS start_date_2, ''::text AS start_date_3, ''::text AS start_date_4, ''::text AS start_date_5,
      ''::text AS end_date_1, ''::text AS end_date_2, ''::text AS end_date_3, ''::text AS end_date_4, ''::text AS end_date_5,
      NULL::text[] AS null_fields, 0::integer AS version, NULL::jsonb AS extra, 0::bigint AS seq,
      now() AS created_at, now() AS updated_at`;

    await pool.query(
      `CREATE VIEW "${brokenSchema}".banners AS SELECT ${commonBrokenCols} WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".specific_page_banners AS SELECT ''::text AS target, ${commonBrokenCols} WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".all_brand_banners AS SELECT ${commonBrokenCols} WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminBannersPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminBannersAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".banners, "${schema}".specific_page_banners, "${schema}".all_brand_banners`,
      );
    },
    store: async (kind, ...rows) => {
      for (const row of rows) {
        await seedBannerRow(pool, schema, kind, row);
      }
    },
    stored: async (kind) => readStoredBanners(pool, schema, kind),
    brokenPort: () => new PostgresAdminBannersAdapter(pool, brokenSchema),
  }));

  it('preserves UTC timestamps under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminBannersAdapter(tzPool, schema);
    await pool.query(`TRUNCATE "${schema}".banners`);

    await tzAdapter.writeHomeBanner(
      { by: 'market', market: 'TH' },
      { link_1: 'https://shop.example.invalid/tz' },
    );
    const read = await tzAdapter.homeBanner({ by: 'market', market: 'TH' });
    const storedRows = await readStoredBanners(pool, schema, 'home');
    if (!read) throw new Error('expected homeBanner row');
    expect(read.createdAt).toBeInstanceOf(Date);
    expect((read.createdAt as Date).toISOString()).toBe(
      (storedRows[0].createdAt as Date).toISOString(),
    );
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminBannersAdapter({} as PgPoolConnection, 'Bad-Schema'),
    ).toThrow(/schema/);
  });
});
