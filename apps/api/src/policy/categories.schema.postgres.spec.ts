import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  CATEGORY_ICON_KEYS,
  CATEGORY_LIFECYCLE_STATES,
} from 'src/offer/schemas/category.schema';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

/**
 * #6411 Part 6a: the `categories` table, DDL only. Every CHECK, unique key
 * and default is pinned by the SQLSTATE, the constraint name and the rows
 * left in the table. There is no adapter.
 *
 * The server is the throwaway PostgreSQL 19 `POSTGRES_TEST_BIN` names
 * (`npm run test:pg` sets it). Without that variable the spec skips. Under
 * `GOGOCASH_TEST_PG=1` a missing server fails the file.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[categories schema] skipped: ${skipReason}`);
}

const TABLE = 'categories';
const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** 24 lowercase hex, distinct per n. */
const idOf = (n: number): string => `6428c1${n.toString(16).padStart(18, '0')}`;

const RETIRED_AT = '2026-03-15T17:04:05.123Z';
const PURGE_AFTER = '2026-06-01T00:00:00.456Z';
const CREATED_AT = '2026-01-02T03:04:05.789Z';
const UPDATED_AT = '2026-01-02T03:04:05.012Z';

const IMAGE_ASSET: Record<string, string | number> = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: 'category-media:image',
  owner_attempt_token: 'attempt-image',
  url: 'https://media.example.invalid/categories/image.png',
  bucket: 'synthetic-bucket-image',
  object_key: 'categories/image.png',
  sha256: 'a'.repeat(64),
  original_name: 'image.png',
  content_type: 'image/png',
  uploaded_at: '2026-02-02T02:02:02.002Z',
  width: 640,
  height: 480,
  size_bytes: 1024,
};

const BANNER_ASSET: Record<string, string | number> = {
  provider: 'legacy-unverified',
  ownership: 'legacy-unverified',
  owner_key: 'category-media:banner',
  owner_attempt_token: 'attempt-banner',
  url: 'https://media.example.invalid/categories/banner.png',
  bucket: 'synthetic-bucket-banner',
  object_key: 'categories/banner.png',
  sha256: 'b'.repeat(64),
  original_name: 'banner.png',
  content_type: 'image/webp',
  uploaded_at: '2026-02-03T03:03:03.003Z',
  width: 1280,
  height: 360,
  size_bytes: 2048,
};

const EXACT_TEXT = [
  'id',
  'name',
  'name_normalized',
  'name_normalized_kind',
  'icon_key',
  'icon_key_kind',
  'lifecycle_status',
  'lifecycle_status_kind',
  'revision_text',
  'revision_kind',
  'retired_at_kind',
  'purge_after_text',
  'purge_after_kind',
  'sort_order_kind',
] as const;

type SqlValue = string | number | null;
type Casts = Record<string, string>;

function constraintOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const constraint = (error as { constraint?: unknown }).constraint;
  return typeof constraint === 'string' ? constraint : undefined;
}

describeLive('categories on PostgreSQL (#6411 Part 6a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('categories');
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE "${schema}".${TABLE}`);
  });

  async function rowCount(): Promise<number> {
    const result = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".${TABLE}`,
    );
    return Number(result.rows[0].count);
  }

  async function insert(
    row: Record<string, SqlValue>,
    casts: Casts = {},
  ): Promise<unknown> {
    const names = Object.keys(row);
    const sql = `INSERT INTO "${schema}".${TABLE} (${names
      .map((name) => `"${name}"`)
      .join(', ')}) VALUES (${names
      .map((name, index) => `$${index + 1}${casts[name] ?? ''}`)
      .join(', ')})`;
    try {
      await pool.query(
        sql,
        names.map((name) => row[name]),
      );
      return undefined;
    } catch (error) {
      return error;
    }
  }

  async function expectRefused(
    error: unknown,
    code: string,
    constraint: string,
    count: number,
  ): Promise<void> {
    expect(sqlStateOf(error)).toBe(code);
    expect(constraintOf(error)).toBe(constraint);
    expect(await rowCount()).toBe(count);
  }

  function timeSelect(column: string): string {
    return `to_char(${column} AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS ${column}`;
  }

  it('stores exact-text keys with collation C', async () => {
    const result = await pool.query<{
      attname: string;
      collname: string | null;
    }>(
      `SELECT a.attname, c.collname
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_collation c ON c.oid = a.attcollation
        WHERE n.nspname = $1
          AND t.relname = $2
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND a.attname = ANY($3::text[])
        ORDER BY a.attname`,
      [schema, TABLE, [...EXACT_TEXT]],
    );
    expect(result.rows).toEqual(
      [...EXACT_TEXT].sort().map((attname) => ({ attname, collname: 'C' })),
    );
  });

  it('builds name_1, the partial normalized-name index and lifecycle_status_1', async () => {
    const result = await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = $1 AND tablename = $2
        ORDER BY indexname`,
      [schema, TABLE],
    );
    const byName = new Map(
      result.rows.map((row) => [row.indexname, row.indexdef]),
    );
    expect([...byName.keys()].sort()).toEqual(
      [
        'categories_pkey',
        'lifecycle_status_1',
        'name_1',
        'policy_category_name_normalized_v2',
      ].sort(),
    );
    expect(byName.get('name_1')).toContain('UNIQUE');
    expect(byName.get('policy_category_name_normalized_v2')).toContain(
      'WHERE (name_normalized IS NOT NULL)',
    );
    expect(byName.get('lifecycle_status_1')).toMatch(
      /USING btree \(lifecycle_status\)$/,
    );
    expect(byName.get('lifecycle_status_1')).not.toContain('UNIQUE');
  });

  it('counts a row, refuses a second Food on name_1, and keeps food and Foods', async () => {
    expect(await rowCount()).toBe(0);
    expect(await insert({ id: idOf(1), name: 'Food' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({ id: idOf(2), name: 'Food' }),
      '23505',
      'name_1',
      1,
    );
    expect(await insert({ id: idOf(3), name: 'food' })).toBeUndefined();
    expect(await rowCount()).toBe(2);
    expect(await insert({ id: idOf(4), name: 'Foods' })).toBeUndefined();
    expect(await rowCount()).toBe(3);
    const names = await pool.query<{ name: string }>(
      `SELECT name FROM "${schema}".${TABLE} ORDER BY name`,
    );
    expect(names.rows.map((row) => row.name)).toEqual([
      'Food',
      'Foods',
      'food',
    ]);
  });

  it('stores one nameless category, refuses a second on name_1, and refuses an empty name', async () => {
    expect(await insert({ id: idOf(5), name: 'Kept' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({ id: idOf(6), name: '' }),
      '23514',
      'categories_name_present',
      1,
    );
    expect(await insert({ id: idOf(7), name: null })).toBeUndefined();
    expect(await rowCount()).toBe(2);
    const stored = await pool.query<{ name: string | null }>(
      `SELECT name FROM "${schema}".${TABLE} WHERE id = $1`,
      [idOf(7)],
    );
    expect(stored.rows).toEqual([{ name: null }]);
    await expectRefused(
      await insert({ id: idOf(14), name: null }),
      '23505',
      'name_1',
      2,
    );
  });

  it('keeps two legacy rows with no name_normalized and refuses a second empty one', async () => {
    expect(await insert({ id: idOf(8), name: 'Legacy One' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    expect(await insert({ id: idOf(9), name: 'Legacy Two' })).toBeUndefined();
    expect(await rowCount()).toBe(2);
    expect(
      await insert({
        id: idOf(10),
        name: 'Blank One',
        name_normalized: '',
        name_normalized_kind: 'string',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(3);
    await expectRefused(
      await insert({
        id: idOf(11),
        name: 'Blank Two',
        name_normalized: '',
        name_normalized_kind: 'string',
      }),
      '23505',
      'policy_category_name_normalized_v2',
      3,
    );
    expect(
      await insert({
        id: idOf(12),
        name: 'Food Normalized',
        name_normalized: 'food',
        name_normalized_kind: 'string',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(4);
    await expectRefused(
      await insert({
        id: idOf(13),
        name: 'Food Again',
        name_normalized: 'food',
        name_normalized_kind: 'string',
      }),
      '23505',
      'policy_category_name_normalized_v2',
      4,
    );
  });

  it('accepts every icon key and refuses gadgets unless it is stored raw', async () => {
    for (const [index, icon] of CATEGORY_ICON_KEYS.entries()) {
      expect(
        await insert({
          id: idOf(20 + index),
          name: `Icon ${icon}`,
          icon_key: icon,
          icon_key_kind: 'enum',
        }),
      ).toBeUndefined();
      expect(await rowCount()).toBe(index + 1);
    }
    await expectRefused(
      await insert({
        id: idOf(40),
        name: 'Gadgets Enum',
        icon_key: 'gadgets',
        icon_key_kind: 'enum',
      }),
      '23514',
      'categories_icon_key',
      CATEGORY_ICON_KEYS.length,
    );
    expect(
      await insert({
        id: idOf(41),
        name: 'Gadgets Raw',
        icon_key: 'gadgets',
        icon_key_kind: 'raw',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(CATEGORY_ICON_KEYS.length + 1);
    const stored = await pool.query<{
      icon_key: string;
      icon_key_kind: string;
    }>(
      `SELECT icon_key, icon_key_kind
         FROM "${schema}".${TABLE}
        WHERE id = $1`,
      [idOf(41)],
    );
    expect(stored.rows).toEqual([
      { icon_key: 'gadgets', icon_key_kind: 'raw' },
    ]);
  });

  it('defaults lifecycle_status to active and revision to 1', async () => {
    expect(await insert({ id: idOf(50), name: 'Defaults' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    const stored = await pool.query<{
      lifecycle_status: string;
      lifecycle_status_kind: string;
      revision: number;
      revision_kind: string;
      revision_text: string | null;
    }>(
      `SELECT lifecycle_status, lifecycle_status_kind, revision, revision_kind, revision_text
         FROM "${schema}".${TABLE}
        WHERE id = $1`,
      [idOf(50)],
    );
    expect(stored.rows).toEqual([
      {
        lifecycle_status: 'active',
        lifecycle_status_kind: 'enum',
        revision: 1,
        revision_kind: 'number',
        revision_text: null,
      },
    ]);
  });

  it('accepts each lifecycle state and refuses Active, a blank and a spaced status on the enum kind', async () => {
    for (const [index, status] of CATEGORY_LIFECYCLE_STATES.entries()) {
      expect(
        await insert({
          id: idOf(51 + index),
          name: `Status ${status}`,
          lifecycle_status: status,
          lifecycle_status_kind: 'enum',
        }),
      ).toBeUndefined();
      expect(await rowCount()).toBe(index + 1);
    }
    const refused = ['Active', 'ACTIVE', '', ' active', 'active '];
    let count = CATEGORY_LIFECYCLE_STATES.length;
    for (const [index, status] of refused.entries()) {
      await expectRefused(
        await insert({
          id: idOf(60 + index),
          name: `Refused ${index}`,
          lifecycle_status: status,
          lifecycle_status_kind: 'enum',
        }),
        '23514',
        'categories_lifecycle_status',
        count,
      );
      expect(
        await insert({
          id: idOf(70 + index),
          name: `Raw ${index}`,
          lifecycle_status: status,
          lifecycle_status_kind: 'raw',
        }),
      ).toBeUndefined();
      count += 1;
      expect(await rowCount()).toBe(count);
    }
    const raw = await pool.query<{ lifecycle_status: string }>(
      `SELECT lifecycle_status
         FROM "${schema}".${TABLE}
        WHERE lifecycle_status_kind = 'raw'
        ORDER BY name`,
    );
    expect(raw.rows.map((row) => row.lifecycle_status)).toEqual([
      'Active',
      'ACTIVE',
      '',
      ' active',
      'active ',
    ]);
  });

  it('keeps a stored null lifecycle apart from a missing one', async () => {
    expect(
      await insert({
        id: idOf(80),
        name: 'Missing Status',
        lifecycle_status: null,
        lifecycle_status_kind: null,
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    expect(
      await insert({
        id: idOf(81),
        name: 'Null Status',
        lifecycle_status: null,
        lifecycle_status_kind: 'null',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(2);
    const stored = await pool.query<{
      name: string;
      lifecycle_status: string | null;
      lifecycle_status_kind: string | null;
    }>(
      `SELECT name, lifecycle_status, lifecycle_status_kind
         FROM "${schema}".${TABLE}
        ORDER BY name`,
    );
    expect(stored.rows).toEqual([
      {
        name: 'Missing Status',
        lifecycle_status: null,
        lifecycle_status_kind: null,
      },
      {
        name: 'Null Status',
        lifecycle_status: null,
        lifecycle_status_kind: 'null',
      },
    ]);
  });

  it('refuses revision 0 on the number kind, stores it raw, and keeps text 1 apart from number 1', async () => {
    expect(
      await insert({ id: idOf(82), name: 'Revision One' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({ id: idOf(83), name: 'Revision Zero', revision: 0 }),
      '23514',
      'categories_revision',
      1,
    );
    expect(
      await insert({
        id: idOf(84),
        name: 'Revision Zero Raw',
        revision: 0,
        revision_kind: 'raw',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(2);
    expect(
      await insert({
        id: idOf(85),
        name: 'Revision Text',
        revision: null,
        revision_text: '1',
        revision_kind: 'string',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(3);
    expect(
      await insert({
        id: idOf(86),
        name: 'Revision Fraction',
        revision: 2.5,
        revision_kind: 'number',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(4);
    const stored = await pool.query<{
      name: string;
      revision: number | null;
      revision_text: string | null;
      revision_kind: string;
    }>(
      `SELECT name, revision, revision_text, revision_kind
         FROM "${schema}".${TABLE}
        ORDER BY name`,
    );
    expect(stored.rows).toEqual([
      {
        name: 'Revision Fraction',
        revision: 2.5,
        revision_text: null,
        revision_kind: 'number',
      },
      {
        name: 'Revision One',
        revision: 1,
        revision_text: null,
        revision_kind: 'number',
      },
      {
        name: 'Revision Text',
        revision: null,
        revision_text: '1',
        revision_kind: 'string',
      },
      {
        name: 'Revision Zero Raw',
        revision: 0,
        revision_text: null,
        revision_kind: 'raw',
      },
    ]);
  });

  it('refuses an id that is not 24 lowercase hex, and a second copy of one that is', async () => {
    expect(await insert({ id: idOf(90), name: 'Hex' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({ id: idOf(90), name: 'Hex Again' }),
      '23505',
      'categories_pkey',
      1,
    );
    await expectRefused(
      await insert({ id: 'not-an-objectid', name: 'Short' }),
      '23514',
      'categories_id_objectid',
      1,
    );
    await expectRefused(
      await insert({ id: idOf(91).toUpperCase(), name: 'Upper' }),
      '23514',
      'categories_id_objectid',
      1,
    );
  });

  it('keeps sort_order 1.5, -1, a stored null and a missing order apart, and refuses NaN', async () => {
    expect(
      await insert({
        id: idOf(92),
        name: 'Placed Fraction',
        sort_order: 1.5,
        sort_order_kind: 'number',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    expect(
      await insert({
        id: idOf(93),
        name: 'Placed Negative',
        sort_order: -1,
        sort_order_kind: 'number',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(2);
    expect(
      await insert({
        id: idOf(94),
        name: 'Stored Null Order',
        sort_order: null,
        sort_order_kind: 'null',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(3);
    expect(
      await insert({ id: idOf(95), name: 'Missing Order' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(4);
    await expectRefused(
      await insert({
        id: idOf(96),
        name: 'Not a Number',
        sort_order: Number.NaN,
        sort_order_kind: 'number',
      }),
      '23514',
      'categories_sort_order',
      4,
    );
    const stored = await pool.query<{
      name: string;
      sort_order: number | null;
      sort_order_kind: string | null;
    }>(
      `SELECT name, sort_order, sort_order_kind
         FROM "${schema}".${TABLE}
        ORDER BY name`,
    );
    expect(stored.rows).toEqual([
      {
        name: 'Missing Order',
        sort_order: null,
        sort_order_kind: null,
      },
      {
        name: 'Placed Fraction',
        sort_order: 1.5,
        sort_order_kind: 'number',
      },
      {
        name: 'Placed Negative',
        sort_order: -1,
        sort_order_kind: 'number',
      },
      {
        name: 'Stored Null Order',
        sort_order: null,
        sort_order_kind: 'null',
      },
    ]);
  });

  it('reads every column back, then clears the optional ones', async () => {
    const casts: Casts = {
      retired_at: '::timestamptz',
      purge_after: '::timestamptz',
      image: '::jsonb',
      banner: '::jsonb',
      image_asset: '::jsonb',
      banner_asset: '::jsonb',
      extra: '::jsonb',
      created_at: '::timestamptz',
      updated_at: '::timestamptz',
    };
    expect(
      await insert(
        {
          id: idOf(100),
          name: 'Distinguished',
          name_normalized: 'distinguished-name',
          name_normalized_kind: 'string',
          icon_key: 'pets',
          icon_key_kind: 'enum',
          lifecycle_status: 'retired',
          lifecycle_status_kind: 'enum',
          revision: 4,
          revision_text: null,
          revision_kind: 'number',
          retired_at: RETIRED_AT,
          retired_at_kind: 'date',
          purge_after: PURGE_AFTER,
          purge_after_kind: 'date',
          image: JSON.stringify(
            'https://media.example.invalid/categories/image-only.png',
          ),
          banner: JSON.stringify(8),
          image_asset: JSON.stringify(IMAGE_ASSET),
          banner_asset: JSON.stringify(BANNER_ASSET),
          sort_order: 1.5,
          sort_order_kind: 'number',
          extra: JSON.stringify({ synthetic_unschemed: 'kept-100' }),
          created_at: CREATED_AT,
          updated_at: UPDATED_AT,
        },
        casts,
      ),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);

    const assetSelect = (
      column: string,
      asset: Record<string, string | number>,
    ) =>
      Object.keys(asset)
        .map((key) => `${column}->>'${key}' AS ${column}_${key}`)
        .join(', ');
    const stored = await pool.query(
      `SELECT name, name_normalized, name_normalized_kind, icon_key, icon_key_kind,
              lifecycle_status, lifecycle_status_kind,
              revision, revision_text, revision_kind,
              ${timeSelect('retired_at')}, retired_at_kind,
              ${timeSelect('purge_after')}, purge_after_text, purge_after_kind,
              CASE
                WHEN image IS NULL THEN 'missing'
                ELSE jsonb_typeof(image) || ':' || (image #>> '{}')
              END AS image,
              CASE
                WHEN banner IS NULL THEN 'missing'
                ELSE jsonb_typeof(banner) || ':' || (banner #>> '{}')
              END AS banner,
              ${assetSelect('image_asset', IMAGE_ASSET)},
              ${assetSelect('banner_asset', BANNER_ASSET)},
              sort_order, sort_order_kind,
              extra->>'synthetic_unschemed' AS extra_note,
              ${timeSelect('created_at')},
              ${timeSelect('updated_at')}
         FROM "${schema}".${TABLE}
        WHERE id = $1`,
      [idOf(100)],
    );
    const expectedAssets = (
      prefix: string,
      asset: Record<string, string | number>,
    ) =>
      Object.fromEntries(
        Object.entries(asset).map(([key, value]) => [
          `${prefix}_${key}`,
          String(value),
        ]),
      );
    expect(stored.rows).toEqual([
      {
        name: 'Distinguished',
        name_normalized: 'distinguished-name',
        name_normalized_kind: 'string',
        icon_key: 'pets',
        icon_key_kind: 'enum',
        lifecycle_status: 'retired',
        lifecycle_status_kind: 'enum',
        revision: 4,
        revision_text: null,
        revision_kind: 'number',
        retired_at: RETIRED_AT,
        retired_at_kind: 'date',
        purge_after: PURGE_AFTER,
        purge_after_text: null,
        purge_after_kind: 'date',
        image: 'string:https://media.example.invalid/categories/image-only.png',
        banner: 'number:8',
        ...expectedAssets('image_asset', IMAGE_ASSET),
        ...expectedAssets('banner_asset', BANNER_ASSET),
        sort_order: 1.5,
        sort_order_kind: 'number',
        extra_note: 'kept-100',
        created_at: CREATED_AT,
        updated_at: UPDATED_AT,
      },
    ]);

    await pool.query(
      `UPDATE "${schema}".${TABLE}
          SET name_normalized = NULL,
              name_normalized_kind = NULL,
              icon_key = NULL,
              icon_key_kind = NULL,
              lifecycle_status = NULL,
              lifecycle_status_kind = NULL,
              revision = NULL,
              revision_text = NULL,
              revision_kind = NULL,
              retired_at = NULL,
              retired_at_kind = NULL,
              purge_after = NULL,
              purge_after_text = NULL,
              purge_after_kind = NULL,
              image = NULL,
              banner = NULL,
              image_asset = NULL,
              banner_asset = NULL,
              sort_order = NULL,
              sort_order_kind = NULL,
              extra = NULL,
              created_at = NULL,
              updated_at = NULL
        WHERE id = $1`,
      [idOf(100)],
    );
    expect(await rowCount()).toBe(1);
    const cleared = await pool.query(
      `SELECT name, name_normalized, name_normalized_kind, icon_key, icon_key_kind,
              lifecycle_status, lifecycle_status_kind,
              revision, revision_text, revision_kind,
              retired_at, retired_at_kind,
              purge_after, purge_after_text, purge_after_kind,
              image, banner, image_asset, banner_asset,
              sort_order, sort_order_kind, extra, created_at, updated_at
         FROM "${schema}".${TABLE}
        WHERE id = $1`,
      [idOf(100)],
    );
    expect(cleared.rows).toEqual([
      {
        name: 'Distinguished',
        name_normalized: null,
        name_normalized_kind: null,
        icon_key: null,
        icon_key_kind: null,
        lifecycle_status: null,
        lifecycle_status_kind: null,
        revision: null,
        revision_text: null,
        revision_kind: null,
        retired_at: null,
        retired_at_kind: null,
        purge_after: null,
        purge_after_text: null,
        purge_after_kind: null,
        image: null,
        banner: null,
        image_asset: null,
        banner_asset: null,
        sort_order: null,
        sort_order_kind: null,
        extra: null,
        created_at: null,
        updated_at: null,
      },
    ]);
  });

  it('refuses an image or banner that is an object, and an asset that is an array', async () => {
    expect(await insert({ id: idOf(101), name: 'Media Kept' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert(
        {
          id: idOf(102),
          name: 'Image Object',
          image: JSON.stringify({ url: 'https://media.example.invalid/x' }),
        },
        { image: '::jsonb' },
      ),
      '23514',
      'categories_image',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(103),
          name: 'Banner Array',
          banner: JSON.stringify(['https://media.example.invalid/y']),
        },
        { banner: '::jsonb' },
      ),
      '23514',
      'categories_banner',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(104),
          name: 'Asset Array',
          image_asset: JSON.stringify([IMAGE_ASSET]),
        },
        { image_asset: '::jsonb' },
      ),
      '23514',
      'categories_image_asset',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(105),
          name: 'Banner Asset Text',
          banner_asset: JSON.stringify('not-an-object'),
        },
        { banner_asset: '::jsonb' },
      ),
      '23514',
      'categories_banner_asset',
      1,
    );
    expect(
      await insert(
        {
          id: idOf(106),
          name: 'Json Null Image',
          image: 'null',
          banner: 'null',
        },
        { image: '::jsonb', banner: '::jsonb' },
      ),
    ).toBeUndefined();
    expect(await rowCount()).toBe(2);
    const stored = await pool.query<{ image: string; banner: string }>(
      `SELECT CASE
                WHEN image IS NULL THEN 'missing'
                ELSE jsonb_typeof(image)
              END AS image,
              CASE
                WHEN banner IS NULL THEN 'missing'
                ELSE jsonb_typeof(banner)
              END AS banner
         FROM "${schema}".${TABLE}
        WHERE id = $1`,
      [idOf(106)],
    );
    expect(stored.rows).toEqual([{ image: 'null', banner: 'null' }]);
  });

  it('keeps a stored null retired_at apart from a missing one', async () => {
    expect(
      await insert({ id: idOf(110), name: 'No Retired At' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    expect(
      await insert({
        id: idOf(111),
        name: 'Null Retired At',
        retired_at: null,
        retired_at_kind: 'null',
        purge_after: null,
        purge_after_kind: 'null',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(2);
    const stored = await pool.query<{
      name: string;
      retired_at_kind: string | null;
      purge_after_kind: string | null;
    }>(
      `SELECT name, retired_at_kind, purge_after_kind
         FROM "${schema}".${TABLE}
        ORDER BY id`,
    );
    expect(stored.rows).toEqual([
      {
        name: 'No Retired At',
        retired_at_kind: null,
        purge_after_kind: null,
      },
      {
        name: 'Null Retired At',
        retired_at_kind: 'null',
        purge_after_kind: 'null',
      },
    ]);
  });

  it('keeps a stored null name_normalized apart from a missing one', async () => {
    expect(
      await insert({ id: idOf(140), name: 'Missing Norm' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    expect(
      await insert({
        id: idOf(141),
        name: 'Null Norm',
        name_normalized: null,
        name_normalized_kind: 'null',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(2);
    const stored = await pool.query<{
      name: string;
      name_normalized: string | null;
      name_normalized_kind: string | null;
    }>(
      `SELECT name, name_normalized, name_normalized_kind
         FROM "${schema}".${TABLE}
        ORDER BY name`,
    );
    expect(stored.rows).toEqual([
      {
        name: 'Missing Norm',
        name_normalized: null,
        name_normalized_kind: null,
      },
      {
        name: 'Null Norm',
        name_normalized: null,
        name_normalized_kind: 'null',
      },
    ]);
  });

  it('refuses a value whose kind is missing and a kind whose value is missing', async () => {
    expect(await insert({ id: idOf(142), name: 'Anchor' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({
        id: idOf(143),
        name: 'Icon No Kind',
        icon_key: 'gadgets',
      }),
      '23514',
      'categories_icon_key',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(144),
        name: 'Icon Enum Empty',
        icon_key: null,
        icon_key_kind: 'enum',
      }),
      '23514',
      'categories_icon_key',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(145),
        name: 'Norm No Kind',
        name_normalized: 'food',
      }),
      '23514',
      'categories_name_normalized',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(146),
        name: 'Norm String Empty',
        name_normalized: null,
        name_normalized_kind: 'string',
      }),
      '23514',
      'categories_name_normalized',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(147),
        name: 'Status Enum Empty',
        lifecycle_status: null,
        lifecycle_status_kind: 'enum',
      }),
      '23514',
      'categories_lifecycle_status',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(148),
        name: 'Revision Number Empty',
        revision: null,
        revision_kind: 'number',
      }),
      '23514',
      'categories_revision',
      1,
    );
    await expectRefused(
      await insert({ id: idOf(149), name: 'Order No Kind', sort_order: 3 }),
      '23514',
      'categories_sort_order',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(150),
        name: 'Order Number Empty',
        sort_order: null,
        sort_order_kind: 'number',
      }),
      '23514',
      'categories_sort_order',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(151),
          name: 'Retired No Kind',
          retired_at: RETIRED_AT,
        },
        { retired_at: '::timestamptz' },
      ),
      '23514',
      'categories_retired_at',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(152),
          name: 'Purge No Kind',
          purge_after: PURGE_AFTER,
        },
        { purge_after: '::timestamptz' },
      ),
      '23514',
      'categories_purge_after',
      1,
    );
  });

  it('refuses a retired_at that is not missing, stored null, or a date', async () => {
    expect(
      await insert({ id: idOf(153), name: 'Retired Anchor' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({
        id: idOf(154),
        name: 'Date Kind Empty',
        retired_at: null,
        retired_at_kind: 'date',
      }),
      '23514',
      'categories_retired_at',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(155),
          name: 'Null Kind With Date',
          retired_at: RETIRED_AT,
          retired_at_kind: 'null',
        },
        { retired_at: '::timestamptz' },
      ),
      '23514',
      'categories_retired_at',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(156),
          name: 'Unknown Retired Kind',
          retired_at: RETIRED_AT,
          retired_at_kind: 'other',
        },
        { retired_at: '::timestamptz' },
      ),
      '23514',
      'categories_retired_at',
      1,
    );
  });

  it('stores a text purge_after and refuses a pair that is not one stored shape', async () => {
    expect(
      await insert({ id: idOf(157), name: 'Purge Anchor' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({
        id: idOf(158),
        name: 'Purge Date Empty',
        purge_after: null,
        purge_after_kind: 'date',
      }),
      '23514',
      'categories_purge_after',
      1,
    );
    await expectRefused(
      await insert(
        {
          id: idOf(159),
          name: 'Purge Null Kind With Date',
          purge_after: PURGE_AFTER,
          purge_after_kind: 'null',
        },
        { purge_after: '::timestamptz' },
      ),
      '23514',
      'categories_purge_after',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(160),
        name: 'Unknown Purge Kind',
        purge_after_text: '2026-11-20T05:00:00.000Z',
        purge_after_kind: 'other',
      }),
      '23514',
      'categories_purge_after',
      1,
    );
    expect(
      await insert({
        id: idOf(161),
        name: 'Text Retention',
        purge_after: null,
        purge_after_text: '2026-11-20T05:00:00.000Z',
        purge_after_kind: 'text',
      }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(2);
    const stored = await pool.query<{
      purge_after: string | null;
      purge_after_text: string | null;
      purge_after_kind: string;
    }>(
      `SELECT purge_after::text AS purge_after, purge_after_text, purge_after_kind
         FROM "${schema}".${TABLE}
        WHERE id = $1`,
      [idOf(161)],
    );
    expect(stored.rows).toEqual([
      {
        purge_after: null,
        purge_after_text: '2026-11-20T05:00:00.000Z',
        purge_after_kind: 'text',
      },
    ]);
  });

  it('refuses an extra value that is not an object', async () => {
    expect(
      await insert({ id: idOf(162), name: 'Extra Anchor' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert(
        {
          id: idOf(163),
          name: 'Extra Array',
          extra: JSON.stringify(['kept']),
        },
        { extra: '::jsonb' },
      ),
      '23514',
      'categories_extra',
      1,
    );
  });

  it('refuses a raw icon or status that is already in the enum', async () => {
    expect(await insert({ id: idOf(164), name: 'Raw Anchor' })).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({
        id: idOf(165),
        name: 'Raw Food Icon',
        icon_key: 'food',
        icon_key_kind: 'raw',
      }),
      '23514',
      'categories_icon_key',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(166),
        name: 'Raw Active Status',
        lifecycle_status: 'active',
        lifecycle_status_kind: 'raw',
      }),
      '23514',
      'categories_lifecycle_status',
      1,
    );
  });

  it('refuses NaN on a number revision, a raw revision of 5, and a string revision that also has a number', async () => {
    expect(
      await insert({ id: idOf(167), name: 'Revision Anchor' }),
    ).toBeUndefined();
    expect(await rowCount()).toBe(1);
    await expectRefused(
      await insert({
        id: idOf(168),
        name: 'Revision NaN',
        revision: Number.NaN,
        revision_kind: 'number',
      }),
      '23514',
      'categories_revision',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(169),
        name: 'Raw Five',
        revision: 5,
        revision_kind: 'raw',
      }),
      '23514',
      'categories_revision',
      1,
    );
    await expectRefused(
      await insert({
        id: idOf(170),
        name: 'String And Number',
        revision: 1,
        revision_text: '1',
        revision_kind: 'string',
      }),
      '23514',
      'categories_revision',
      1,
    );
  });

  describe.each(['Asia/Bangkok', 'UTC'])(
    'keeps the instants with TimeZone %s',
    (zone) => {
      it('reads retired_at, purge_after and the timestamps as the same UTC instant', async () => {
        const client: PoolClient = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL TIME ZONE '${zone}'`);
          await client.query(
            `INSERT INTO "${schema}".${TABLE}
               (id, name, retired_at, retired_at_kind, purge_after, purge_after_kind,
                created_at, updated_at)
             VALUES ($1, $2, $3::timestamptz, 'date', $4::timestamptz, 'date',
                     $5::timestamptz, $6::timestamptz)`,
            [
              idOf(120),
              `Zone ${zone}`,
              RETIRED_AT,
              PURGE_AFTER,
              CREATED_AT,
              UPDATED_AT,
            ],
          );
          const count = await client.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM "${schema}".${TABLE}`,
          );
          expect(count.rows[0].count).toBe('1');
          const stored = await client.query(
            `SELECT ${timeSelect('retired_at')}, ${timeSelect('purge_after')},
                    ${timeSelect('created_at')}, ${timeSelect('updated_at')}
               FROM "${schema}".${TABLE}
              WHERE id = $1`,
            [idOf(120)],
          );
          expect(stored.rows).toEqual([
            {
              retired_at: RETIRED_AT,
              purge_after: PURGE_AFTER,
              created_at: CREATED_AT,
              updated_at: UPDATED_AT,
            },
          ]);
          await client.query('ROLLBACK');
        } finally {
          client.release();
        }
      });
    },
  );
});
