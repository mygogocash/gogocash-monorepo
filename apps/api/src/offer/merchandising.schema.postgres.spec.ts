import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

/**
 * #6412 Part 5g: the banner and landing-rail tables, DDL only.
 *
 * There is no port. Each refusal is pinned by SQLSTATE, the constraint name
 * and the rows still stored (a decoy included). Counts are asserted after
 * every insert. MongoDB's `uniq_specific_page_banner_target_market` is a
 * compound sparse index and `target` is required, so every row is keyed and
 * two untagged rows of one target collide; the schema comment that untagged
 * rows stay off the index does not hold. The twin is UNIQUE NULLS NOT
 * DISTINCT with no partial filter. `uniq_banner_home_market` is the only
 * partial key (`WHERE market IS NOT NULL`): a MongoDB sparse index would
 * still index an explicit null, and this one does not.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[merchandising schema] skipped: ${skipReason}`);
}

type Row = Record<string, unknown>;

const TABLES = [
  'banners',
  'all_brand_banners',
  'specific_page_banners',
  'landing_rail_configs',
] as const;
type Table = (typeof TABLES)[number];

const BANNER_TABLES = [
  { table: 'banners', unique: 'uniq_banner_home_market' },
  {
    table: 'all_brand_banners',
    unique: 'uniq_all_brand_banner_home_market',
  },
] as const;

const BANNER_COLUMNS = [
  'id',
  'start_date',
  'end_date',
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
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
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
  'market',
  'market_kind',
  'null_fields',
  'extra',
  'version',
  'created_at',
  'updated_at',
  'seq',
] as const;

const PAGE_COLUMNS = ['id', 'target', ...BANNER_COLUMNS.slice(1)] as const;

const RAIL_COLUMNS = [
  'id',
  'rail_id',
  'market',
  'market_kind',
  'title',
  'emoji',
  'link',
  'card_variant',
  'position',
  'position_text',
  'position_kind',
  'enabled',
  'enabled_text',
  'enabled_kind',
  'brands',
  'brands_desktop',
  'brands_mobile',
  'null_fields',
  'extra',
  'version',
  'created_at',
  'updated_at',
  'seq',
] as const;

const COLUMNS: Record<Table, readonly string[]> = {
  banners: BANNER_COLUMNS,
  all_brand_banners: BANNER_COLUMNS,
  specific_page_banners: PAGE_COLUMNS,
  landing_rail_configs: RAIL_COLUMNS,
};

const JSONB = new Set(['brands', 'brands_desktop', 'brands_mobile', 'extra']);
const TEXT_ARRAYS = new Set(['null_fields']);
const TIMESTAMPS = new Set(['created_at', 'updated_at']);

const CREATED_AT = '2026-10-01T01:02:03.004Z';
const UPDATED_AT = '2026-11-02T04:05:06.007Z';

/** A 24-hex id. `n` is the only byte that changes, so order follows `n`. */
const id = (n: number): string => n.toString(16).padStart(24, '0');

const OFFER_A = 'a'.repeat(24);
const OFFER_B = 'b'.repeat(24);
const OFFER_C = 'c'.repeat(24);
const BRAND_A = 'd'.repeat(24);

function filled(table: Table, partial: Row): Row {
  const row: Row = {};
  for (const column of COLUMNS[table]) {
    if (column === 'seq') continue;
    row[column] = partial[column] ?? null;
  }
  return row;
}

function marketOf(market: string): Row {
  return { market, market_kind: 'string' };
}

function fullBanner(table: Table, n: number, market: string): Row {
  const row: Row = {
    id: id(n),
    ...marketOf(market),
    start_date: `start-${n}`,
    end_date: `end-${n}`,
    created_at: CREATED_AT,
    updated_at: UPDATED_AT,
    version: n,
    extra: { legacy_note: `note-${n}` },
  };
  for (let slot = 1; slot <= 5; slot += 1) {
    row[`link_${slot}`] = `link-${slot}-of-${n}`;
    row[`link_kind_${slot}`] = slot % 2 === 0 ? 'app' : 'external';
    row[`image_${slot}`] = `image-${slot}-of-${n}`;
    row[`enabled_${slot}`] = slot % 2 === 0;
    row[`start_date_${slot}`] = `start-text-${slot}-of-${n}`;
    row[`end_date_${slot}`] = `end-text-${slot}-of-${n}`;
  }
  if (table === 'specific_page_banners') row.target = 'all-brands';
  return row;
}

describeLive(
  'banner and landing-rail tables on PostgreSQL (#6412 Part 5g)',
  () => {
    jest.setTimeout(180_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('merch');
      pool = server.newPool(2);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE ${TABLES.map((table) => `"${schema}"."${table}"`).join(', ')}`,
      );
    });

    async function insert(table: Table, partial: Row): Promise<void> {
      const entries = Object.entries(partial).filter(
        ([, value]) => value !== undefined,
      );
      const columns = entries.map(([column]) => column);
      const values = entries.map(([, value]) => value);
      const placeholders = columns.map((column, index) => {
        if (TIMESTAMPS.has(column)) return `$${index + 1}::timestamptz`;
        if (JSONB.has(column)) {
          if (values[index] !== null)
            values[index] = JSON.stringify(values[index]);
          return `$${index + 1}::jsonb`;
        }
        if (TEXT_ARRAYS.has(column)) return `$${index + 1}::text[]`;
        return `$${index + 1}`;
      });
      await pool.query(
        `INSERT INTO "${schema}"."${table}" (${columns.join(', ')})
       VALUES (${placeholders.join(', ')})`,
        values,
      );
    }

    async function count(table: Table): Promise<number> {
      const result = await pool.query(
        `SELECT count(*)::int AS n FROM "${schema}"."${table}"`,
      );
      return (result.rows[0] as { n: number }).n;
    }

    async function stored(table: Table): Promise<Row[]> {
      const list = COLUMNS[table]
        .filter((column) => column !== 'seq')
        .map((column) =>
          TIMESTAMPS.has(column)
            ? `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${column}`
            : column,
        )
        .join(', ');
      const result = await pool.query(
        `SELECT ${list} FROM "${schema}"."${table}" ORDER BY id`,
      );
      return result.rows as Row[];
    }

    async function expectKept(table: Table, kept: Row[]): Promise<void> {
      const rows = [...kept].sort((left, right) =>
        String(left.id).localeCompare(String(right.id)),
      );
      expect(await count(table)).toBe(rows.length);
      expect(await stored(table)).toEqual(rows);
    }

    async function expectRefusal(
      table: Table,
      partial: Row,
      code: string,
      constraint: string | undefined,
      kept: Row[],
    ): Promise<void> {
      const expected =
        constraint === undefined ? { code } : { code, constraint };
      await expect(insert(table, partial)).rejects.toMatchObject(expected);
      await expectKept(table, kept);
    }

    async function notNullConstraint(
      table: Table,
      column: string,
    ): Promise<string[]> {
      const result = await pool.query(
        `SELECT c.conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_attribute a
           ON a.attrelid = t.oid AND a.attnum = ANY (c.conkey)
        WHERE n.nspname = $1 AND t.relname = $2 AND a.attname = $3
          AND c.contype = 'n'
        ORDER BY c.conname`,
        [schema, table, column],
      );
      return (result.rows as Array<{ conname: string }>).map(
        (row) => row.conname,
      );
    }

    async function idsWhere(
      table: Table,
      column: string,
      value: string,
    ): Promise<string[]> {
      const result = await pool.query(
        `SELECT id FROM "${schema}"."${table}" WHERE ${column} = $1 ORDER BY id`,
        [value],
      );
      return (result.rows as Array<{ id: string }>).map((row) => row.id);
    }

    describe.each(BANNER_TABLES)('$table', ({ table, unique }) => {
      const row = (partial: Row): Row => filled(table, partial);
      const home = (n: number, market?: string): Row => ({
        id: id(n),
        ...(market === undefined ? {} : marketOf(market)),
      });

      it('refuses a second banner of the same market, and keeps the decoy', async () => {
        const decoy = home(1, 'MY');
        const first = home(2, 'TH');
        await insert(table, decoy);
        expect(await count(table)).toBe(1);
        await insert(table, first);
        expect(await count(table)).toBe(2);
        await expectRefusal(table, home(3, 'TH'), '23505', unique, [
          row(decoy),
          row(first),
        ]);
      });

      it('keeps two banners whose market is absent', async () => {
        const first = home(1);
        const second = home(2);
        await insert(table, first);
        await insert(table, second);
        await expectKept(table, [row(first), row(second)]);
      });

      it('keeps two banners whose market is an explicit null: the partial index does not hold it', async () => {
        const first = { id: id(1), market: null, market_kind: 'null' };
        const second = { id: id(2), market: null, market_kind: 'null' };
        await insert(table, first);
        await insert(table, second);
        await expectKept(table, [row(first), row(second)]);
      });

      it('keeps th, TH and THA as three markets, and an equality read returns only TH', async () => {
        const lower = home(1, 'th');
        const upper = home(2, 'TH');
        const longer = home(3, 'THA');
        await insert(table, lower);
        await insert(table, upper);
        await insert(table, longer);
        await expectKept(table, [row(lower), row(upper), row(longer)]);
        expect(await idsWhere(table, 'market', 'TH')).toEqual([id(2)]);
      });

      it('refuses a link kind outside the enum, by that slot check, and keeps the decoy', async () => {
        const decoy = home(1, 'MY');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { ...home(2, 'TH'), link_kind_2: 'nope' },
          '23514',
          `${table}_link_kind_2`,
          [row(decoy)],
        );
      });

      it('refuses a link kind that differs only by letter case', async () => {
        const decoy = home(1, 'MY');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { ...home(2, 'TH'), link_kind_1: 'EXTERNAL' },
          '23514',
          `${table}_link_kind_1`,
          [row(decoy)],
        );
      });

      it.each([1, 2, 3, 4, 5])(
        'refuses link_kind_%s outside the enum',
        async (slot) => {
          const decoy = home(1, 'MY');
          await insert(table, decoy);
          await expectRefusal(
            table,
            { ...home(2, 'TH'), [`link_kind_${slot}`]: 'nope' },
            '23514',
            `${table}_link_kind_${slot}`,
            [row(decoy)],
          );
        },
      );

      it('refuses an id that is not 24 lowercase hex, and keeps the decoy', async () => {
        const decoy = home(1, 'MY');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: 'A'.repeat(24), ...marketOf('TH') },
          '23514',
          `${table}_id_objectid`,
          [row(decoy)],
        );
        await expectRefusal(
          table,
          { id: 'not-an-object-id', ...marketOf('VN') },
          '23514',
          `${table}_id_objectid`,
          [row(decoy)],
        );
      });

      it('stores every column with a value no other column holds, and reads the instants back as text', async () => {
        const banner = fullBanner(table, 4, 'VN');
        await insert(table, banner);
        await expectKept(table, [row(banner)]);
        expect(await stored(table)).toEqual([
          expect.objectContaining({
            link_1: 'link-1-of-4',
            link_kind_2: 'app',
            image_5: 'image-5-of-4',
            enabled_2: true,
            enabled_1: false,
            start_date_3: 'start-text-3-of-4',
            end_date_5: 'end-text-5-of-4',
            created_at: CREATED_AT,
            updated_at: UPDATED_AT,
          }),
        ]);
      });

      it('keeps a banner that omits every optional column, with those columns null, and a later clear of image_1 leaves the rest', async () => {
        const bare = home(1, 'TH');
        await insert(table, bare);
        const storedBare = row(bare);
        await expectKept(table, [storedBare]);
        expect(storedBare.link_1).toBeNull();
        expect(storedBare.link_kind_1).toBeNull();
        expect(storedBare.image_1).toBeNull();
        expect(storedBare.enabled_1).toBeNull();
        expect(storedBare.start_date_1).toBeNull();
        expect(storedBare.created_at).toBeNull();

        const full = fullBanner(table, 2, 'VN');
        await insert(table, full);
        await pool.query(
          `UPDATE "${schema}"."${table}" SET image_1 = NULL WHERE id = $1`,
          [id(2)],
        );
        expect(await count(table)).toBe(2);
        expect(await stored(table)).toEqual([
          storedBare,
          row({ ...full, image_1: null }),
        ]);
      });
    });

    describe('specific_page_banners', () => {
      const table: Table = 'specific_page_banners';
      const row = (partial: Row): Row => filled(table, partial);
      const page = (n: number, target: string, market?: string): Row => ({
        id: id(n),
        target,
        ...(market === undefined ? {} : marketOf(market)),
      });

      it('refuses two untagged rows of one target, and keeps another target', async () => {
        const decoy = page(1, 'all-brands');
        const first = page(2, 'all-shops');
        await insert(table, decoy);
        await insert(table, first);
        expect(await count(table)).toBe(2);
        await expectRefusal(
          table,
          page(3, 'all-shops'),
          '23505',
          'uniq_specific_page_banner_target_market',
          [row(decoy), row(first)],
        );
      });

      it('refuses an explicit null market against an untagged row of the same target', async () => {
        const first = page(1, 'all-shops');
        await insert(table, first);
        await expectRefusal(
          table,
          {
            id: id(2),
            target: 'all-shops',
            market: null,
            market_kind: 'null',
          },
          '23505',
          'uniq_specific_page_banner_target_market',
          [row(first)],
        );
      });

      it('keeps two targets in one market, and one target in two markets', async () => {
        const shopsTh = page(1, 'all-shops', 'TH');
        const brandsTh = page(2, 'all-brands', 'TH');
        const shopsVn = page(3, 'all-shops', 'VN');
        await insert(table, shopsTh);
        await insert(table, brandsTh);
        await insert(table, shopsVn);
        await expectKept(table, [row(shopsTh), row(brandsTh), row(shopsVn)]);
      });

      it('keeps th, TH and THA for one target, and an equality read returns only TH', async () => {
        const lower = page(1, 'all-shops', 'th');
        const upper = page(2, 'all-shops', 'TH');
        const longer = page(3, 'all-shops', 'THA');
        const other = page(4, 'product-discovery', 'TH');
        await insert(table, lower);
        await insert(table, upper);
        await insert(table, longer);
        await insert(table, other);
        await expectKept(table, [
          row(lower),
          row(upper),
          row(longer),
          row(other),
        ]);
        expect(await idsWhere(table, 'market', 'TH')).toEqual([id(2), id(4)]);
      });

      it('refuses a target outside the enum, including a different letter case, and keeps the decoy', async () => {
        const decoy = page(1, 'all-shops', 'TH');
        await insert(table, decoy);
        await expectRefusal(
          table,
          page(2, 'home', 'VN'),
          '23514',
          'specific_page_banners_target',
          [row(decoy)],
        );
        await expectRefusal(
          table,
          page(3, 'All-Shops', 'VN'),
          '23514',
          'specific_page_banners_target',
          [row(decoy)],
        );
      });

      it('refuses an id that is not 24 lowercase hex, and keeps the decoy', async () => {
        const decoy = page(1, 'all-shops', 'TH');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: 'not-an-object-id', target: 'all-brands', ...marketOf('VN') },
          '23514',
          'specific_page_banners_id_objectid',
          [row(decoy)],
        );
      });

      it.each([1, 2, 3, 4, 5])(
        'refuses link_kind_%s outside the enum',
        async (slot) => {
          const decoy = page(1, 'all-shops', 'TH');
          await insert(table, decoy);
          await expectRefusal(
            table,
            { ...page(2, 'all-brands', 'VN'), [`link_kind_${slot}`]: 'nope' },
            '23514',
            `specific_page_banners_link_kind_${slot}`,
            [row(decoy)],
          );
        },
      );

      it('refuses a missing target', async () => {
        const decoy = page(1, 'all-shops', 'TH');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: id(2), ...marketOf('VN') },
          '23502',
          undefined,
          [row(decoy)],
        );
        expect(await notNullConstraint(table, 'target')).toEqual([
          'specific_page_banners_target_not_null',
        ]);
      });

      it('stores every column with a value no other column holds, dates as text and instants as UTC text', async () => {
        const banner = {
          ...fullBanner(table, 7, 'SG'),
          target: 'product-discovery',
        };
        await insert(table, banner);
        await expectKept(table, [row(banner)]);
      });

      it('keeps a page banner that omits every optional column, with those columns null', async () => {
        const bare = page(1, 'all-brands');
        await insert(table, bare);
        const storedBare = row(bare);
        await expectKept(table, [storedBare]);
        expect(storedBare.market).toBeNull();
        expect(storedBare.market_kind).toBeNull();
        expect(storedBare.link_1).toBeNull();
        expect(storedBare.link_kind_1).toBeNull();
      });
    });

    describe('landing_rail_configs', () => {
      const table: Table = 'landing_rail_configs';
      const row = (partial: Row): Row => filled(table, partial);
      const rail = (n: number, railId: string, market?: string): Row => ({
        id: id(n),
        rail_id: railId,
        ...(market === undefined ? {} : marketOf(market)),
      });

      it('refuses two rails with one rail id and no market, and keeps another rail id', async () => {
        const decoy = rail(1, 'other');
        const first = rail(2, 'trending');
        await insert(table, decoy);
        await insert(table, first);
        expect(await count(table)).toBe(2);
        await expectRefusal(
          table,
          rail(3, 'trending'),
          '23505',
          'uniq_railid_market',
          [row(decoy), row(first)],
        );
      });

      it('refuses an explicit null market against an untagged rail of the same rail id', async () => {
        const first = rail(1, 'trending');
        await insert(table, first);
        await expectRefusal(
          table,
          {
            id: id(2),
            rail_id: 'trending',
            market: null,
            market_kind: 'null',
          },
          '23505',
          'uniq_railid_market',
          [row(first)],
        );
      });

      it('keeps one rail id in two markets, and th, TH and THA as three markets', async () => {
        const thailand = rail(1, 'trending', 'TH');
        const vietnam = rail(2, 'trending', 'VN');
        const lower = rail(3, 'travel', 'th');
        const upper = rail(4, 'travel', 'TH');
        const longer = rail(5, 'travel', 'THA');
        await insert(table, thailand);
        await insert(table, vietnam);
        await insert(table, lower);
        await insert(table, upper);
        await insert(table, longer);
        await expectKept(table, [
          row(thailand),
          row(vietnam),
          row(lower),
          row(upper),
          row(longer),
        ]);
        expect(await idsWhere(table, 'market', 'TH')).toEqual([id(1), id(4)]);
      });

      it('refuses an id that is not 24 lowercase hex, and keeps the decoy', async () => {
        const decoy = rail(1, 'trending', 'TH');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: 'not-an-object-id', rail_id: 'other', ...marketOf('VN') },
          '23514',
          'landing_rail_configs_id_objectid',
          [row(decoy)],
        );
      });

      it('refuses a missing rail id, and keeps the decoy', async () => {
        const decoy = rail(1, 'trending', 'TH');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: id(2), ...marketOf('TH') },
          '23502',
          undefined,
          [row(decoy)],
        );
        expect(await notNullConstraint(table, 'rail_id')).toEqual([
          'landing_rail_configs_rail_id_not_null',
        ]);
      });

      it('stores enabled as boolean false, as an explicit null, as absent, and as the string false', async () => {
        const off = {
          ...rail(1, 'off', 'TH'),
          enabled: false,
          enabled_kind: 'boolean',
        };
        const explicit = {
          ...rail(2, 'explicit', 'TH'),
          enabled: null,
          enabled_kind: 'null',
        };
        const absent = rail(3, 'absent', 'TH');
        const text = {
          ...rail(4, 'text', 'TH'),
          enabled_kind: 'string',
          enabled_text: 'false',
        };
        const word = {
          ...rail(5, 'word', 'TH'),
          enabled_kind: 'string',
          enabled_text: 'no',
        };
        await insert(table, off);
        await insert(table, explicit);
        await insert(table, absent);
        await insert(table, text);
        await insert(table, word);
        await expectKept(table, [
          row(off),
          row(explicit),
          row(absent),
          row(text),
          row(word),
        ]);
        const rows = await stored(table);
        expect(rows.map((item) => item.enabled)).toEqual([
          false,
          null,
          null,
          null,
          null,
        ]);
        expect(rows.map((item) => item.enabled_kind)).toEqual([
          'boolean',
          'null',
          null,
          'string',
          'string',
        ]);
        expect(rows.map((item) => item.enabled_text)).toEqual([
          null,
          null,
          null,
          'false',
          'no',
        ]);
      });

      it('stores the three brand lists as different jsonb arrays, an empty list apart from a missing one', async () => {
        const brands = [
          { offerId: OFFER_A, brandId: BRAND_A, cashback: 'cash-only-here' },
        ];
        const desktop = [{ offerId: OFFER_B, cashback: 'desktop-only' }];
        const full = {
          ...rail(1, 'beauty', 'TH'),
          brands,
          brands_desktop: desktop,
          brands_mobile: [],
        };
        const missing = {
          ...rail(2, 'plain', 'VN'),
          brands,
        };
        await insert(table, full);
        await insert(table, missing);
        await expectKept(table, [row(full), row(missing)]);
        const [storedFull, storedMissing] = await stored(table);
        expect(storedFull.brands).toEqual(brands);
        expect(storedFull.brands_desktop).toEqual(desktop);
        expect(storedFull.brands_mobile).toEqual([]);
        expect(storedMissing.brands).toEqual(brands);
        expect(storedMissing.brands_desktop).toBeNull();
        expect(storedMissing.brands_mobile).toBeNull();
      });

      it('refuses a brand list that is not an array, and keeps the decoy', async () => {
        const decoy = rail(1, 'trending', 'TH');
        await insert(table, decoy);
        await expectRefusal(
          table,
          { ...rail(2, 'beauty', 'TH'), brands: { offerId: OFFER_C } },
          '23514',
          'landing_rail_configs_brands_array',
          [row(decoy)],
        );
        await expectRefusal(
          table,
          { ...rail(3, 'desktop', 'VN'), brands_desktop: { offerId: OFFER_C } },
          '23514',
          'landing_rail_configs_brands_desktop_array',
          [row(decoy)],
        );
        await expectRefusal(
          table,
          { ...rail(4, 'mobile', 'MY'), brands_mobile: 'nope' },
          '23514',
          'landing_rail_configs_brands_mobile_array',
          [row(decoy)],
        );
      });

      it('stores every scalar column with a value no other column holds, and reads the instants as UTC text', async () => {
        const full = {
          ...rail(8, 'rail-8', 'SG'),
          title: 'title-only-8',
          emoji: 'emoji-only-8',
          link: 'https://example.test/rail-8',
          card_variant: 'variant-only-8',
          position: 17,
          position_kind: 'number',
          enabled: true,
          enabled_kind: 'boolean',
          version: 8,
          extra: { legacy_note: 'note-only-8' },
          brands: [{ offerId: OFFER_C, cashback: 'list-only-8' }],
          brands_desktop: [{ offerId: OFFER_A, cashback: 'desk-only-8' }],
          brands_mobile: [{ offerId: OFFER_B, cashback: 'mobile-only-8' }],
          created_at: CREATED_AT,
          updated_at: UPDATED_AT,
        };
        await insert(table, full);
        await expectKept(table, [row(full)]);
      });

      it('keeps a rail that omits every optional column, with those columns null rather than a Mongoose default', async () => {
        const bare = rail(1, 'trending');
        await insert(table, bare);
        const storedBare = row(bare);
        await expectKept(table, [storedBare]);
        expect(storedBare.market).toBeNull();
        expect(storedBare.title).toBeNull();
        expect(storedBare.emoji).toBeNull();
        expect(storedBare.link).toBeNull();
        expect(storedBare.card_variant).toBeNull();
        expect(storedBare.position).toBeNull();
        expect(storedBare.enabled).toBeNull();
        expect(storedBare.enabled_kind).toBeNull();
        expect(storedBare.brands).toBeNull();
        expect(storedBare.brands_desktop).toBeNull();
        expect(storedBare.brands_mobile).toBeNull();
      });

      it('clears an optional list on a later write and leaves the other lists', async () => {
        const brands = [{ offerId: OFFER_A, cashback: 'kept' }];
        const desktop = [{ offerId: OFFER_B, cashback: 'cleared' }];
        const full = {
          ...rail(1, 'beauty', 'TH'),
          brands,
          brands_desktop: desktop,
          brands_mobile: [{ offerId: OFFER_C, cashback: 'mobile' }],
        };
        await insert(table, full);
        await pool.query(
          `UPDATE "${schema}"."${table}" SET brands_desktop = NULL WHERE id = $1`,
          [id(1)],
        );
        expect(await count(table)).toBe(1);
        expect(await stored(table)).toEqual([
          row({ ...full, brands_desktop: null }),
        ]);
      });
    });

    const anchored = [
      { table: 'banners' as Table, extra: {} },
      { table: 'all_brand_banners' as Table, extra: {} },
      {
        table: 'specific_page_banners' as Table,
        extra: { target: 'all-shops' },
      },
      {
        table: 'landing_rail_configs' as Table,
        extra: { rail_id: 'trending' },
      },
    ];

    describe.each(anchored)('$table markers and ids', ({ table, extra }) => {
      const kept = (partial: Row) => filled(table, partial);
      const valid = (n: number): Row => ({
        id: id(n),
        ...extra,
        ...marketOf('MY'),
      });

      it('refuses a set market whose kind is null', async () => {
        const decoy = valid(1);
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: id(2), ...extra, market: 'TH', market_kind: null },
          '23514',
          `${table}_market_kind`,
          [kept(decoy)],
        );
      });

      it('refuses a missing market whose kind says string', async () => {
        const decoy = valid(1);
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: id(2), ...extra, market: null, market_kind: 'string' },
          '23514',
          `${table}_market_kind`,
          [kept(decoy)],
        );
      });

      it('refuses a set market whose kind says null', async () => {
        const decoy = valid(1);
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: id(2), ...extra, market: 'TH', market_kind: 'null' },
          '23514',
          `${table}_market_kind`,
          [kept(decoy)],
        );
      });

      it('refuses a second row with the same id', async () => {
        const first = valid(1);
        await insert(table, first);
        await expectRefusal(
          table,
          { ...valid(1), ...marketOf('TH') },
          '23505',
          `${table}_pkey`,
          [kept(first)],
        );
      });

      it('refuses an uppercase id and a 25 character id', async () => {
        const decoy = valid(1);
        await insert(table, decoy);
        await expectRefusal(
          table,
          { id: 'A'.repeat(24), ...extra, ...marketOf('TH') },
          '23514',
          `${table}_id_objectid`,
          [kept(decoy)],
        );
        await expectRefusal(
          table,
          { id: 'a'.repeat(25), ...extra, ...marketOf('VN') },
          '23514',
          `${table}_id_objectid`,
          [kept(decoy)],
        );
      });
    });

    it('refuses a set enabled whose kind is null, a boolean kind on a null, and a null kind on text', async () => {
      const table: Table = 'landing_rail_configs';
      const decoy = {
        id: id(1),
        rail_id: 'kept',
        ...marketOf('MY'),
        enabled: false,
        enabled_kind: 'boolean',
      };
      await insert(table, decoy);
      await expectRefusal(
        table,
        {
          id: id(2),
          rail_id: 'set',
          ...marketOf('TH'),
          enabled: true,
          enabled_kind: null,
        },
        '23514',
        'landing_rail_configs_enabled_kind',
        [filled(table, decoy)],
      );
      await expectRefusal(
        table,
        {
          id: id(3),
          rail_id: 'bool',
          ...marketOf('TH'),
          enabled: null,
          enabled_kind: 'boolean',
        },
        '23514',
        'landing_rail_configs_enabled_kind',
        [filled(table, decoy)],
      );
      await expectRefusal(
        table,
        {
          id: id(4),
          rail_id: 'text',
          ...marketOf('TH'),
          enabled_text: 'false',
          enabled_kind: null,
        },
        '23514',
        'landing_rail_configs_enabled_kind',
        [filled(table, decoy)],
      );
    });

    it('stores 1.5 and 3000000000 as doubles and the string x beside them', async () => {
      const table: Table = 'landing_rail_configs';
      const fraction = {
        id: id(1),
        rail_id: 'fraction',
        ...marketOf('TH'),
        position: 1.5,
        position_kind: 'number',
      };
      const large = {
        id: id(2),
        rail_id: 'large',
        ...marketOf('VN'),
        position: 3000000000,
        position_kind: 'number',
      };
      const text = {
        id: id(3),
        rail_id: 'text',
        ...marketOf('MY'),
        position_text: 'x',
        position_kind: 'string',
      };
      await insert(table, fraction);
      await insert(table, large);
      await insert(table, text);
      await expectKept(table, [
        filled(table, fraction),
        filled(table, large),
        filled(table, text),
      ]);
    });

    it('refuses a set position whose kind is null, a number kind on a null, and a null kind on text', async () => {
      const table: Table = 'landing_rail_configs';
      const decoy = {
        id: id(1),
        rail_id: 'kept',
        ...marketOf('MY'),
        position: 1.5,
        position_kind: 'number',
      };
      await insert(table, decoy);
      await expectRefusal(
        table,
        {
          id: id(2),
          rail_id: 'set',
          ...marketOf('TH'),
          position: 2,
          position_kind: null,
        },
        '23514',
        'landing_rail_configs_position_kind',
        [filled(table, decoy)],
      );
      await expectRefusal(
        table,
        {
          id: id(3),
          rail_id: 'number',
          ...marketOf('TH'),
          position: null,
          position_kind: 'number',
        },
        '23514',
        'landing_rail_configs_position_kind',
        [filled(table, decoy)],
      );
      await expectRefusal(
        table,
        {
          id: id(4),
          rail_id: 'text',
          ...marketOf('TH'),
          position_text: 'x',
          position_kind: null,
        },
        '23514',
        'landing_rail_configs_position_kind',
        [filled(table, decoy)],
      );
    });

    it('keeps a missing image apart from an image written as null', async () => {
      const table: Table = 'banners';
      const missing = { id: id(1), ...marketOf('TH') };
      const cleared = {
        id: id(2),
        ...marketOf('VN'),
        null_fields: ['image_1'],
      };
      await insert(table, missing);
      await insert(table, cleared);
      await expectKept(table, [filled(table, missing), filled(table, cleared)]);
      const rows = await stored(table);
      expect(rows[0].image_1).toBeNull();
      expect(rows[0].null_fields).toBeNull();
      expect(rows[1].image_1).toBeNull();
      expect(rows[1].null_fields).toEqual(['image_1']);
    });

    it('refuses a null_fields name that is not a slot, and a named slot that still holds a value', async () => {
      const table: Table = 'banners';
      const decoy = { id: id(1), ...marketOf('MY') };
      await insert(table, decoy);
      await expectRefusal(
        table,
        { id: id(2), ...marketOf('TH'), null_fields: ['not-a-column'] },
        '23514',
        'banners_null_fields',
        [filled(table, decoy)],
      );
      await expectRefusal(
        table,
        {
          id: id(3),
          ...marketOf('VN'),
          image_1: 'still.png',
          null_fields: ['image_1'],
        },
        '23514',
        'banners_null_fields',
        [filled(table, decoy)],
      );
    });

    it('stores an undeclared target and note on an all-brand banner, and a version', async () => {
      const table: Table = 'all_brand_banners';
      const row = {
        id: id(1),
        ...marketOf('TH'),
        version: 3,
        extra: { target: 'all-brands', legacy_note: 'synthetic' },
      };
      await insert(table, row);
      await expectKept(table, [filled(table, row)]);
    });

    describe.each(anchored)(
      '$table null_fields and extra',
      ({ table, extra }) => {
        const valid = (n: number): Row => ({
          id: id(n),
          ...extra,
          ...marketOf('MY'),
        });

        it('refuses a null_fields name that is not a column of this table', async () => {
          const decoy = valid(1);
          await insert(table, decoy);
          await expectRefusal(
            table,
            { ...valid(2), ...marketOf('TH'), null_fields: ['not-a-column'] },
            '23514',
            `${table}_null_fields`,
            [filled(table, decoy)],
          );
        });

        it('refuses an extra value that is not an object', async () => {
          const decoy = valid(1);
          await insert(table, decoy);
          await expectRefusal(
            table,
            { ...valid(2), ...marketOf('TH'), extra: ['synthetic'] },
            '23514',
            `${table}_extra_object`,
            [filled(table, decoy)],
          );
        });
      },
    );

    it('names every column, with its type and whether it is required', async () => {
      const types: Record<string, string> = {
        id: 'text',
        target: 'text',
        rail_id: 'text',
        start_date: 'text',
        end_date: 'text',
        market: 'text',
        market_kind: 'text',
        null_fields: 'text[]',
        extra: 'jsonb',
        version: 'integer',
        created_at: 'timestamp with time zone',
        updated_at: 'timestamp with time zone',
        title: 'text',
        emoji: 'text',
        link: 'text',
        card_variant: 'text',
        position: 'double precision',
        position_text: 'text',
        position_kind: 'text',
        enabled: 'boolean',
        enabled_text: 'text',
        enabled_kind: 'text',
        brands: 'jsonb',
        brands_desktop: 'jsonb',
        brands_mobile: 'jsonb',
        seq: 'bigint',
      };
      for (let slot = 1; slot <= 5; slot += 1) {
        types[`link_${slot}`] = 'text';
        types[`link_kind_${slot}`] = 'text';
        types[`image_${slot}`] = 'text';
        types[`enabled_${slot}`] = 'boolean';
        types[`start_date_${slot}`] = 'text';
        types[`end_date_${slot}`] = 'text';
      }
      const required = new Set([
        'banners.id',
        'all_brand_banners.id',
        'specific_page_banners.id',
        'specific_page_banners.target',
        'landing_rail_configs.id',
        'landing_rail_configs.rail_id',
      ]);
      for (const table of TABLES) {
        const result = await pool.query(
          `SELECT a.attname AS column,
                  format_type(a.atttypid, a.atttypmod) AS type,
                  a.attnotnull AS notnull
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $1 AND c.relname = $2
              AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY a.attnum`,
          [schema, table],
        );
        expect(result.rows).toEqual(
          COLUMNS[table].map((column) => ({
            column,
            type: types[column],
            notnull: required.has(`${table}.${column}`),
          })),
        );
      }
    });

    it('gives no merchandising column a SQL default', async () => {
      const result = await pool.query(
        `SELECT c.relname AS table, a.attname AS column
         FROM pg_attrdef d
         JOIN pg_attribute a
           ON a.attrelid = d.adrelid AND a.attnum = d.adnum
         JOIN pg_class c ON c.oid = d.adrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname::text = ANY($2::text[])
        ORDER BY 1, 2`,
        [schema, [...TABLES]],
      );
      expect(result.rows).toEqual([]);
    });

    it('collates exact-text keys, enum texts and marker words with C', async () => {
      const result = await pool.query(
        `SELECT c.relname AS table, a.attname AS column, co.collname
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1
          AND c.relname::text = ANY($2::text[])
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND a.attcollation <> ty.typcollation
        ORDER BY 1, 2`,
        [schema, [...TABLES]],
      );
      const expected: Array<{
        table: string;
        column: string;
        collname: string;
      }> = [];
      for (const table of TABLES) {
        for (const column of COLUMNS[table]) {
          if (
            column === 'id' ||
            column === 'market' ||
            column === 'market_kind' ||
            column === 'target' ||
            column === 'rail_id' ||
            column === 'enabled_text' ||
            column === 'enabled_kind' ||
            column === 'position_text' ||
            column === 'position_kind' ||
            column.startsWith('link_kind_')
          ) {
            expected.push({ table, column, collname: 'C' });
          }
        }
      }
      expected.sort(
        (left, right) =>
          left.table.localeCompare(right.table) ||
          left.column.localeCompare(right.column),
      );
      expect(result.rows).toEqual(expected);
    });
  },
);
