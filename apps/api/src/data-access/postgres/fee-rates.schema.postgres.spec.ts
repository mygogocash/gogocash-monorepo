import type { Schema, SchemaType } from 'mongoose';
import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { applyAllMigrations } from './money-core.testing';

/**
 * #6420 Part 1a: the `fee_rates` table, DDL only. Every CHECK, the primary
 * key, the presence markers and the absence of a column default are pinned
 * by the SQLSTATE, the constraint name and the rows left behind. There is
 * no port in this Part, so there is no sentinel and no second store.
 *
 * A bare MongoDB `findOne()` returns the oldest stored row. `row_id` is
 * that order. This spec stores the higher id first and expects that row.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[fee_rates schema] skipped: ${skipReason}`);
}

const ID_LOW = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const ID_HIGH = 'ffffffffffffffffffffffff';
const CREATED_AT = '2026-11-29T00:45:30.123+07:00';
const UPDATED_AT = new Date('2026-01-02T00:00:00.000Z').toISOString();
const CREATED_AT_UTC = '2026-11-28T17:45:30.123Z';
const UPDATED_AT_UTC = '2026-01-02T00:00:00.000Z';

const EXACT_COLUMNS = [
  'system',
  'store',
  'minimum_withdraw',
  'minimum_withdraw_thb',
  'minimum_withdraw_usd',
  'fee_withdraw_thb',
  'fee_withdraw_usd',
  'max_cap',
  'global_max_cap_percent',
  'global_max_cap_amount',
  'global_withdraw_fee',
  'global_minimum_withdraw',
  'referral_bonus_percent',
] as const;

const MARKER_OF: Partial<Record<(typeof EXACT_COLUMNS)[number], string>> = {
  system: 'system_stored',
  max_cap: 'max_cap_stored',
  referral_bonus_percent: 'referral_bonus_percent_stored',
};

/** A region whose every key differs from the fee row's own columns. */
const REGION = {
  id: 'region-1',
  countryCode: 'th',
  currency: 'usdx',
  feeWithdraw: 31.5,
  minimumWithdraw: 32.5,
  max_cap_mode: 'fixed',
  max_cap_percent: 33.5,
  max_cap_amount: 34.5,
  max_cap_currency: 'eurx',
};

const BARE_REGION = {
  id: 'region-bare',
  countryCode: 'jp',
  currency: 'jpy',
  feeWithdraw: 1,
  minimumWithdraw: 2,
};

type Kind = 'column' | 'jsonb-key' | 'exclusion';

interface PathRow {
  path: string;
  kind: Kind;
  /** Column, or the jsonb column a key lives in. */
  column: string | null;
  /** Catalog type of a column. Null for a jsonb key or an exclusion. */
  type: string | null;
  nullable: boolean | null;
  collation: 'C' | null;
  /** The key inside `withdraw_regions`, when `kind` is `jsonb-key`. */
  key: string | null;
  reason: string | null;
}

/**
 * Every stored path of `FeeRateSchema`. A marker column has no path: the
 * three `*_stored` columns are listed beside this table, in the live tests.
 */
const PATHS: readonly PathRow[] = [
  path('column', '_id', 'id', 'text', false, 'C'),
  path('column', 'system', 'system', 'exact_decimal', true, null),
  path('column', 'store', 'store', 'exact_decimal', true, null),
  path(
    'column',
    'minimum_withdraw',
    'minimum_withdraw',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'minimum_withdraw_thb',
    'minimum_withdraw_thb',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'minimum_withdraw_usd',
    'minimum_withdraw_usd',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'fee_withdraw_thb',
    'fee_withdraw_thb',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'fee_withdraw_usd',
    'fee_withdraw_usd',
    'exact_decimal',
    true,
    null,
  ),
  path('column', 'max_cap', 'max_cap', 'exact_decimal', true, null),
  path('column', 'withdraw_regions', 'withdraw_regions', 'jsonb', true, null),
  key('withdraw_regions.id', 'id'),
  key('withdraw_regions.countryCode', 'countryCode'),
  key('withdraw_regions.currency', 'currency'),
  key('withdraw_regions.feeWithdraw', 'feeWithdraw'),
  key('withdraw_regions.minimumWithdraw', 'minimumWithdraw'),
  key('withdraw_regions.max_cap_mode', 'max_cap_mode'),
  key('withdraw_regions.max_cap_percent', 'max_cap_percent'),
  key('withdraw_regions.max_cap_amount', 'max_cap_amount'),
  key('withdraw_regions.max_cap_currency', 'max_cap_currency'),
  path(
    'column',
    'global_max_cap_mode',
    'global_max_cap_mode',
    'text',
    true,
    'C',
  ),
  path(
    'column',
    'global_max_cap_percent',
    'global_max_cap_percent',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'global_max_cap_amount',
    'global_max_cap_amount',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'global_max_cap_currency',
    'global_max_cap_currency',
    'text',
    true,
    'C',
  ),
  path(
    'column',
    'global_withdraw_fee',
    'global_withdraw_fee',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'global_minimum_withdraw',
    'global_minimum_withdraw',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'global_withdraw_currency',
    'global_withdraw_currency',
    'text',
    true,
    'C',
  ),
  path(
    'column',
    'withdraw_processing_days_min',
    'withdraw_processing_days_min',
    'integer',
    true,
    null,
  ),
  path(
    'column',
    'withdraw_processing_days_max',
    'withdraw_processing_days_max',
    'integer',
    true,
    null,
  ),
  path(
    'column',
    'referral_bonus_percent',
    'referral_bonus_percent',
    'exact_decimal',
    true,
    null,
  ),
  path(
    'column',
    'createdAt',
    'created_at',
    'timestamp with time zone',
    true,
    null,
  ),
  path(
    'column',
    'updatedAt',
    'updated_at',
    'timestamp with time zone',
    true,
    null,
  ),
  {
    path: '__v',
    kind: 'exclusion',
    column: null,
    type: null,
    nullable: null,
    collation: null,
    key: null,
    reason:
      'Mongoose version key. GET admin/get-fee-rate returns it, and Part 12 lists that as a known difference. No port on main reads it, so this table has no column for it.',
  },
];

const MARKERS = [
  'system_stored',
  'max_cap_stored',
  'referral_bonus_percent_stored',
] as const;

function path(
  kind: 'column',
  name: string,
  column: string,
  type: string,
  nullable: boolean,
  collation: 'C' | null,
): PathRow {
  return {
    path: name,
    kind,
    column,
    type,
    nullable,
    collation,
    key: null,
    reason: null,
  };
}

function key(name: string, jsonKey: string): PathRow {
  return {
    path: name,
    kind: 'jsonb-key',
    column: 'withdraw_regions',
    type: null,
    nullable: null,
    collation: null,
    key: jsonKey,
    reason: null,
  };
}

/** Every stored path: an array of subdocuments keeps the array and its fields. */
function storedPaths(schema: Schema, prefix = ''): string[] {
  const found: string[] = [];
  schema.eachPath((name, type: SchemaType) => {
    const documentArray = type as SchemaType & {
      schema?: Schema;
      $isMongooseDocumentArray?: boolean;
    };
    if (documentArray.$isMongooseDocumentArray && documentArray.schema) {
      found.push(`${prefix}${name}`);
      found.push(...storedPaths(documentArray.schema, `${prefix}${name}.`));
      return;
    }
    const embedded = type as SchemaType & { schema?: Schema };
    if (type.instance === 'Embedded' && embedded.schema) {
      found.push(...storedPaths(embedded.schema, `${prefix}${name}.`));
      return;
    }
    found.push(`${prefix}${name}`);
  });
  return found;
}

describe('fee_rates paths (#6420 Part 1a)', () => {
  it('walks every stored path of FeeRateSchema onto a column, a jsonb key or a named exclusion', () => {
    const versionKey = FeeRateSchema.get('versionKey');
    const fromSchema = [
      ...storedPaths(FeeRateSchema),
      ...(typeof versionKey === 'string' &&
      !storedPaths(FeeRateSchema).includes(versionKey)
        ? [versionKey]
        : []),
    ].sort();
    expect(PATHS.map((row) => row.path).sort()).toEqual(fromSchema);
    const kinds = new Set(PATHS.map((row) => row.kind));
    expect([...kinds].sort()).toEqual(['column', 'exclusion', 'jsonb-key']);
  });

  it('declares no MongoDB index besides the default _id', () => {
    expect(FeeRateSchema.indexes()).toEqual([]);
  });
});

const TEXT_COLUMNS = [
  'id',
  'system',
  'system_stored',
  'system_kind',
  'system_raw',
  'store',
  'store_kind',
  'store_raw',
  'minimum_withdraw',
  'minimum_withdraw_kind',
  'minimum_withdraw_raw',
  'minimum_withdraw_thb',
  'minimum_withdraw_thb_kind',
  'minimum_withdraw_thb_raw',
  'minimum_withdraw_usd',
  'minimum_withdraw_usd_kind',
  'minimum_withdraw_usd_raw',
  'fee_withdraw_thb',
  'fee_withdraw_thb_kind',
  'fee_withdraw_thb_raw',
  'fee_withdraw_usd',
  'fee_withdraw_usd_kind',
  'fee_withdraw_usd_raw',
  'max_cap',
  'max_cap_stored',
  'max_cap_kind',
  'max_cap_raw',
  'global_max_cap_mode',
  'global_max_cap_percent',
  'global_max_cap_percent_kind',
  'global_max_cap_percent_raw',
  'global_max_cap_amount',
  'global_max_cap_amount_kind',
  'global_max_cap_amount_raw',
  'global_max_cap_currency',
  'global_withdraw_fee',
  'global_withdraw_fee_kind',
  'global_withdraw_fee_raw',
  'global_minimum_withdraw',
  'global_minimum_withdraw_kind',
  'global_minimum_withdraw_raw',
  'global_withdraw_currency',
  'withdraw_processing_days_min',
  'withdraw_processing_days_max',
  'referral_bonus_percent',
  'referral_bonus_percent_stored',
  'referral_bonus_percent_kind',
  'referral_bonus_percent_raw',
  'created_at',
  'updated_at',
] as const;

type TextColumn = (typeof TEXT_COLUMNS)[number];
type Stored = Record<TextColumn, string | null> & {
  withdraw_regions: unknown;
  extra: unknown;
};
type Cell = string | boolean | null;
type Written = Record<string, Cell>;

/** An omitted FeeRate column is missing: null. `extra` defaults to `{}`. */
function blank(overrides: Partial<Stored> = {}): Stored {
  const row = Object.fromEntries(
    TEXT_COLUMNS.map((column) => [column, null]),
  ) as Stored;
  row.withdraw_regions = null;
  row.extra = {};
  return { ...row, ...overrides };
}

const DECOY = blank({
  id: ID_HIGH,
  system: '1',
  system_stored: 'true',
  global_withdraw_currency: 'USD',
});

describeLive('fee_rates on PostgreSQL (#6420 Part 1a)', () => {
  jest.setTimeout(180_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('feerates');
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM ${q(schema)}.fee_rates`);
  });

  it('builds each column with the mapped type, null rule and C collation, and nothing else', async () => {
    const result = await pool.query<{
      column: string;
      type: string;
      notnull: boolean;
      collation: string | null;
    }>(
      `SELECT a.attname AS column,
              CASE WHEN ty.typtype = 'd' AND ty.typnamespace = n.oid
                   THEN ty.typname::text
                   ELSE format_type(a.atttypid, a.atttypmod) END AS type,
              a.attnotnull AS notnull,
              CASE WHEN a.attcollation <> 0 AND a.attcollation <> ty.typcollation
                   THEN co.collname END AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1 AND t.relname = 'fee_rates'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [schema],
    );
    const expected = [
      { column: 'row_id', type: 'bigint', notnull: true, collation: null },
      ...PATHS.filter((row) => row.kind === 'column').map((row) => ({
        column: row.column,
        type: row.type,
        notnull: row.nullable === false,
        collation: row.collation,
      })),
      ...MARKERS.map((column) => ({
        column,
        type: 'boolean',
        notnull: false,
        collation: null,
      })),
      ...EXACT_COLUMNS.flatMap((column) => [
        {
          column: `${column}_kind`,
          type: 'text',
          notnull: false,
          collation: null,
        },
        {
          column: `${column}_raw`,
          type: 'text',
          notnull: false,
          collation: null,
        },
      ]),
      { column: 'extra', type: 'jsonb', notnull: true, collation: null },
    ];
    const byColumn = (
      left: { column: string | null },
      right: { column: string | null },
    ) => (left.column ?? '').localeCompare(right.column ?? '');
    expect([...result.rows].sort(byColumn)).toEqual(
      [...expected].sort(byColumn),
    );
  });

  it('has no column default: a Mongoose default is not stored for an omitted column', async () => {
    const defaults = await pool.query<{ column: string; expression: string }>(
      `SELECT a.attname AS column, pg_get_expr(d.adbin, d.adrelid) AS expression
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND t.relname = 'fee_rates'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attname`,
      [schema],
    );
    expect(defaults.rows).toEqual([
      { column: 'extra', expression: "'{}'::jsonb" },
    ]);
    await insert(pool, schema, { id: ID_LOW });
    expect(await readRows(pool, schema)).toEqual([blank({ id: ID_LOW })]);
  });

  it('has the id primary key and the row_id unique key, and no other index', async () => {
    const indexes = await pool.query(
      `SELECT c.relname AS name, i.indisunique AS unique, i.indisprimary AS primary
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'fee_rates'
        ORDER BY c.relname`,
      [schema],
    );
    expect(indexes.rows).toEqual([
      { name: 'fee_rates_pkey', unique: true, primary: true },
      { name: 'uniq_fee_rates_row_id', unique: true, primary: false },
    ]);
  });

  it('reads the oldest stored row, which is the higher id when that row was stored first', async () => {
    const high = blank({
      id: ID_HIGH,
      system: '9',
      system_stored: 'true',
      global_withdraw_currency: 'USD',
    });
    await insert(pool, schema, {
      id: ID_HIGH,
      system: '9',
      system_stored: true,
      global_withdraw_currency: 'USD',
    });
    expect(await readRows(pool, schema)).toEqual([high]);
    await insert(pool, schema, {
      id: ID_LOW,
      system: '9',
      system_stored: true,
      global_withdraw_currency: 'usd',
    });
    const byId = await pool.query<{ id: string }>(
      `SELECT id FROM ${q(schema)}.fee_rates ORDER BY id`,
    );
    const byWrite = await pool.query<{ id: string; row_id: string }>(
      `SELECT id, row_id::text AS row_id
         FROM ${q(schema)}.fee_rates ORDER BY row_id`,
    );
    expect(byId.rows.map((row) => row.id)).toEqual([ID_LOW, ID_HIGH]);
    expect(byWrite.rows.map((row) => row.id)).toEqual([ID_HIGH, ID_LOW]);
    expect(Number(byWrite.rows[0].row_id)).toBeLessThan(
      Number(byWrite.rows[1].row_id),
    );
    const rule = await pool.query<{ id: string }>(
      `SELECT id FROM ${q(schema)}.fee_rates ORDER BY row_id LIMIT 1`,
    );
    expect(rule.rows).toEqual([{ id: ID_HIGH }]);
    expect(await readRows(pool, schema)).toEqual([
      blank({
        id: ID_LOW,
        system: '9',
        system_stored: 'true',
        global_withdraw_currency: 'usd',
      }),
      high,
    ]);
  });

  it('does not match an id by a 23 character prefix or by its upper case', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      system: '4',
      system_stored: true,
    });
    const prefix = ID_LOW.slice(0, 23);
    const folded = await pool.query(
      `SELECT id FROM ${q(schema)}.fee_rates WHERE id = $1 OR id = $2`,
      [prefix, ID_LOW.toUpperCase()],
    );
    expect(folded.rows).toEqual([]);
    expect(await readRows(pool, schema)).toEqual([
      blank({ id: ID_LOW, system: '4', system_stored: 'true' }),
    ]);
  });

  it('keeps usd and USD as two stored currencies', async () => {
    await insert(pool, schema, {
      id: ID_HIGH,
      global_withdraw_currency: 'USD',
    });
    await insert(pool, schema, {
      id: ID_LOW,
      global_withdraw_currency: 'usd',
    });
    const exact = await pool.query(
      `SELECT id FROM ${q(schema)}.fee_rates
        WHERE global_withdraw_currency = 'USD' ORDER BY id`,
    );
    expect(exact.rows).toEqual([{ id: ID_HIGH }]);
    expect(await readRows(pool, schema)).toEqual([
      blank({ id: ID_LOW, global_withdraw_currency: 'usd' }),
      blank({ id: ID_HIGH, global_withdraw_currency: 'USD' }),
    ]);
  });

  it('reads every column back as its own text, and 10.5 stays 10.5', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      system: '10.5',
      system_stored: true,
      store: '11.50',
      minimum_withdraw: '12.5',
      minimum_withdraw_thb: '13.5',
      minimum_withdraw_usd: '14.5',
      fee_withdraw_thb: '15.5',
      fee_withdraw_usd: '16.5',
      max_cap: '17.5',
      max_cap_stored: true,
      withdraw_regions: JSON.stringify([REGION]),
      global_max_cap_mode: 'fixed',
      global_max_cap_percent: '18.5',
      global_max_cap_amount: '19.5',
      global_max_cap_currency: 'Usdx',
      global_withdraw_fee: '20.5',
      global_minimum_withdraw: '21.5',
      global_withdraw_currency: 'eUr',
      withdraw_processing_days_min: '7',
      withdraw_processing_days_max: '11',
      referral_bonus_percent: '22.5',
      referral_bonus_percent_stored: true,
      created_at: CREATED_AT,
      updated_at: UPDATED_AT,
    });
    expect(await readRows(pool, schema)).toEqual([
      blank({
        id: ID_LOW,
        system: '10.5',
        system_stored: 'true',
        store: '11.50',
        minimum_withdraw: '12.5',
        minimum_withdraw_thb: '13.5',
        minimum_withdraw_usd: '14.5',
        fee_withdraw_thb: '15.5',
        fee_withdraw_usd: '16.5',
        max_cap: '17.5',
        max_cap_stored: 'true',
        withdraw_regions: [REGION],
        global_max_cap_mode: 'fixed',
        global_max_cap_percent: '18.5',
        global_max_cap_amount: '19.5',
        global_max_cap_currency: 'Usdx',
        global_withdraw_fee: '20.5',
        global_minimum_withdraw: '21.5',
        global_withdraw_currency: 'eUr',
        withdraw_processing_days_min: '7',
        withdraw_processing_days_max: '11',
        referral_bonus_percent: '22.5',
        referral_bonus_percent_stored: 'true',
        created_at: CREATED_AT_UTC,
        updated_at: UPDATED_AT_UTC,
      }),
    ]);
  });

  it(`reads created_at and updated_at as UTC text under TZ=${process.env.TZ ?? 'unset'}`, async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      created_at: CREATED_AT,
      updated_at: UPDATED_AT,
    });
    const result = await pool.query<{ created_at: string; updated_at: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'UTC',
                      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
              to_char(updated_at AT TIME ZONE 'UTC',
                      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
         FROM ${q(schema)}.fee_rates`,
    );
    expect(result.rows).toEqual([
      { created_at: CREATED_AT_UTC, updated_at: UPDATED_AT_UTC },
    ]);
  });

  it('stores a region key for key, and leaves a missing region default absent', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      withdraw_regions: JSON.stringify([REGION, BARE_REGION]),
    });
    const rows = await readRows(pool, schema);
    expect(rows).toEqual([
      blank({
        id: ID_LOW,
        withdraw_regions: [REGION, BARE_REGION],
      }),
    ]);
    const bare = (
      rows[0].withdraw_regions as Array<Record<string, unknown>>
    )[1];
    expect('max_cap_mode' in bare).toBe(false);
    expect('max_cap_percent' in bare).toBe(false);
    expect('max_cap_amount' in bare).toBe(false);
  });

  it('keeps a stored null apart from a missing field for system, max_cap and the referral share', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      system: null,
      system_stored: true,
      max_cap: null,
      max_cap_stored: true,
      referral_bonus_percent: null,
      referral_bonus_percent_stored: true,
    });
    await insert(pool, schema, { id: ID_HIGH });
    expect(await readRows(pool, schema)).toEqual([
      blank({
        id: ID_LOW,
        system_stored: 'true',
        max_cap_stored: 'true',
        referral_bonus_percent: null,
        referral_bonus_percent_stored: 'true',
      }),
      blank({ id: ID_HIGH }),
    ]);
  });

  it('clears system on a second write and leaves the other columns', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      system: '10.5',
      system_stored: true,
      store: '11.50',
      global_withdraw_currency: 'eUr',
    });
    expect((await readRows(pool, schema))[0].system).toBe('10.5');
    await pool.query(
      `UPDATE ${q(schema)}.fee_rates
          SET system = NULL, system_stored = NULL
        WHERE id = $1`,
      [ID_LOW],
    );
    expect(await readRows(pool, schema)).toEqual([
      blank({ id: ID_LOW, store: '11.50', global_withdraw_currency: 'eUr' }),
    ]);
  });

  it('stores what it is given where Mongoose would change it', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      system: '-1',
      system_stored: true,
      global_max_cap_mode: 'other',
      global_max_cap_percent: '101',
      global_max_cap_currency: 'thb',
      global_withdraw_currency: 'AB',
      withdraw_processing_days_min: '0',
      withdraw_processing_days_max: '99',
      referral_bonus_percent: '100.5',
      referral_bonus_percent_stored: true,
      withdraw_regions: JSON.stringify(['not-an-object']),
    });
    expect(await readRows(pool, schema)).toEqual([
      blank({
        id: ID_LOW,
        system: '-1',
        system_stored: 'true',
        global_max_cap_mode: 'other',
        global_max_cap_percent: '101',
        global_max_cap_currency: 'thb',
        global_withdraw_currency: 'AB',
        withdraw_processing_days_min: '0',
        withdraw_processing_days_max: '99',
        referral_bonus_percent: '100.5',
        referral_bonus_percent_stored: 'true',
        withdraw_regions: ['not-an-object'],
      }),
    ]);
  });

  it('keeps text numbers and keys outside the schema', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      system: null,
      system_stored: true,
      system_kind: 'text',
      system_raw: '30',
      max_cap: null,
      max_cap_stored: true,
      max_cap_kind: 'text',
      max_cap_raw: '1000',
      referral_bonus_percent: null,
      referral_bonus_percent_stored: true,
      referral_bonus_percent_kind: 'text',
      referral_bonus_percent_raw: '20',
      extra: JSON.stringify({ note: 'kept', user: 5 }),
    });
    const stored = (await readRows(pool, schema))[0];
    expect(stored.system).toBeNull();
    expect(stored.system_raw).toBe('30');
    expect(stored.max_cap).toBeNull();
    expect(stored.max_cap_raw).toBe('1000');
    expect(stored.referral_bonus_percent).toBeNull();
    expect(stored.referral_bonus_percent_raw).toBe('20');
    expect(stored.extra).toEqual({ note: 'kept', user: 5 });
  });

  it('keeps text on every exact column in its raw column and leaves the number null', async () => {
    for (const column of EXACT_COLUMNS) {
      await pool.query(`DELETE FROM ${q(schema)}.fee_rates`);
      const written: Written = {
        id: ID_LOW,
        [column]: null,
        [`${column}_kind`]: 'text',
        [`${column}_raw`]: 'kept',
      };
      const marker = MARKER_OF[column];
      if (marker !== undefined) written[marker] = true;
      await insert(pool, schema, written);
      const stored = (await readRows(pool, schema))[0];
      expect({
        column,
        number: stored[column],
        raw: stored[`${column}_raw`],
        kind: stored[`${column}_kind`],
      }).toEqual({
        column,
        number: null,
        raw: 'kept',
        kind: 'text',
      });
    }
  });

  it('refuses a system number stored beside its raw text with fee_rates_system_text (23514)', async () => {
    await seedDecoy(pool, schema);
    const before = await readRows(pool, schema);
    expect(
      await tryInsert(pool, schema, {
        id: ID_LOW,
        system: '10.5',
        system_stored: true,
        system_kind: 'text',
        system_raw: '30',
      }),
    ).toEqual({ code: '23514', constraint: 'fee_rates_system_text' });
    expect(await readRows(pool, schema)).toEqual(before);
  });

  it.each(EXACT_COLUMNS)(
    'refuses inconsistent kinds on %s and stores each valid twin',
    async (column) => {
      const marker = MARKER_OF[column];
      const constraint =
        column === 'referral_bonus_percent'
          ? 'fee_rates_referral_bonus_percent_stored_with_value'
          : `fee_rates_${column}_text`;
      const row = (kind: Cell, number: Cell, raw: Cell): Written => ({
        id: ID_LOW,
        [column]: number,
        [`${column}_kind`]: kind,
        [`${column}_raw`]: raw,
        ...(marker === undefined ? {} : { [marker]: true }),
      });
      const invalid = [
        row(null, null, '30'),
        row('number', '10.5', '30'),
        row('number', null, null),
        row('null', '10.5', null),
        row('null', null, '30'),
        row('text', null, null),
        row('text', '10.5', '30'),
        row('text', '10.5', null),
        row('garbage', null, null),
      ];
      if (marker !== undefined) {
        invalid.push(
          { ...row('null', null, null), [marker]: null },
          { ...row('number', null, null), [marker]: null },
          { ...row(null, null, '30'), [marker]: null },
          { ...row('text', null, '30'), [marker]: null },
        );
      }
      await seedDecoy(pool, schema);
      const before = await readRows(pool, schema);
      expect(await count(pool, schema)).toBe(1);
      for (const written of invalid) {
        expect({
          written,
          ...(await tryInsert(pool, schema, written)),
        }).toEqual({
          written,
          code: '23514',
          constraint,
        });
        expect(await count(pool, schema)).toBe(1);
        expect(await readRows(pool, schema)).toEqual(before);
      }
      for (const written of [
        row(null, null, null),
        row(null, '10.5', null),
        row('number', '10.5', null),
        row('null', null, null),
        row('text', null, '30'),
      ]) {
        await insert(pool, schema, written);
        expect(await count(pool, schema)).toBe(2);
        expect((await readRows(pool, schema))[0]).toEqual(
          blank({
            ...written,
            ...(marker === undefined ? {} : { [marker]: 'true' }),
          } as Partial<Stored>),
        );
        await pool.query(`DELETE FROM ${q(schema)}.fee_rates WHERE id = $1`, [
          ID_LOW,
        ]);
        expect(await readRows(pool, schema)).toEqual(before);
      }
    },
  );

  it('refuses a caller-supplied row_id (428C9) and generates one when omitted', async () => {
    expect(await count(pool, schema)).toBe(0);
    expect(
      await tryInsert(pool, schema, { id: ID_LOW, row_id: '123' }),
    ).toEqual({ code: '428C9', constraint: null });
    expect(await count(pool, schema)).toBe(0);
    expect(await tryInsert(pool, schema, { id: ID_LOW })).toEqual({
      code: null,
      constraint: null,
    });
    const stored = await pool.query<{ id: string; row_id: string }>(
      `SELECT id, row_id::text AS row_id FROM ${q(schema)}.fee_rates`,
    );
    expect(stored.rows).toEqual([
      { id: ID_LOW, row_id: expect.stringMatching(/^[1-9][0-9]*$/) },
    ]);
  });

  it('refuses a duplicate row_id with uniq_fee_rates_row_id (23505)', async () => {
    await seedDecoy(pool, schema);
    const before = await readRows(pool, schema);
    const attempt = async (duplicate: boolean) => {
      try {
        await pool.query(
          `INSERT INTO ${q(schema)}.fee_rates (id, row_id)
           OVERRIDING SYSTEM VALUE
           SELECT $1, row_id + $2 FROM ${q(schema)}.fee_rates WHERE id = $3`,
          [ID_LOW, duplicate ? 0 : 1, ID_HIGH],
        );
        return { code: null, constraint: null };
      } catch (error) {
        const failure = error as { code: string; constraint: string };
        return { code: failure.code, constraint: failure.constraint };
      }
    };
    expect(await count(pool, schema)).toBe(1);
    expect(await attempt(true)).toEqual({
      code: '23505',
      constraint: 'uniq_fee_rates_row_id',
    });
    expect(await count(pool, schema)).toBe(1);
    expect(await readRows(pool, schema)).toEqual(before);
    expect(await attempt(false)).toEqual({ code: null, constraint: null });
    expect(await count(pool, schema)).toBe(2);
    expect(await readRows(pool, schema)).toEqual([
      blank({ id: ID_LOW }),
      DECOY,
    ]);
  });

  it('folds the digits 30 into numeric text, on system', async () => {
    await insert(pool, schema, {
      id: ID_LOW,
      system: '30',
      system_stored: true,
    });
    expect(await readRows(pool, schema)).toEqual([
      blank({ id: ID_LOW, system: '30', system_stored: 'true' }),
    ]);
  });

  it('refuses NaN on every exact_decimal column with exact_decimal_finite (23514)', async () => {
    for (const column of EXACT_COLUMNS) {
      await pool.query(`DELETE FROM ${q(schema)}.fee_rates`);
      await seedDecoy(pool, schema);
      const before = await readRows(pool, schema);
      expect(before).toHaveLength(1);
      expect(await tryInsert(pool, schema, marked(column, 'NaN'))).toEqual({
        code: '23514',
        constraint: 'exact_decimal_finite',
      });
      expect(await readRows(pool, schema)).toEqual(before);
      await insert(pool, schema, marked(column, '10.5', ID_LOW));
      expect(await count(pool, schema)).toBe(2);
      const stored = await readRows(pool, schema);
      expect(stored.map((row) => row.id)).toEqual([ID_LOW, ID_HIGH]);
      expect(stored[0][column]).toBe('10.5');
    }
  });

  it('refuses both infinities on every exact_decimal column with exact_decimal_finite (23514)', async () => {
    for (const column of EXACT_COLUMNS) {
      for (const value of ['Infinity', '-Infinity']) {
        await pool.query(`DELETE FROM ${q(schema)}.fee_rates`);
        await seedDecoy(pool, schema);
        const before = await readRows(pool, schema);
        expect(await tryInsert(pool, schema, marked(column, value))).toEqual({
          code: '23514',
          constraint: 'exact_decimal_finite',
        });
        expect(await readRows(pool, schema)).toEqual(before);
        await insert(pool, schema, marked(column, '10.5', ID_LOW));
        expect((await readRows(pool, schema))[0][column]).toBe('10.5');
      }
    }
  });

  it('refuses a non-numeric system with 22P02 and keeps the decoy', async () => {
    await seedDecoy(pool, schema);
    const before = await readRows(pool, schema);
    expect(
      await tryInsert(pool, schema, marked('system', 'not-a-number')),
    ).toEqual({ code: '22P02', constraint: null });
    expect(await readRows(pool, schema)).toEqual(before);
    await insert(pool, schema, marked('system', '10.5', ID_LOW));
    expect(await count(pool, schema)).toBe(2);
  });

  it.each(['withdraw_processing_days_min', 'withdraw_processing_days_max'])(
    'refuses a fractional %s with 22P02 and stores the integer twin',
    async (column) => {
      await seedDecoy(pool, schema);
      const before = await readRows(pool, schema);
      expect(
        await tryInsert(pool, schema, { id: ID_LOW, [column]: '1.5' }),
      ).toEqual({ code: '22P02', constraint: null });
      expect(await readRows(pool, schema)).toEqual(before);
      await insert(pool, schema, { id: ID_LOW, [column]: '4' });
      const stored = await readRows(pool, schema);
      expect(stored).toHaveLength(2);
      expect(stored[0][column]).toBe('4');
      expect(stored[1]).toEqual(DECOY);
    },
  );

  it.each([
    ['uppercase id', ID_LOW.toUpperCase(), '23514', 'fee_rates_id_objectid'],
    [
      '23 character prefix',
      ID_LOW.slice(0, 23),
      '23514',
      'fee_rates_id_objectid',
    ],
    ['25 character id', `${ID_LOW}1`, '23514', 'fee_rates_id_objectid'],
    ['non-hex id', `${ID_LOW.slice(0, 23)}g`, '23514', 'fee_rates_id_objectid'],
    ['empty id', '', '23514', 'fee_rates_id_objectid'],
  ])(
    'refuses an %s with %s (%s) and stores the accepted twin',
    async (_label, id, code, constraint) => {
      await seedDecoy(pool, schema);
      const before = await readRows(pool, schema);
      expect(await tryInsert(pool, schema, { id })).toEqual({
        code,
        constraint,
      });
      expect(await readRows(pool, schema)).toEqual(before);
      await insert(pool, schema, { id: ID_LOW });
      expect(await readRows(pool, schema)).toEqual([
        blank({ id: ID_LOW }),
        DECOY,
      ]);
    },
  );

  it('refuses a null id with 23502 and stores the accepted twin', async () => {
    await seedDecoy(pool, schema);
    const before = await readRows(pool, schema);
    // A primary-key null is SQLSTATE 23502. pg names the column, not a
    // constraint, and the test pool drops the column, so the name is null.
    expect(await tryInsert(pool, schema, { id: null })).toEqual({
      code: '23502',
      constraint: null,
    });
    expect(await readRows(pool, schema)).toEqual(before);
    await insert(pool, schema, { id: ID_LOW });
    expect(await count(pool, schema)).toBe(2);
  });

  it('refuses a duplicate id with fee_rates_pkey (23505) and keeps a second id', async () => {
    await seedDecoy(pool, schema);
    const before = await readRows(pool, schema);
    expect(
      await tryInsert(pool, schema, {
        id: ID_HIGH,
        global_withdraw_currency: 'usd',
      }),
    ).toEqual({ code: '23505', constraint: 'fee_rates_pkey' });
    expect(await readRows(pool, schema)).toEqual(before);
    await insert(pool, schema, {
      id: ID_LOW,
      global_withdraw_currency: 'usd',
    });
    expect(await readRows(pool, schema)).toEqual([
      blank({ id: ID_LOW, global_withdraw_currency: 'usd' }),
      DECOY,
    ]);
  });

  it.each([
    ['object', '{"countryCode":"TH"}'],
    ['string', '"TH"'],
    ['JSON null', 'null'],
  ])(
    'refuses a withdraw_regions %s with fee_rates_withdraw_regions_array (23514)',
    async (_label, json) => {
      await seedDecoy(pool, schema);
      const before = await readRows(pool, schema);
      expect(
        await tryInsert(pool, schema, { id: ID_LOW, withdraw_regions: json }),
      ).toEqual({
        code: '23514',
        constraint: 'fee_rates_withdraw_regions_array',
      });
      expect(await readRows(pool, schema)).toEqual(before);
      await insert(pool, schema, { id: ID_LOW, withdraw_regions: '[]' });
      expect(await readRows(pool, schema)).toEqual([
        blank({ id: ID_LOW, withdraw_regions: [] }),
        DECOY,
      ]);
    },
  );

  it.each([
    [
      'system',
      'system_stored',
      'fee_rates_system_stored_with_value',
      'fee_rates_system_stored_flag',
    ],
    [
      'max_cap',
      'max_cap_stored',
      'fee_rates_max_cap_stored_with_value',
      'fee_rates_max_cap_stored_flag',
    ],
    [
      'referral_bonus_percent',
      'referral_bonus_percent_stored',
      'fee_rates_referral_bonus_percent_stored_with_value',
      'fee_rates_referral_bonus_percent_stored_flag',
    ],
  ] as const)(
    'refuses a %s value with no marker (%s) and a false marker (%s)',
    async (column, marker, valueConstraint, flagConstraint) => {
      await seedDecoy(pool, schema);
      const before = await readRows(pool, schema);
      expect(
        await tryInsert(pool, schema, { id: ID_LOW, [column]: '10.5' }),
      ).toEqual({ code: '23514', constraint: valueConstraint });
      expect(await readRows(pool, schema)).toEqual(before);
      expect(
        await tryInsert(pool, schema, {
          id: ID_LOW,
          [column]: '10.5',
          [marker]: false,
        }),
      ).toEqual({ code: '23514', constraint: flagConstraint });
      expect(await readRows(pool, schema)).toEqual(before);
      await insert(pool, schema, {
        id: ID_LOW,
        [column]: '10.5',
        [marker]: true,
      });
      const stored = await readRows(pool, schema);
      expect(stored).toHaveLength(2);
      expect(stored[0][column]).toBe('10.5');
      expect(stored[0][marker]).toBe('true');
      expect(stored[1]).toEqual(DECOY);
    },
  );
});

function q(schema: string): string {
  if (!/^[a-z0-9_]+$/.test(schema)) throw new Error('schema name');
  return `"${schema}"`;
}

function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name))
    throw new Error(`not a column: ${name}`);
  return `"${name}"`;
}

const CAST: Record<string, string> = {
  created_at: '::timestamptz',
  updated_at: '::timestamptz',
  withdraw_regions: '::jsonb',
  extra: '::jsonb',
};

async function insert(pool: Pool, schema: string, row: Written): Promise<void> {
  const columns = Object.keys(row);
  await pool.query(
    `INSERT INTO ${q(schema)}.fee_rates (${columns.map(ident).join(', ')})
     VALUES (${columns
       .map((column, index) => `$${index + 1}${CAST[column] ?? ''}`)
       .join(', ')})`,
    columns.map((column) => row[column]),
  );
}

async function tryInsert(
  pool: Pool,
  schema: string,
  row: Written,
): Promise<{ code: string | null; constraint: string | null }> {
  try {
    await insert(pool, schema, row);
    return { code: null, constraint: null };
  } catch (error) {
    const failure = error as { code?: unknown; constraint?: unknown };
    return {
      code: typeof failure.code === 'string' ? failure.code : null,
      constraint:
        typeof failure.constraint === 'string' ? failure.constraint : null,
    };
  }
}

async function seedDecoy(pool: Pool, schema: string): Promise<void> {
  await insert(pool, schema, {
    id: ID_HIGH,
    system: '1',
    system_stored: true,
    global_withdraw_currency: 'USD',
  });
}

function marked(
  column: (typeof EXACT_COLUMNS)[number],
  value: string,
  id = 'eeeeeeeeeeeeeeeeeeeeeeee',
): Written {
  const row: Written = { id, [column]: value };
  const marker = MARKER_OF[column];
  if (marker) row[marker] = true;
  return row;
}

async function count(pool: Pool, schema: string): Promise<number> {
  const result = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM ${q(schema)}.fee_rates`,
  );
  return Number(result.rows[0].n);
}

async function readRows(pool: Pool, schema: string): Promise<Stored[]> {
  const result = await pool.query<Record<string, string | null>>(
    `SELECT ${TEXT_COLUMNS.map((column) => {
      if (column === 'created_at' || column === 'updated_at') {
        return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${column}`;
      }
      return `${column}::text AS ${column}`;
    }).join(', ')},
            withdraw_regions::text AS withdraw_regions,
            extra::text AS extra
       FROM ${q(schema)}.fee_rates
      ORDER BY id`,
  );
  return result.rows.map((row) => {
    const stored = blank();
    for (const column of TEXT_COLUMNS) stored[column] = row[column];
    stored.withdraw_regions =
      row.withdraw_regions === null ? null : JSON.parse(row.withdraw_regions);
    stored.extra = row.extra === null ? null : JSON.parse(row.extra);
    return stored;
  });
}
