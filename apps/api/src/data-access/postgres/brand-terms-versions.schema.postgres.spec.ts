import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { SESSION_TIME_ZONES } from 'src/test-support/session-time-zone';
import { BrandTermsVersionSchema } from 'src/withdraw/schemas/brand-terms-version.schema';

import { applyAllMigrations, type Row } from './money-core.testing';

/**
 * #6420 Part 1b: the `brand_terms_versions` table, DDL only. No port reads or
 * writes it yet, so this spec pins the table by answers: each column's type,
 * collation and default, each CHECK's refusal (SQLSTATE and name), the rows
 * the readers' contracts and recordings store, and the index each read shape
 * uses. It imports the Mongoose schema read only: `src/withdraw/**` is
 * founder-locked.
 */

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn('[brand terms versions schema] skipped: ' + skipReason);
}

const TABLE = 'brand_terms_versions';
const INDEX = 'scope_1_offer_source_1_offer_id_1_effective_from_1';
const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** Every path a document stores, `_id` and `__v` included, and its columns. */
const MONGO_PATHS = {
  _id: ['id'],
  scope: ['scope'],
  effective_from: [
    'effective_from',
    'effective_from_kind',
    'effective_from_raw',
  ],
  before: ['before'],
  after: ['after'],
  actor_id: ['actor_id', 'actor_id_is_null'],
  actor_label: ['actor_label'],
  actor_role: ['actor_role'],
  fee_rate_id: ['fee_rate_id'],
  offer_ref: ['offer_ref'],
  offer_source: ['offer_source'],
  offer_id: ['offer_id', 'offer_id_kind', 'offer_id_text'],
  recorded_at: ['recorded_at'],
  __v: ['version'],
} as const;
const DECLARED_PATHS = Object.keys(MONGO_PATHS);

/** Each path's Mongoose type, and the type of the column that holds its value. */
const PATH_TYPES = [
  ['_id', 'ObjectId', 'text'],
  ['scope', 'String', 'text'],
  ['effective_from', 'Date', 'timestamp with time zone'],
  ['before', 'Mixed', 'jsonb'],
  ['after', 'Mixed', 'jsonb'],
  ['actor_id', 'String', 'text'],
  ['actor_label', 'String', 'jsonb'],
  ['actor_role', 'String', 'jsonb'],
  ['fee_rate_id', 'String', 'text'],
  ['offer_ref', 'Mixed', 'text'],
  ['offer_source', 'String', 'text'],
  ['offer_id', 'Number', 'exact_decimal'],
  ['recorded_at', 'Date', 'timestamp with time zone'],
] as const;

/** Every column in table order: its name, catalog type and collation. */
const COLUMNS = [
  ['id', 'text', 'C'],
  ['scope', 'text', 'C'],
  ['effective_from', 'timestamp with time zone', null],
  ['effective_from_kind', 'text', 'C'],
  ['effective_from_raw', 'jsonb', null],
  ['before', 'jsonb', null],
  ['after', 'jsonb', null],
  ['actor_id', 'text', 'C'],
  ['actor_id_is_null', 'boolean', null],
  ['actor_label', 'jsonb', null],
  ['actor_role', 'jsonb', null],
  ['fee_rate_id', 'text', 'C'],
  ['offer_ref', 'text', 'C'],
  ['offer_source', 'text', 'C'],
  ['offer_id', 'exact_decimal', null],
  ['offer_id_kind', 'text', 'C'],
  ['offer_id_text', 'text', 'C'],
  ['recorded_at', 'timestamp with time zone', null],
  ['version', 'integer', null],
  ['extra', 'jsonb', null],
] as const;
const TYPE_OF = new Map<string, string>(
  COLUMNS.map(([name, type]) => [name, type]),
);

/** Every CHECK on the table, in byte order, each refused by a case below. */
const CHECKS = [
  'brand_terms_versions_actor_id_null_marker',
  'brand_terms_versions_effective_from_kind',
  'brand_terms_versions_extra_object',
  'brand_terms_versions_extra_undeclared',
  'brand_terms_versions_fee_rate_id_hex',
  'brand_terms_versions_id_hex',
  'brand_terms_versions_offer_id_kind',
  'brand_terms_versions_offer_ref_hex',
] as const;
type Check = (typeof CHECKS)[number];

const MONGO_INDEX = {
  scope: 1,
  offer_source: 1,
  offer_id: 1,
  effective_from: 1,
};

const hex = (n: number) => 'abcdef' + n.toString(16).padStart(18, '0');
const instant = (day: number) =>
  new Date(Date.UTC(2026, 10, day, 0, 0, 0, 123));
const dated = (day: number): Row => ({
  effective_from: instant(day),
  effective_from_kind: 'date',
});
const OFFER_REF = hex(900);
const OFFER_ID = 3_000_000_000.25;
const BEFORE = {
  max_cap: 10.25,
  member_rate: 1.5,
  cap_currency: 'THB',
  legacy: { cap: 11.5 },
};
const AFTER = {
  max_cap: 21.75,
  member_rate: 2.25,
  cap_currency: 'USD',
  legacy: { cap: 23.25 },
};
/** One `offer` version of the offer the reads look for, on `day`. */
const offer = (n: number, day: number, fields: Row = {}): Row => ({
  id: hex(n),
  scope: 'offer',
  ...dated(day),
  offer_source: 'involve',
  offer_ref: OFFER_REF,
  offer_id: OFFER_ID,
  offer_id_kind: 'number',
  ...fields,
});
/** A version that sets every column it can, each to a value no other column holds. */
const FULL: Row = {
  ...offer(1, 3),
  before: BEFORE,
  after: AFTER,
  actor_id: 'actor-9',
  actor_label: 'Session Label',
  actor_role: 'catalogue_editor',
  fee_rate_id: hex(502),
  recorded_at: new Date('2026-11-04T02:15:30.456+07:00'),
  version: 4,
  extra: { receipt: { sequence: 9 } },
};

/**
 * A row as `stored()` reads it back: an unset column is null, a time is its
 * UTC ISO text, `offer_id` is its number, and a jsonb value is `[value]`, so
 * a stored jsonb null (`[null]`) stays apart from no field (`null`). In a row
 * written here, `null` in a jsonb column is a jsonb null; elsewhere it is SQL
 * NULL.
 */
function asStored(row: Row): Row {
  return Object.fromEntries(
    COLUMNS.map(([name, type]) => {
      const value = row[name];
      if (value === undefined) return [name, null];
      if (type === 'jsonb') return [name, [value]];
      if (value instanceof Date) return [name, value.toISOString()];
      return [name, value];
    }),
  );
}

describe('the brand_terms_versions path map (#6420 Part 1b)', () => {
  it('maps every stored path of BrandTermsVersionSchema, `_id` and `__v` included, to its columns, and every column to one path or to `extra`', () => {
    const paths: string[] = [];
    BrandTermsVersionSchema.eachPath((name) => {
      paths.push(name);
    });
    expect(BrandTermsVersionSchema.get('collection')).toBe(TABLE);
    expect(BrandTermsVersionSchema.get('timestamps')).toEqual({
      createdAt: 'recorded_at',
      updatedAt: false,
    });
    expect(BrandTermsVersionSchema.get('versionKey')).toBe('__v');
    expect([...paths, '__v'].sort()).toEqual([...DECLARED_PATHS].sort());
    expect([...Object.values(MONGO_PATHS).flat(), 'extra'].sort()).toEqual(
      COLUMNS.map(([name]) => name).sort(),
    );
    for (const field of ['actor_id', 'actor_label', 'actor_role']) {
      expect(BrandTermsVersionSchema.path(field).options.default).toBeNull();
    }
  });

  it('gives every path a value column whose type holds its Mongoose type', () => {
    expect(PATH_TYPES.map(([path]) => path)).toEqual(
      DECLARED_PATHS.filter((path) => path !== '__v'),
    );
    for (const [path, instance, type] of PATH_TYPES) {
      expect([path, BrandTermsVersionSchema.path(path).instance]).toEqual([
        path,
        instance,
      ]);
      expect([path, TYPE_OF.get(MONGO_PATHS[path][0])]).toEqual([path, type]);
    }
  });

  it('maps the one compound MongoDB index, with no unique, sparse or partial option', () => {
    expect(BrandTermsVersionSchema.indexes().map(([fields]) => fields)).toEqual(
      [MONGO_INDEX],
    );
    const [, options] = BrandTermsVersionSchema.indexes()[0];
    expect(options).not.toHaveProperty('unique');
    expect(options).not.toHaveProperty('sparse');
    expect(options).not.toHaveProperty('partialFilterExpression');
  });
});

describeLive('brand_terms_versions on PostgreSQL (#6420 Part 1b)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let table: string;
  let expected: Row[];

  type Queryable = Pick<Pool | PoolClient, 'query'>;
  type Outcome = 'accepted' | { code?: string; constraint?: string };

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('brandterms');
    table = `"${schema}".${TABLE}`;
    pool = server.newPool(1);
    await applyAllMigrations(pool, schema);
    await pool.query("SELECT set_config('TimeZone', $1, false)", [
      process.env.TZ ?? 'UTC',
    ]);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    const relation = await pool.query('SELECT to_regclass($1)::text AS name', [
      table,
    ]);
    expect(relation.rows).toEqual([{ name: table.replaceAll('"', '') }]);
    await pool.query(`TRUNCATE ${table}`);
    expected = [];
  });

  /**
   * One INSERT with bound values: a time as its ISO text cast to timestamptz,
   * a jsonb value as its JSON text with no cast, so the column's own type
   * parses it.
   */
  async function insert(row: Row, on: Queryable = pool): Promise<Outcome> {
    const names = Object.keys(row).filter((name) => row[name] !== undefined);
    const binds = names.map((name, index) => {
      const type = TYPE_OF.get(name);
      if (type === undefined) throw new Error(`not a column: ${name}`);
      return type === 'timestamp with time zone'
        ? `$${index + 1}::timestamptz`
        : `$${index + 1}`;
    });
    const values = names.map((name) => {
      const value = row[name];
      if (TYPE_OF.get(name) === 'jsonb') return JSON.stringify(value);
      return value instanceof Date ? value.toISOString() : value;
    });
    const columns = names.map((name) => `"${name}"`).join(', ');
    try {
      await on.query(
        `INSERT INTO ${table} (${columns}) VALUES (${binds.join(', ')})`,
        values,
      );
      return 'accepted';
    } catch (error) {
      const { code, constraint } = error as {
        code?: string;
        constraint?: string;
      };
      return { code, constraint };
    }
  }

  /** Every stored row, decoys included, in id order, read as `asStored` writes it. */
  async function stored(on: Queryable = pool): Promise<Row[]> {
    const columns = COLUMNS.map(([name, type]) => {
      if (type === 'timestamp with time zone') {
        return `to_char("${name}" AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS "${name}"`;
      }
      if (type === 'jsonb') {
        return `CASE WHEN "${name}" IS NULL THEN NULL ELSE jsonb_build_array("${name}") END AS "${name}"`;
      }
      return type === 'exact_decimal'
        ? `"${name}"::text AS "${name}"`
        : `"${name}"`;
    });
    const { rows } = await on.query(
      `SELECT ${columns.join(', ')} FROM ${table} ORDER BY id`,
    );
    return (rows as Row[]).map((row) => ({
      ...row,
      offer_id: row.offer_id === null ? null : Number(row.offer_id),
    }));
  }

  async function expectStored() {
    const rows = await stored();
    expect(rows).toHaveLength(expected.length);
    expect(rows).toStrictEqual(expected);
  }

  /** Stores a row the table must take: a refusal fails here, as the received answer. */
  async function accepted(row: Row) {
    expect(await insert(row)).toBe('accepted');
    expected.push(asStored(row));
    expected.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
    await expectStored();
  }

  /** Expects the refusal by SQLSTATE and constraint name, and every stored row kept. */
  async function refused(
    row: Row,
    code: string,
    constraint?: Check | 'exact_decimal_finite' | `${typeof TABLE}_pkey`,
  ) {
    expect(await insert(row)).toEqual({ code, constraint });
    await expectStored();
  }

  /** Runs `work` on one connection in a transaction that is rolled back. */
  async function rolledBack<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      return await work(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  describe('the catalog', () => {
    it('builds every column with its type, collation, nullability and no default', async () => {
      const { rows } = await pool.query(
        'SELECT a.attname AS name, ' +
          "CASE WHEN t.typtype = 'd' THEN t.typname::text " +
          'ELSE format_type(a.atttypid, a.atttypmod) END AS type, ' +
          'c.collname AS collation, a.attnotnull AS required, ' +
          'pg_get_expr(d.adbin, d.adrelid) AS default ' +
          'FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid ' +
          'LEFT JOIN pg_collation c ON c.oid = a.attcollation ' +
          'LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum ' +
          'WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ' +
          'ORDER BY a.attnum',
        [table],
      );
      expect(rows).toStrictEqual(
        COLUMNS.map(([name, type, collation]) => ({
          name,
          type,
          collation,
          required: name === 'id',
          default: null,
        })),
      );
    });

    it('builds the primary key and the nonunique, nonpartial compound index: four ascending keys, each NULLS FIRST', async () => {
      const { rows } = await pool.query(
        "SELECT indexname, replace(indexdef, schemaname || '.', '') AS definition " +
          'FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname',
        [schema, TABLE],
      );
      expect(
        rows.map(({ indexname, definition }) => [indexname, definition]),
      ).toEqual([
        [
          TABLE + '_pkey',
          `CREATE UNIQUE INDEX ${TABLE}_pkey ON ${TABLE} USING btree (id)`,
        ],
        [
          INDEX,
          `CREATE INDEX ${INDEX} ON ${TABLE} USING btree (scope NULLS FIRST, ` +
            'offer_source NULLS FIRST, offer_id NULLS FIRST, effective_from NULLS FIRST)',
        ],
      ]);
    });

    it('has a refusal case for every CHECK, and every case names one that exists', async () => {
      const { rows } = await pool.query(
        'SELECT conname::text AS name FROM pg_constraint ' +
          "WHERE conrelid = $1::regclass AND contype = 'c' " +
          'ORDER BY conname COLLATE "C"',
        [table],
      );
      expect(rows.map(({ name }) => name)).toEqual([...CHECKS]);
    });
  });

  describe('every column, read back', () => {
    it('keeps every field distinct, and lets a second row omit every optional field', async () => {
      await accepted(FULL);
      expect((await stored())[0]).toMatchObject({
        effective_from: '2026-11-03T00:00:00.123Z',
        recorded_at: '2026-11-03T19:15:30.456Z',
        offer_id: OFFER_ID,
      });
      await accepted({ id: hex(2) });
      await accepted({ ...offer(3, 4), version: 0 });
    });

    it('keeps __v as an integer: 0 and 2^31-1 stored, 2^31 refused (22003), a __v no writer reaches', async () => {
      await accepted({ id: hex(1), version: 0 });
      await accepted({ id: hex(2), version: 2_147_483_647 });
      await refused({ id: hex(3), version: 2_147_483_648 }, '22003');
    });

    it.each(SESSION_TIME_ZONES)(
      'reads every time back as the instant written, with the session in %s',
      async (zone) => {
        await rolledBack(async (client) => {
          await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
          const shown = await client.query('SHOW TimeZone');
          expect(shown.rows).toEqual([{ TimeZone: zone }]);
          expect(await insert(FULL, client)).toBe('accepted');
          expect(await stored(client)).toStrictEqual([asStored(FULL)]);
        });
        await expectStored();
      },
    );

    it('stores sparse fee versions and the historical stamp row, its undeclared keys in extra', async () => {
      await accepted({
        id: hex(1),
        scope: 'fee_structure',
        ...dated(1),
        before: { fee_percent: 15, global_max_cap: 90 },
      });
      await accepted({
        id: hex(2),
        ...dated(2),
        extra: {
          kind: 'fee_structure',
          fee_percent: 25,
          global_max_cap: 90000,
        },
      });
    });

    it('keeps raw actor values, and keeps a jsonb null and an empty value apart from a missing field', async () => {
      await accepted({
        ...offer(1, 1),
        effective_from: null,
        effective_from_kind: 'string',
        effective_from_raw: '2026-11-02T00:00:00.000Z',
        actor_id_is_null: true,
        actor_label: 7,
        actor_role: 42,
        before: 'synthetic text',
        after: AFTER,
      });
      await accepted({
        ...offer(2, 2),
        actor_id_is_null: true,
        actor_label: '',
        actor_role: 42,
      });
      await accepted({
        id: hex(3),
        actor_label: null,
        actor_role: null,
        before: null,
        after: {},
      });
      await accepted({ id: hex(4), before: [] });
      await accepted({ id: hex(5) });
    });

    it('orders a jsonb object by its keys, shorter first: the order the writers already use (a known difference)', async () => {
      await accepted({
        id: hex(1),
        scope: 'offer',
        before: { cap_currency: 'THB', member_rate: 3, max_cap: 100 },
        after: { max_cap: 120, member_rate: 3, cap_currency: 'THB' },
      });
      await accepted({
        id: hex(2),
        scope: 'fee_structure',
        before: { global_max_cap: 90, fee_percent: 15 },
        after: { fee_percent: 12, global_max_cap: 90 },
      });
      const { rows } = await pool.query(
        `SELECT before::text AS before, after::text AS after FROM ${table} ORDER BY id`,
      );
      expect(rows).toEqual([
        {
          before: '{"max_cap": 100, "member_rate": 3, "cap_currency": "THB"}',
          after: '{"max_cap": 120, "member_rate": 3, "cap_currency": "THB"}',
        },
        {
          before: '{"fee_percent": 15, "global_max_cap": 90}',
          after: '{"fee_percent": 12, "global_max_cap": 90}',
        },
      ]);
    });
  });

  describe('the keys', () => {
    it('refuses a missing primary key and a duplicate id, and accepts duplicate history keys', async () => {
      await accepted(offer(1, 3));
      await accepted(offer(2, 3));
      await refused({ scope: 'offer' }, '23502');
      await refused(offer(1, 7), '23505', `${TABLE}_pkey`);
    });

    const badIds = [
      ['empty', ''],
      ['padded', ' ' + hex(2) + ' '],
      ['23 hex digits', hex(2).slice(1)],
      ['25 hex digits', hex(2) + 'b'],
      ['uppercase', hex(2).toUpperCase()],
      ['embedded', 'prefix-' + hex(2) + '-suffix'],
      ['non-hex', 'g' + hex(2).slice(1)],
      ['trailing newline', hex(2) + '\n'],
    ];
    describe.each(['id', 'fee_rate_id', 'offer_ref'] as const)(
      '%s shape',
      (column) => {
        it.each(badIds)(
          'refuses %s beside a valid id',
          async (_label, value) => {
            await accepted({ id: hex(1), [column]: hex(1) });
            await refused(
              { id: hex(2), [column]: value },
              '23514',
              `${TABLE}_${column}_hex`,
            );
          },
        );
      },
    );
  });

  describe('the presence and kind markers', () => {
    it('refuses a false actor null marker and a stored actor id marked null', async () => {
      await accepted({ id: hex(1), actor_id_is_null: true });
      await accepted({ id: hex(2), actor_id: 'actor-2' });
      for (const fields of [
        { actor_id_is_null: false },
        { actor_id: 'actor-3', actor_id_is_null: true },
      ]) {
        await refused(
          { id: hex(3), ...fields },
          '23514',
          `${TABLE}_actor_id_null_marker`,
        );
      }
    });

    it('enforces every effective_from kind and its exclusive payload, including SQL UNKNOWN', async () => {
      const payloads = {
        missing: {},
        date: { effective_from: instant(2) },
        number: { effective_from_raw: 7 },
        string: { effective_from_raw: 'not a date' },
        jsonNull: { effective_from_raw: null },
        object: { effective_from_raw: {} },
        array: { effective_from_raw: [] },
        boolean: { effective_from_raw: true },
        dateAndNumber: { effective_from: instant(2), effective_from_raw: 9 },
        dateAndString: {
          effective_from: instant(2),
          effective_from_raw: 'text too',
        },
      };
      let n = 0;
      for (const [kind, allowed] of [
        [null, 'missing'],
        ['null', 'missing'],
        ['date', 'date'],
        ['number', 'number'],
        ['string', 'string'],
        ['DATE', undefined],
      ] as const) {
        for (const [shape, payload] of Object.entries(payloads)) {
          const row = { id: hex(++n), effective_from_kind: kind, ...payload };
          if (allowed === shape) {
            await accepted(row);
          } else {
            await refused(row, '23514', `${TABLE}_effective_from_kind`);
          }
        }
      }
    });

    it('enforces every offer_id kind and its exclusive payload: a number of any size or scale, a text, a stored null, no field', async () => {
      const payloads = {
        missing: {},
        largeFraction: { offer_id: OFFER_ID },
        negativeFraction: { offer_id: -1.5 },
        zero: { offer_id: 0 },
        aboveBigint: { offer_id: 2 ** 64 },
        largest: { offer_id: Number.MAX_VALUE },
        smallest: { offer_id: -Number.MAX_VALUE },
        text: { offer_id_text: '7001' },
        emptyText: { offer_id_text: '' },
        numberAndText: { offer_id: OFFER_ID, offer_id_text: '7001' },
      };
      const allowedPayloads: Array<[string | null, string[]]> = [
        [null, ['missing']],
        ['null', ['missing']],
        [
          'number',
          [
            'largeFraction',
            'negativeFraction',
            'zero',
            'aboveBigint',
            'largest',
            'smallest',
          ],
        ],
        ['string', ['text', 'emptyText']],
        ['NUMBER', []],
      ];
      let n = 0;
      for (const [kind, allowed] of allowedPayloads) {
        for (const [shape, payload] of Object.entries(payloads)) {
          const row = { id: hex(++n), offer_id_kind: kind, ...payload };
          if (allowed.includes(shape)) {
            await accepted(row);
          } else {
            await refused(row, '23514', `${TABLE}_offer_id_kind`);
          }
        }
      }
    });

    it.each([
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
    ])(
      'refuses an offer_id of %s, by exact_decimal, beside a finite one',
      async (_label, value) => {
        await accepted(offer(1, 1));
        await refused(
          { ...offer(2, 1), offer_id: value },
          '23514',
          'exact_decimal_finite',
        );
      },
    );
  });

  describe('extra, the undeclared top-level keys', () => {
    it('stores a non-empty object, keys named like columns included, and refuses {} and every other JSON type', async () => {
      await accepted({
        id: hex(1),
        extra: {
          kind: 'fee_structure',
          fee_percent: 25,
          global_max_cap: 90000,
        },
      });
      await accepted({
        id: hex(2),
        extra: { id: 'synthetic', version: 2, legacy_note: null },
      });
      let n = 2;
      for (const value of [{}, [], ['kind'], 'kind', 7, true, null]) {
        await refused(
          { id: hex(++n), extra: value },
          '23514',
          `${TABLE}_extra_object`,
        );
      }
    });

    it.each(DECLARED_PATHS)(
      'refuses the declared path %s inside extra, beside an undeclared key',
      async (path) => {
        await accepted({ id: hex(1), extra: { kind: 'offer' } });
        await refused(
          { id: hex(2), extra: { kind: 'offer', [path]: null } },
          '23514',
          `${TABLE}_extra_undeclared`,
        );
      },
    );
  });

  describe('the reads the index serves', () => {
    const STAMP =
      "WHERE effective_from_kind = 'date' AND effective_from > $1::timestamptz";
    const FIRST = ' ORDER BY effective_from ASC, id ASC LIMIT 1';
    /** The history: dates, then texts, then numbers, then none, each newest first; then id. */
    const HISTORY_ORDER =
      "ORDER BY CASE effective_from_kind WHEN 'date' THEN 3 WHEN 'string' THEN 2 " +
      "WHEN 'number' THEN 1 ELSE 0 END DESC, effective_from DESC, " +
      "CASE WHEN effective_from_kind = 'string' THEN effective_from_raw #>> '{}' END " +
      'COLLATE "C" DESC, ' +
      "CASE WHEN effective_from_kind = 'number' THEN effective_from_raw END DESC, id DESC";

    it('stamps the first later date in each scope with exact offer keys and an ascending id tie-break', async () => {
      const fee = (n: number, day: number) => ({
        id: hex(n),
        scope: 'fee_structure',
        ...dated(day),
        before: { fee_percent: n, global_max_cap: 200 + n },
      });
      await accepted(offer(1, 3, { offer_source: 'impact' }));
      await accepted(offer(2, 3, { offer_source: 'involve-extra' }));
      await accepted(offer(3, 3, { offer_source: 'INVOLVE' }));
      await accepted(offer(4, 3, { offer_id: OFFER_ID + 1 }));
      await accepted(offer(5, 3, { scope: 'offers' }));
      await accepted(offer(6, 3, { scope: 'OFFER' }));
      await accepted(offer(7, 4, { scope: 'fee_structure' }));
      await accepted(offer(8, 2));
      await accepted(offer(9, 1));
      await accepted({
        ...offer(10, 3),
        effective_from: null,
        effective_from_kind: 'string',
        effective_from_raw: instant(3).toISOString(),
      });
      await accepted(fee(11, 2));
      await accepted(fee(13, 4));
      await accepted(fee(14, 3));
      await accepted(fee(12, 3));
      await accepted(offer(18, 5));
      await accepted(offer(17, 4, { before: AFTER }));
      await accepted(offer(16, 4, { before: BEFORE }));

      const cutoff = instant(2).toISOString();
      const from = `SELECT id, before FROM ${table} ${STAMP}`;
      const feeStamp = await pool.query(
        from + " AND scope = 'fee_structure'" + FIRST,
        [cutoff],
      );
      expect(feeStamp.rows).toEqual([
        { id: hex(12), before: { fee_percent: 12, global_max_cap: 212 } },
      ]);
      const offerStamp = await pool.query(
        from +
          " AND scope = 'offer' AND offer_source = $2 AND offer_id = $3" +
          FIRST,
        [cutoff, 'involve', OFFER_ID],
      );
      expect(offerStamp.rows).toEqual([{ id: hex(16), before: BEFORE }]);
    });

    it('reads one offer history by exact keys, BSON time kind and descending id', async () => {
      const timeText = '2026-11-03T06:00:00.000Z';
      const version = (n: number, day: number, fields: Row = {}) =>
        offer(n, day, { offer_id: 7001, ...fields });
      await accepted(version(1, 8, { offer_ref: hex(901) }));
      await accepted(version(2, 8, { offer_source: 'impact' }));
      await accepted(version(3, 8, { offer_source: 'involve-extra' }));
      await accepted(version(4, 8, { offer_source: 'INVOLVE' }));
      await accepted(version(5, 8, { scope: 'fee_structure' }));
      await accepted(version(6, 8, { scope: 'offers' }));
      await accepted(version(7, 8, { scope: 'OFFER' }));
      await accepted(version(8, 8, { offer_id: 7000 }));
      await accepted(
        version(9, 8, {
          offer_id: null,
          offer_id_kind: 'string',
          offer_id_text: '7001',
        }),
      );
      await accepted(version(10, 3, { offer_id: null, offer_id_kind: 'null' }));
      await accepted(version(11, 3, { offer_id: null, offer_id_kind: null }));
      const times = [
        [12, 'number', 7],
        [13, 'string', timeText],
        [14, 'null', undefined],
        [15, 'string', 'not a date'],
        [16, 'number', 9],
        [17, null, undefined],
      ] as const;
      for (const [id, kind, value] of times) {
        await accepted({
          ...version(id, 6),
          effective_from: null,
          effective_from_kind: kind,
          ...(value === undefined ? {} : { effective_from_raw: value }),
        });
      }
      await accepted(version(19, 2));
      await accepted(version(18, 2));

      const history = async (number: number | null, includeNull: boolean) => {
        const { rows } = await pool.query(
          `SELECT id, offer_id_kind FROM ${table} ` +
            "WHERE scope = 'offer' AND offer_source = $1 AND offer_ref = $2 " +
            'AND (offer_id = $3 OR ($4 AND offer_id IS NULL ' +
            "AND (offer_id_kind = 'null' OR offer_id_kind IS NULL))) " +
            HISTORY_ORDER,
          ['involve', OFFER_REF, number, includeNull],
        );
        return rows;
      };
      const numbered = [19, 18, 15, 13, 16, 12, 17, 14].map((n) => ({
        id: hex(n),
        offer_id_kind: 'number',
      }));
      const withoutNumber = [
        { id: hex(11), offer_id_kind: null },
        { id: hex(10), offer_id_kind: 'null' },
      ];
      expect(await history(7001, false)).toEqual(numbered);
      expect(await history(null, true)).toEqual(withoutNumber);
      expect(await history(7001, true)).toEqual([
        ...withoutNumber,
        ...numbered,
      ]);
    });

    it('serves each read shape through the compound index, the history offer_ref and the id tie-breaks outside it', async () => {
      await accepted(offer(1, 3));
      await accepted({ ...offer(2, 4), scope: 'fee_structure' });
      const after = `'${instant(2).toISOString()}'::timestamptz`;
      const plans = await rolledBack(async (client) => {
        await client.query('SET LOCAL enable_seqscan = off');
        await client.query('SET LOCAL enable_bitmapscan = off');
        const explain = async (read: string) => {
          const { rows } = await client.query(`EXPLAIN (COSTS OFF) ${read}`);
          return rows.map((row) => String(row['QUERY PLAN']));
        };
        const stamp = `SELECT id, before FROM ${table} WHERE effective_from_kind = 'date' AND effective_from > ${after}`;
        const history = `SELECT id FROM ${table} WHERE scope = 'offer' AND offer_source = 'involve' AND offer_ref = '${OFFER_REF}' AND `;
        return {
          offerStamp: await explain(
            `${stamp} AND scope = 'offer' AND offer_source = 'involve' AND offer_id = ${OFFER_ID}${FIRST}`,
          ),
          feeStamp: await explain(
            `${stamp} AND scope = 'fee_structure'${FIRST}`,
          ),
          historyOfANumber: await explain(
            `${history}offer_id = 7001 ${HISTORY_ORDER}`,
          ),
          historyOfNoNumber: await explain(
            `${history}offer_id IS NULL AND (offer_id_kind = 'null' OR offer_id_kind IS NULL) ${HISTORY_ORDER}`,
          ),
          historyOfANumberAndNull: await explain(
            `${history}(offer_id = 7001 OR (offer_id IS NULL AND (offer_id_kind = 'null' OR offer_id_kind IS NULL))) ${HISTORY_ORDER}`,
          ),
        };
      });
      const lineOf = (plan: string[], label: string) =>
        plan
          .map((line) => line.trim())
          .find((line) => line.startsWith(label)) ?? '';
      const scanOf = (plan: string[]) =>
        plan.filter((line) => line.includes(' Scan '));
      for (const [read, plan] of Object.entries(plans)) {
        expect([read, scanOf(plan)]).toEqual([
          read,
          [expect.stringContaining(`Index Scan using ${INDEX} on ${TABLE}`)],
        ]);
        expect([read, lineOf(plan, 'Index Cond:')]).toEqual([
          read,
          expect.stringMatching(/scope = /),
        ]);
      }
      expect(lineOf(plans.offerStamp, 'Index Cond:')).toMatch(
        /scope = .*offer_source = .*offer_id.* = .*effective_from > /,
      );
      expect(lineOf(plans.feeStamp, 'Index Cond:')).toMatch(
        /scope = 'fee_structure'.*effective_from > /,
      );
      expect(lineOf(plans.historyOfANumber, 'Index Cond:')).toMatch(
        /scope = .*offer_source = .*offer_id.* = /,
      );
      expect(lineOf(plans.historyOfNoNumber, 'Index Cond:')).toMatch(
        /scope = .*offer_source = .*offer_id IS NULL/,
      );
      // A number or no number: the two-key prefix, the rest a filter.
      expect(lineOf(plans.historyOfANumberAndNull, 'Index Cond:')).toMatch(
        /^Index Cond: \(\(scope = 'offer'::text\) AND \(offer_source = 'involve'::text\)\)$/,
      );
      for (const plan of [
        plans.historyOfANumber,
        plans.historyOfNoNumber,
        plans.historyOfANumberAndNull,
      ]) {
        expect(lineOf(plan, 'Index Cond:')).not.toContain('offer_ref');
        expect(lineOf(plan, 'Filter:')).toContain('offer_ref');
      }
    });
  });
});
