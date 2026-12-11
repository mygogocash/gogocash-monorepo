import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';

/**
 * #6412 Part 6a: the `coupons` table, DDL only.
 *
 * Every check, the primary key, the two presence markers, the SQL defaults
 * and the `C` collation are pinned by the rows PostgreSQL keeps or the
 * SQLSTATE and constraint name it returns. A read of a time uses
 * `to_char(... AT TIME ZONE 'UTC')`, never a `Date` from node-pg.
 * `quantity`, `usage_per_user` and the other exact decimals are read as text,
 * so a value past 2^63-1 is the digits that were stored.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[coupons schema] skipped: ${skipReason}`);
}

const UTC_INSTANT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const COLUMNS = [
  'id',
  'name',
  'description',
  'code',
  'code_enabled',
  'offer_id',
  'offer_id_present',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'eligibility',
  'min_spend',
  'min_spend_currency',
  'max_cap',
  'max_cap_enabled',
  'max_cap_currency',
  'discount',
  'discount_type',
  'discount_currency',
  'quantity',
  'unlimited_amount_enabled',
  'one_time_use_enabled',
  'usage_per_user',
  'quantity_used',
  'disabled',
  'archived_at',
  'archived_at_present',
  'archived_by_admin_id',
  'archived_by_admin_email',
  'link',
  'terms_and_conditions',
  'created_at',
  'updated_at',
  'offer_id_kind',
  'offer_id_raw',
  'extra',
  'version',
  'seq',
] as const;

type Column = (typeof COLUMNS)[number];
type Stored = Record<Column, string | number | boolean | null>;

const TIME_COLUMNS = new Set<Column>([
  'archived_at',
  'created_at',
  'updated_at',
]);
const DECIMAL_COLUMNS = new Set<Column>([
  'discount',
  'max_cap',
  'quantity',
  'usage_per_user',
]);
const TEXT_COLUMNS = [
  'id',
  'name',
  'description',
  'code',
  'offer_id',
  'offer_id_kind',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'eligibility',
  'min_spend',
  'min_spend_currency',
  'max_cap_currency',
  'discount_type',
  'discount_currency',
  'archived_by_admin_id',
  'archived_by_admin_email',
  'link',
  'terms_and_conditions',
] as const;

const DECOY_ID = '64b0c0ffee000000000000d0';
const OWN_OFFER = '64b0c0ffee000000000000a1';
const OTHER_OFFER = '64b0c0ffee000000000000a2';

function blank(overrides: Partial<Stored>): Stored {
  const row = Object.fromEntries(
    COLUMNS.filter((column) => column !== 'seq').map((column) => [
      column,
      null,
    ]),
  ) as Stored;
  row.offer_id_present = false;
  row.archived_at_present = false;
  return { ...row, ...overrides };
}

const DECOY_INPUT: Partial<Stored> = {
  id: DECOY_ID,
  name: 'decoy-name',
  code: 'decoy-code',
  offer_id: OTHER_OFFER,
  offer_id_present: true,
};

const DECOY = blank(DECOY_INPUT);

describeLive('the coupons table on PostgreSQL (#6412 Part 6a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('coupons');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE "${schema}".coupons`);
  });

  async function seed(): Promise<void> {
    await insert(DECOY_INPUT);
  }

  async function insert(row: Partial<Stored>): Promise<void> {
    const columns = Object.keys(row) as Column[];
    const placeholders = columns.map((column, index) => {
      const slot = `$${index + 1}`;
      if (TIME_COLUMNS.has(column)) return `${slot}::timestamptz`;
      if (DECIMAL_COLUMNS.has(column)) {
        return `${slot}::"${schema}".exact_decimal`;
      }
      return slot;
    });
    await pool.query(
      `INSERT INTO "${schema}".coupons (${columns.map((column) => `"${column}"`).join(', ')})
       VALUES (${placeholders.join(', ')})`,
      columns.map((column) => row[column]),
    );
  }

  async function stored(): Promise<Stored[]> {
    const times = [...TIME_COLUMNS]
      .map(
        (column) =>
          `to_char("${column}" AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS "${column}"`,
      )
      .join(', ');
    const decimals = [...DECIMAL_COLUMNS]
      .map((column) => `"${column}"::text AS "${column}"`)
      .join(', ');
    const plain = COLUMNS.filter(
      (column) =>
        column !== 'seq' &&
        !TIME_COLUMNS.has(column) &&
        !DECIMAL_COLUMNS.has(column),
    )
      .map((column) => `"${column}"`)
      .join(', ');
    const result = await pool.query(
      `SELECT ${plain}, ${decimals}, ${times}
         FROM "${schema}".coupons
        ORDER BY id`,
    );
    return result.rows as Stored[];
  }

  async function refusal(row: Partial<Stored>): Promise<unknown> {
    try {
      await insert(row);
      return undefined;
    } catch (error) {
      return error;
    }
  }

  it('builds exactly the coupon columns, and no __v column', async () => {
    const result = await pool.query(
      `SELECT a.attname
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = 'coupons'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [schema],
    );
    expect(result.rows.map((row: { attname: string }) => row.attname)).toEqual([
      ...COLUMNS,
    ]);
  });

  it('gives each column the type the migration declares', async () => {
    const result = await pool.query(
      `SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = 'coupons'
          AND a.attnum > 0 AND NOT a.attisdropped`,
      [schema],
    );
    const types = result.rows.map((row: { attname: string; type: string }) => ({
      attname: row.attname,
      type: row.type,
    }));
    const exact = `${schema}.exact_decimal`;
    const booleanColumns = [
      'archived_at_present',
      'code_enabled',
      'disabled',
      'max_cap_enabled',
      'offer_id_present',
      'one_time_use_enabled',
      'unlimited_amount_enabled',
    ];
    const timeColumns = ['archived_at', 'created_at', 'updated_at'];
    const expected = [
      ...TEXT_COLUMNS.map((attname) => ({ attname, type: 'text' })),
      ...booleanColumns.map((attname) => ({ attname, type: 'boolean' })),
      ...timeColumns.map((attname) => ({
        attname,
        type: 'timestamp with time zone',
      })),
      { attname: 'discount', type: exact },
      { attname: 'extra', type: 'jsonb' },
      { attname: 'max_cap', type: exact },
      { attname: 'offer_id_raw', type: 'jsonb' },
      { attname: 'quantity', type: exact },
      { attname: 'quantity_used', type: 'integer' },
      { attname: 'seq', type: 'bigint' },
      { attname: 'usage_per_user', type: exact },
      { attname: 'version', type: 'integer' },
    ].sort((left, right) => left.attname.localeCompare(right.attname));
    expect(
      types.sort((left, right) => left.attname.localeCompare(right.attname)),
    ).toEqual(expected);
  });

  it('collates every exact-text column with C', async () => {
    const result = await pool.query(
      `SELECT a.attname, co.collname
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1 AND c.relname = 'coupons'
          AND a.attname = ANY($2::text[])
        ORDER BY a.attname`,
      [schema, [...TEXT_COLUMNS]],
    );
    expect(result.rows).toEqual(
      TEXT_COLUMNS.map((column) => ({ attname: column, collname: 'C' })).sort(
        (left, right) => left.attname.localeCompare(right.attname),
      ),
    );
  });

  it('has the primary key and no other index, unique key or foreign key', async () => {
    await seed();
    const indexes = await pool.query(
      `SELECT c.relname
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'coupons'
        ORDER BY c.relname`,
      [schema],
    );
    expect(indexes.rows).toEqual([{ relname: 'coupons_pkey' }]);
    const foreign = await pool.query(
      `SELECT c.conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'coupons' AND c.contype = 'f'`,
      [schema],
    );
    expect(foreign.rows).toEqual([]);
    expect(await stored()).toEqual([DECOY]);
  });

  it('reads every column back, each with a value no other column holds', async () => {
    await seed();
    const full = blank({
      id: '64b0c0ffee00000000000001',
      name: 'name-only',
      description: 'description-only',
      code: 'CodeCase',
      code_enabled: true,
      offer_id: OWN_OFFER,
      offer_id_present: true,
      start_date: '2026-11-01',
      end_date: '2026-12-31',
      start_time: '09:00',
      end_time: '18:30',
      eligibility: 'eligibility-only',
      min_spend: 'min-spend-only',
      min_spend_currency: 'THB',
      max_cap: '202.25',
      max_cap_enabled: false,
      max_cap_currency: 'USD',
      discount: '101.5',
      discount_type: 'percent',
      discount_currency: 'JPY',
      quantity: '303',
      unlimited_amount_enabled: false,
      one_time_use_enabled: true,
      usage_per_user: '404',
      quantity_used: 505,
      disabled: true,
      archived_at: '2026-11-01T00:00:00.000Z',
      archived_at_present: true,
      archived_by_admin_id: 'admin-id-only',
      archived_by_admin_email: 'admin-email-only',
      link: 'https://example.test/link-only',
      terms_and_conditions: 'terms-only',
      created_at: '2026-11-02T03:04:05.006Z',
      updated_at: '2026-11-03T07:08:09.010Z',
    });

    await insert(full);

    expect(await stored()).toEqual([full, DECOY]);
  });

  it('stores an omitted optional field as null and leaves the decoy', async () => {
    await seed();
    const bare = blank({ id: '64b0c0ffee00000000000002' });

    await insert({ id: bare.id });

    expect(await stored()).toEqual([bare, DECOY]);
  });

  it('stores a fractional quantity and a quantity above 2^31-1 exactly', async () => {
    await seed();
    const fraction = blank({
      id: '64b0c0ffee00000000000061',
      quantity: '2.5',
    });
    const above = blank({
      id: '64b0c0ffee00000000000062',
      quantity: '3000000000',
    });

    await insert({ id: fraction.id, quantity: fraction.quantity });
    await insert({ id: above.id, quantity: above.quantity });

    expect(await stored()).toEqual([fraction, above, DECOY]);
  });

  it('stores a usage_per_user past 2^63-1 exactly', async () => {
    await seed();
    const jsRounded = blank({
      id: '64b0c0ffee00000000000063',
      usage_per_user: '10000000000000000000',
    });
    const pastBigint = blank({
      id: '64b0c0ffee00000000000064',
      usage_per_user: '9223372036854775808',
    });

    await insert({
      id: jsRounded.id,
      usage_per_user: jsRounded.usage_per_user,
    });
    await insert({
      id: pastBigint.id,
      usage_per_user: pastBigint.usage_per_user,
    });

    expect(await stored()).toEqual([jsRounded, pastBigint, DECOY]);
  });

  it('stores a case-variant code and another offer, and a repeated code', async () => {
    await seed();
    const lower = blank({
      id: '64b0c0ffee00000000000003',
      code: 'codecase',
      offer_id: OWN_OFFER,
      offer_id_present: true,
    });
    const other = blank({
      id: '64b0c0ffee00000000000004',
      code: 'CodeCase',
      offer_id: OTHER_OFFER,
      offer_id_present: true,
    });
    const again = blank({
      id: '64b0c0ffee00000000000005',
      code: 'CodeCase',
      offer_id: OWN_OFFER,
      offer_id_present: true,
    });

    await insert(lower);
    await insert(other);
    await insert(again);

    expect(await stored()).toEqual([lower, other, again, DECOY]);
  });

  it('stores a missing offer and a stored null offer as different rows', async () => {
    await seed();
    const missing = blank({ id: '64b0c0ffee00000000000011' });
    const storedNull = blank({
      id: '64b0c0ffee00000000000012',
      offer_id_present: true,
    });

    await insert({ id: missing.id });
    await insert({
      id: storedNull.id,
      offer_id: null,
      offer_id_present: true,
    });

    expect(await stored()).toEqual([missing, storedNull, DECOY]);
  });

  it('stores a missing archive mark and a stored null mark as different rows', async () => {
    await seed();
    const missing = blank({ id: '64b0c0ffee00000000000021' });
    const storedNull = blank({
      id: '64b0c0ffee00000000000022',
      archived_at_present: true,
    });

    await insert({ id: missing.id });
    await insert({
      id: storedNull.id,
      archived_at: null,
      archived_at_present: true,
    });

    expect(await stored()).toEqual([missing, storedNull, DECOY]);
  });

  it('stores quantity_used 0 and disabled false only when they are written', async () => {
    await seed();
    const written = blank({
      id: '64b0c0ffee00000000000031',
      quantity_used: 0,
      disabled: false,
      discount_type: 'cash',
    });
    const omitted = blank({ id: '64b0c0ffee00000000000032' });

    await insert({
      id: written.id,
      quantity_used: 0,
      disabled: false,
      discount_type: 'cash',
    });
    await insert({ id: omitted.id });

    expect(await stored()).toEqual([written, omitted, DECOY]);
  });

  it('gives quantity_used and disabled no SQL default, and stamps no clock default', async () => {
    const result = await pool.query(
      `SELECT a.attname, pg_get_expr(d.adbin, d.adrelid) AS expression
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND c.relname = 'coupons'
          AND a.attname = ANY($2::text[])
        ORDER BY a.attname`,
      [
        schema,
        [
          'quantity_used',
          'disabled',
          'offer_id_present',
          'archived_at_present',
          'created_at',
          'updated_at',
        ],
      ],
    );
    expect(result.rows).toEqual([
      { attname: 'archived_at_present', expression: 'false' },
      { attname: 'created_at', expression: null },
      { attname: 'disabled', expression: null },
      { attname: 'offer_id_present', expression: 'false' },
      { attname: 'quantity_used', expression: null },
      { attname: 'updated_at', expression: null },
    ]);
    const notNull = new Set(['archived_at_present', 'id', 'offer_id_present']);
    const nulls = await pool.query(
      `SELECT a.attname, a.attnotnull
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = 'coupons'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attname`,
      [schema],
    );
    expect(nulls.rows).toEqual(
      [...COLUMNS]
        .map((attname) => ({ attname, attnotnull: notNull.has(attname) }))
        .sort((left, right) => left.attname.localeCompare(right.attname)),
    );
  });

  it('refuses quantity_used below 0 by coupons_quantity_used_min and keeps the decoy', async () => {
    await seed();
    expect(
      await refusal({ id: '64b0c0ffee00000000000041', quantity_used: -1 }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_quantity_used_min',
    });
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses a discount_type other than percent or cash by coupons_discount_type', async () => {
    await seed();
    expect(
      await refusal({ id: '64b0c0ffee00000000000042', discount_type: 'Cash' }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_discount_type',
    });
    expect(
      await refusal({ id: '64b0c0ffee00000000000043', discount_type: 'other' }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_discount_type',
    });
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses an id that is not 24 lowercase hex by coupons_id_objectid', async () => {
    await seed();
    expect(await refusal({ id: 'not-an-id' })).toMatchObject({
      code: '23514',
      constraint: 'coupons_id_objectid',
    });
    expect(await refusal({ id: '64B0C0FFEE0000000000000F' })).toMatchObject({
      code: '23514',
      constraint: 'coupons_id_objectid',
    });
    expect(await refusal({ id: '64b0c0ffee0000000000001' })).toMatchObject({
      code: '23514',
      constraint: 'coupons_id_objectid',
    });
    expect(await refusal({ id: '64b0c0ffee000000000000011' })).toMatchObject({
      code: '23514',
      constraint: 'coupons_id_objectid',
    });
    expect(await refusal({ id: 'x64b0c0ffee00000000000001' })).toMatchObject({
      code: '23514',
      constraint: 'coupons_id_objectid',
    });
    expect(await refusal({ id: '64b0c0ffee00000000000001x' })).toMatchObject({
      code: '23514',
      constraint: 'coupons_id_objectid',
    });
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses a null id by coupons_id_not_null and keeps the decoy', async () => {
    await seed();
    expect(await refusal({ id: null })).toMatchObject({ code: '23502' });
    const named = await pool.query(
      `SELECT conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'coupons'
          AND c.conname = 'coupons_id_not_null'
          AND pg_get_constraintdef(c.oid, true) = 'NOT NULL id'`,
      [schema],
    );
    expect(named.rows).toEqual([{ conname: 'coupons_id_not_null' }]);
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses a second row with the same id by coupons_pkey', async () => {
    await seed();
    expect(await refusal({ id: DECOY_ID, code: 'another' })).toMatchObject({
      code: '23505',
      constraint: 'coupons_pkey',
    });
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses an offer_id that is not 24 lowercase hex by coupons_offer_id_objectid', async () => {
    await seed();
    expect(
      await refusal({
        id: '64b0c0ffee00000000000044',
        offer_id: 'not-an-id',
        offer_id_present: true,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_offer_id_objectid',
    });
    expect(
      await refusal({
        id: '64b0c0ffee00000000000071',
        offer_id: '64B0C0FFEE000000000000A1',
        offer_id_present: true,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_offer_id_objectid',
    });
    expect(
      await refusal({
        id: '64b0c0ffee00000000000072',
        offer_id: '64b0c0ffee0000000000001',
        offer_id_present: true,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_offer_id_objectid',
    });
    expect(
      await refusal({
        id: '64b0c0ffee00000000000073',
        offer_id: '64b0c0ffee000000000000011',
        offer_id_present: true,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_offer_id_objectid',
    });
    expect(
      await refusal({
        id: '64b0c0ffee00000000000074',
        offer_id: 'x64b0c0ffee000000000000a1',
        offer_id_present: true,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_offer_id_objectid',
    });
    expect(
      await refusal({
        id: '64b0c0ffee00000000000075',
        offer_id: '64b0c0ffee000000000000a1x',
        offer_id_present: true,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_offer_id_objectid',
    });
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses an offer_id whose marker says the field is missing', async () => {
    await seed();
    expect(
      await refusal({
        id: '64b0c0ffee00000000000045',
        offer_id: OWN_OFFER,
        offer_id_present: false,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_offer_id_presence',
    });
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses an archived_at whose marker says the field is missing', async () => {
    await seed();
    expect(
      await refusal({
        id: '64b0c0ffee00000000000046',
        archived_at: '2026-11-04T00:00:00.000Z',
        archived_at_present: false,
      }),
    ).toMatchObject({
      code: '23514',
      constraint: 'coupons_archived_at_presence',
    });
    expect(await stored()).toEqual([DECOY]);
  });

  it('refuses a null presence marker', async () => {
    await seed();
    expect(
      await refusal({
        id: '64b0c0ffee00000000000047',
        offer_id_present: null,
      }),
    ).toMatchObject({ code: '23502' });
    expect(
      await refusal({
        id: '64b0c0ffee00000000000048',
        archived_at_present: null,
      }),
    ).toMatchObject({ code: '23502' });
    const named = await pool.query(
      `SELECT conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'coupons'
          AND c.conname = ANY($2::text[])
        ORDER BY conname`,
      [
        schema,
        [
          'coupons_archived_at_present_not_null',
          'coupons_offer_id_present_not_null',
        ],
      ],
    );
    expect(named.rows).toEqual([
      { conname: 'coupons_archived_at_present_not_null' },
      { conname: 'coupons_offer_id_present_not_null' },
    ]);
    expect(await stored()).toEqual([DECOY]);
  });
});
