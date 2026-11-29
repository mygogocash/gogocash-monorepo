import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { BrandTermsVersionSchema } from 'src/withdraw/schemas/brand-terms-version.schema';

import { applyAllMigrations, type Row } from './money-core.testing';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn('[brand terms versions schema] skipped: ' + skipReason);
}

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
  ['offer_id', 'double precision', null],
  ['offer_id_kind', 'text', 'C'],
  ['offer_id_text', 'text', 'C'],
  ['recorded_at', 'timestamp with time zone', null],
  ['version', 'integer', null],
  ['extra', 'jsonb', null],
] as const;

const MONGO_INDEX = {
  scope: 1,
  offer_source: 1,
  offer_id: 1,
  effective_from: 1,
};
const INDEX = 'scope_1_offer_source_1_offer_id_1_effective_from_1';
const TABLE = 'brand_terms_versions';
const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const hex = (n: number) => 'abcdef' + n.toString(16).padStart(18, '0');
const instant = (day: number) =>
  new Date(Date.UTC(2026, 10, day, 0, 0, 0, 123));
const dated = (day: number) => ({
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

describe('BrandTermsVersion Mongoose mapping', () => {
  it('maps every stored path, including the timestamps and version key', () => {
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
    expect([...paths, '__v'].sort()).toEqual(Object.keys(MONGO_PATHS).sort());
    expect([...Object.values(MONGO_PATHS).flat(), 'extra'].sort()).toEqual(
      COLUMNS.map(([name]) => name).sort(),
    );
    for (const field of ['actor_id', 'actor_label', 'actor_role']) {
      expect(BrandTermsVersionSchema.path(field).options.default).toBeNull();
    }
    for (const field of ['before', 'after', 'offer_ref']) {
      expect(BrandTermsVersionSchema.path(field).instance).toBe('Mixed');
    }
  });

  it('maps the compound MongoDB index and only the implicit id key', () => {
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

  async function insert(row: Row) {
    const entries = Object.entries(row);
    const values = entries.map(([name, value]) => {
      const type = COLUMNS.find(([column]) => column === name)?.[1];
      if (type === 'jsonb') return JSON.stringify(value);
      if (value instanceof Date) return value.toISOString();
      return value;
    });
    const placeholders = entries.map(([name], index) => {
      const param = '$' + (index + 1);
      const type = COLUMNS.find(([column]) => column === name)?.[1];
      if (type === 'timestamp with time zone') return param + '::timestamptz';
      if (type === 'jsonb') return param + '::jsonb';
      return param;
    });
    const columns = entries.map(([name]) => `"${name}"`).join(', ');
    try {
      await pool.query(
        `INSERT INTO ${table} (${columns}) VALUES (${placeholders.join(', ')})`,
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

  async function expectStored() {
    const utcColumn = (name: string) =>
      `to_char(${name} AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS ${name}`;
    const columns = COLUMNS.map(([name, type]) =>
      type === 'timestamp with time zone' ? utcColumn(name) : `"${name}"`,
    );
    const { rows } = await pool.query(
      `SELECT ${columns.join(', ')} FROM ${table} ORDER BY id`,
    );
    expect(rows).toHaveLength(expected.length);
    expect(rows).toStrictEqual(expected);
  }

  async function accepted(row: Row, answer: Row = row) {
    expect(await insert(row)).toBe('accepted');
    expected.push(
      Object.fromEntries(
        COLUMNS.map(([name]) => {
          const value = answer[name];
          return [
            name,
            value instanceof Date ? value.toISOString() : (value ?? null),
          ];
        }),
      ),
    );
    expected.sort((a, b) => String(a.id).localeCompare(String(b.id), 'en'));
    await expectStored();
  }

  async function refused(row: Row, code: string, constraint?: string) {
    expect(await insert(row)).toEqual({ code, constraint });
    await expectStored();
  }

  it('builds every column with its type, collation, nullability and no default', async () => {
    const { rows } = await pool.query(
      'SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, ' +
        'c.collname AS collation, a.attnotnull AS required, ' +
        'pg_get_expr(d.adbin, d.adrelid) AS default ' +
        'FROM pg_attribute a LEFT JOIN pg_collation c ON c.oid = a.attcollation ' +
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

  it('builds the primary key and the nonunique, nonpartial compound index in order', async () => {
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
        'CREATE UNIQUE INDEX ' +
          TABLE +
          '_pkey ON ' +
          TABLE +
          ' USING btree (id)',
      ],
      [
        INDEX,
        'CREATE INDEX ' +
          INDEX +
          ' ON ' +
          TABLE +
          ' USING btree (scope, offer_source, offer_id, effective_from)',
      ],
    ]);
  });

  it('keeps every field distinct, and lets a second row omit every optional field', async () => {
    const row = {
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
    await accepted(row, {
      ...row,
      effective_from: '2026-11-03T00:00:00.123Z',
      recorded_at: '2026-11-03T19:15:30.456Z',
    });
    await accepted({ id: hex(2) });
    await accepted({ ...offer(3, 4), version: 0 });
  });

  it('stores sparse fee versions and the historical stamp row with undeclared keys', async () => {
    await accepted({
      id: hex(1),
      scope: 'fee_structure',
      ...dated(1),
      before: { fee_percent: 15, global_max_cap: 90 },
    });
    await accepted({
      id: hex(2),
      ...dated(2),
      extra: { kind: 'fee_structure', fee_percent: 25, global_max_cap: 90000 },
    });
  });

  it('keeps raw actor values and distinguishes JSON null and empty values from missing fields', async () => {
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
    const { rows } = await pool.query(
      'SELECT id, actor_id_is_null, jsonb_typeof(actor_label) AS label, ' +
        'jsonb_typeof(actor_role) AS role, jsonb_typeof(before) AS before, ' +
        'jsonb_typeof(after) AS after FROM ' +
        table +
        ' ORDER BY id',
    );
    expect(rows).toEqual([
      {
        id: hex(1),
        actor_id_is_null: true,
        label: 'number',
        role: 'number',
        before: 'string',
        after: 'object',
      },
      {
        id: hex(2),
        actor_id_is_null: true,
        label: 'string',
        role: 'number',
        before: null,
        after: null,
      },
      {
        id: hex(3),
        actor_id_is_null: null,
        label: 'null',
        role: 'null',
        before: 'null',
        after: 'object',
      },
      {
        id: hex(4),
        actor_id_is_null: null,
        label: null,
        role: null,
        before: 'array',
        after: null,
      },
      {
        id: hex(5),
        actor_id_is_null: null,
        label: null,
        role: null,
        before: null,
        after: null,
      },
    ]);
  });

  it('refuses a missing primary key and a duplicate id, and accepts duplicate history keys', async () => {
    await accepted(offer(1, 3));
    await accepted(offer(2, 3));
    await refused({ scope: 'offer' }, '23502');
    await refused(offer(1, 7), '23505', TABLE + '_pkey');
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
  describe.each(['id', 'fee_rate_id', 'offer_ref'])('%s shape', (column) => {
    it.each(badIds)('refuses %s beside a valid id', async (_label, value) => {
      await accepted({ id: hex(1), [column]: hex(1) });
      await refused(
        { id: hex(2), [column]: value },
        '23514',
        TABLE + '_' + column + '_hex',
      );
    });
  });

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
        TABLE + '_actor_id_null_marker',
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
          await refused(row, '23514', TABLE + '_effective_from_kind');
        }
      }
    }
  });

  it('enforces every offer_id kind, accepts finite fractions and refuses nonfinite numbers', async () => {
    const payloads = {
      missing: {},
      largeFraction: { offer_id: OFFER_ID },
      negativeFraction: { offer_id: -1.5 },
      zero: { offer_id: 0 },
      largest: { offer_id: Number.MAX_VALUE },
      smallest: { offer_id: -Number.MAX_VALUE },
      text: { offer_id_text: '7001' },
      emptyText: { offer_id_text: '' },
      numberAndText: { offer_id: OFFER_ID, offer_id_text: '7001' },
      nan: { offer_id: Number.NaN },
      positiveInfinity: { offer_id: Number.POSITIVE_INFINITY },
      negativeInfinity: { offer_id: Number.NEGATIVE_INFINITY },
    };
    const allowedPayloads: Array<[string | null, string[]]> = [
      [null, ['missing']],
      ['null', ['missing']],
      [
        'number',
        ['largeFraction', 'negativeFraction', 'zero', 'largest', 'smallest'],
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
          await refused(row, '23514', TABLE + '_offer_id_kind');
        }
      }
    }
  });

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
    const from =
      'SELECT id, before FROM ' +
      table +
      " WHERE effective_from_kind = 'date' AND effective_from > $1::timestamptz";
    const first = ' ORDER BY effective_from ASC, id ASC LIMIT 1';
    const feeStamp = await pool.query(
      from + " AND scope = 'fee_structure'" + first,
      [cutoff],
    );
    expect(feeStamp.rows).toEqual([
      { id: hex(12), before: { fee_percent: 12, global_max_cap: 212 } },
    ]);
    const offerStamp = await pool.query(
      from +
        " AND scope = 'offer' AND offer_source = $2 AND offer_id = $3" +
        first,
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
        'SELECT id, offer_id_kind FROM ' +
          table +
          " WHERE scope = 'offer' AND offer_source = $1 AND offer_ref = $2 " +
          'AND (offer_id = $3 OR ($4 AND offer_id IS NULL ' +
          "AND (offer_id_kind = 'null' OR offer_id_kind IS NULL))) " +
          "ORDER BY CASE effective_from_kind WHEN 'date' THEN 3 WHEN 'string' THEN 2 WHEN 'number' THEN 1 ELSE 0 END DESC, " +
          'effective_from DESC, ' +
          "CASE WHEN effective_from_kind = 'string' THEN effective_from_raw #>> '{}' END COLLATE \"C\" DESC, " +
          "CASE WHEN effective_from_kind = 'number' THEN effective_from_raw END DESC, id DESC",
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
    expect(await history(7001, true)).toEqual([...withoutNumber, ...numbered]);
  });
});
