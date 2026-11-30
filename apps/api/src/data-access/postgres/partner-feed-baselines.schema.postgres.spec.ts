import type { Pool, PoolClient } from 'pg';

import { PartnerFeedBaselineSchema } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { applyAllMigrations } from './money-core.testing';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[partner feed baselines schema] skipped: ${skipReason}`);
}

const TABLE = 'partner_feed_baselines';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const TIME_TYPE = 'timestamp with time zone';
const COLUMN_TYPES = {
  accepted_at: TIME_TYPE,
  accepted_by_id: 'text',
  accepted_by_label: 'text',
  accepted_count: 'double precision',
  accepted_previous_count: 'double precision',
  accepted_reason: 'text',
  accepted_refused_at: TIME_TYPE,
  created_at: TIME_TYPE,
  id: 'text',
  last_good_at: TIME_TYPE,
  last_good_count: 'double precision',
  last_refused_at: TIME_TYPE,
  last_refused_count: 'double precision',
  last_refused_why: 'text',
  raw_fields: 'jsonb',
  updated_at: TIME_TYPE,
  version: 'integer',
} as const;

const COLUMNS = Object.entries(COLUMN_TYPES);
const SELECT_COLUMNS = COLUMNS.map(([name, type]) =>
  type === TIME_TYPE
    ? `to_char(${name} AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ${name}`
    : name,
).join(', ');
const EMPTY_COLUMNS = Object.fromEntries(COLUMNS.map(([name]) => [name, null]));

type Row = Partial<Record<keyof typeof COLUMN_TYPES, unknown>>;

const FULL_ROW = {
  id: 'involve',
  last_good_count: 12.5,
  last_good_at: new Date('2026-11-10T00:01:02.003+07:00').toISOString(),
  last_refused_count: -1,
  last_refused_at: new Date('2026-11-11T01:02:03.004-05:00').toISOString(),
  last_refused_why: 'short_list',
  accepted_count: 31,
  accepted_previous_count: 2.5,
  accepted_refused_at: new Date('2026-11-12T02:03:04.005+07:00').toISOString(),
  accepted_at: new Date('2026-11-13T03:04:05.006-05:00').toISOString(),
  accepted_by_id: 'synthetic-operator',
  accepted_by_label: 'Synthetic label',
  accepted_reason: 'Synthetic acceptance reason',
  created_at: new Date('2026-11-09T04:05:06.007+07:00').toISOString(),
  updated_at: new Date('2026-11-14T05:06:07.008-05:00').toISOString(),
  version: 4,
  raw_fields: { synthetic_legacy_field: 'legacy value' },
} satisfies Row;

const LEGACY_ROW = {
  id: 'involve',
  last_good_count: 0,
  last_refused_count: -1,
  last_refused_why: 'other',
  accepted_previous_count: 2.5,
  raw_fields: {
    last_good_at: 'not a date',
    last_refused_at: '2026-11-12T00:00:00.000Z',
    accepted_at: '2026-11-13T00:00:00.000Z',
    accepted_count: 'x',
    accepted_by_label: 42,
  },
} satisfies Row;

const LIMITS = [
  ['accepted_by_id', 128],
  ['accepted_by_label', 320],
  ['accepted_reason', 500],
] as const;

function storedRows(rows: readonly Row[]) {
  return rows
    .map((row) => ({ ...EMPTY_COLUMNS, ...row }))
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
}

describeLive('partner_feed_baselines schema (#6413 Part 4a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let client: PoolClient;
  let schema: string;
  let table: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('partnerfeed');
    table = `"${schema}"."${TABLE}"`;
    await applyAllMigrations(pool, schema);
  });

  beforeEach(async () => {
    client = await pool.connect();
    const { rows } = await client.query(
      'SELECT to_regclass($1) AS table_name',
      [table],
    );
    if (rows[0].table_name !== null) await client.query(`TRUNCATE ${table}`);
  });

  afterEach(() => client?.release(true));
  afterAll(async () => server?.stop());

  async function insert(row: Row) {
    const entries = Object.entries(row);
    const columns = entries.map(([name]) => name);
    const parameters = columns.map(
      (name, index) =>
        `$${index + 1}${COLUMN_TYPES[name as keyof Row] === TIME_TYPE ? '::timestamptz' : ''}`,
    );
    try {
      await client.query(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${parameters.join(', ')})`,
        entries.map(([, value]) => value),
      );
      return 'accepted';
    } catch (error) {
      return {
        code: (error as { code?: string }).code,
        constraint: (error as { constraint?: string }).constraint,
      };
    }
  }

  async function expectRows(expected: readonly Row[]) {
    const { rowCount, rows } = await client.query(
      `SELECT ${SELECT_COLUMNS} FROM ${table} ORDER BY id`,
    );
    expect(rowCount).toBe(expected.length);
    expect(rows).toStrictEqual(storedRows(expected));
  }

  async function accepted(row: Row, previous: readonly Row[] = []) {
    expect(await insert(row)).toBe('accepted');
    await expectRows([...previous, row]);
  }

  async function refused(
    row: Row,
    code: string,
    constraint: string | undefined,
    previous: readonly Row[] = [],
  ) {
    expect(await insert(row)).toStrictEqual({ code, constraint });
    await expectRows(previous);
  }

  it('maps every Mongoose path to a typed column and a nullable version', () => {
    const mongoPaths = Object.keys(PartnerFeedBaselineSchema.paths);
    const versionKey = PartnerFeedBaselineSchema.get('versionKey');
    if (versionKey) mongoPaths.push(versionKey);
    const renamed: Record<string, string> = {
      _id: 'id',
      __v: 'version',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    };
    expect(mongoPaths.map((path) => renamed[path] ?? path).sort()).toEqual(
      Object.keys(COLUMN_TYPES).filter((name) => name !== 'raw_fields'),
    );
  });

  it('pins every column type, collation, nullability and absence of defaults', async () => {
    const { rows } = await client.query(
      `SELECT a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type,
              c.collname AS collation, a.attnotnull AS required,
              pg_get_expr(d.adbin, d.adrelid) AS default_value
         FROM pg_attribute a
         LEFT JOIN pg_collation c ON c.oid = a.attcollation
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attname COLLATE "C"`,
      [table],
    );
    expect(rows).toStrictEqual(
      COLUMNS.map(([column_name, type]) => ({
        column_name,
        type,
        collation:
          type === 'text'
            ? ['id', 'last_refused_why'].includes(column_name)
              ? 'C'
              : 'default'
            : null,
        required: column_name === 'id',
        default_value: null,
      })),
    );
  });

  it('has only the primary btree index on the network name', async () => {
    const { rows } = await client.query(
      `SELECT indexrelid::regclass::text AS name, indisprimary AS primary_key,
              indisunique AS unique_key, am.amname AS method,
              pg_get_indexdef(indexrelid, 1, false) AS key,
              indpred IS NULL AS unconditional, indnatts AS columns
         FROM pg_index
         JOIN pg_class ON pg_class.oid = indexrelid
         JOIN pg_am am ON am.oid = pg_class.relam
        WHERE indrelid = to_regclass($1)`,
      [table],
    );
    expect(rows).toStrictEqual([
      {
        name: `${schema}.${TABLE}_pkey`,
        primary_key: true,
        unique_key: true,
        method: 'btree',
        key: 'id',
        unconditional: true,
        columns: 1,
      },
    ]);
  });

  it.each(['Asia/Bangkok', 'UTC'])(
    'round-trips every typed column and all six instants in a %s session',
    async (zone) => {
      await client.query("SELECT set_config('TimeZone', $1, false)", [zone]);
      await accepted(FULL_ROW);
    },
  );

  it('preserves legacy BSON types, explicit nulls and missing fields', async () => {
    const missing = { id: 'optimise' };
    const explicitNull = {
      id: 'accesstrade',
      raw_fields: {
        last_good_at: null,
        last_refused_why: null,
        accepted_at: null,
        accepted_previous_count: null,
      },
    };
    await accepted(missing);
    await accepted(explicitNull, [missing]);
    await accepted(LEGACY_ROW, [missing, explicitNull]);
  });

  it('matches exact network keys with longer, shorter, case and network decoys stored first', async () => {
    const baselines = [
      { id: 'involve-x', last_good_count: 501 },
      { id: 'involv', last_good_count: 502 },
      { id: 'Involve', last_good_count: 503 },
      { id: 'optimise', last_good_count: 504 },
      { id: 'accesstrade', last_good_count: 505 },
      { id: 'involve', last_good_count: 506 },
    ];
    const written: Row[] = [];
    for (const row of baselines) {
      await accepted(row, written);
      written.push(row);
    }
    for (const row of baselines) {
      const { rows } = await client.query(
        `SELECT ${SELECT_COLUMNS} FROM ${table} WHERE id = $1`,
        [row.id],
      );
      expect(rows).toStrictEqual(storedRows([row]));
    }
    const missing = await client.query(
      `SELECT id FROM ${table} WHERE id = $1`,
      ['INVOLVE'],
    );
    expect(missing.rows).toEqual([]);
    await refused(
      { id: 'involve', last_good_count: 601 },
      '23505',
      `${TABLE}_pkey`,
      written,
    );
  });

  it('refuses a missing network id', async () => {
    const decoy = { id: 'optimise' };
    await accepted(decoy);
    await refused({ last_good_count: 1 }, '23502', undefined, [decoy]);
  });

  it.each(['feed_incomplete', 'short_list', 'other', 'Short_List'])(
    'stores the refusal reason %s without an enum restriction',
    async (last_refused_why) => {
      await accepted({ id: 'involve', last_refused_why });
    },
  );

  it.each(LIMITS)(
    'accepts %s at %i characters and refuses one more',
    async (column, limit) => {
      const row = { id: 'involve', [column]: 'x'.repeat(limit) };
      await accepted(row);
      await refused(
        { id: 'optimise', [column]: 'x'.repeat(limit + 1) },
        '23514',
        `pfb_${column}_length`,
        [row],
      );
    },
  );

  it.each(['[]', 'null', '"scalar"', '{"_id":"different"}'])(
    'refuses a malformed raw field map %s',
    async (raw_fields) => {
      const row = { id: 'involve' };
      await accepted(row);
      await refused(
        { id: 'optimise', raw_fields },
        '23514',
        'pfb_raw_fields_shape',
        [row],
      );
    },
  );

  it.each(
    Object.keys(FULL_ROW).filter(
      (name) => name !== 'id' && name !== 'raw_fields',
    ),
  )('refuses a raw %s key beside its typed value', async (column) => {
    const row = { id: 'involve' };
    const mongoNames: Record<string, string> = {
      created_at: 'createdAt',
      updated_at: 'updatedAt',
      version: '__v',
    };
    const mongoName = mongoNames[column] ?? column;
    await accepted(row);
    await refused(
      { ...FULL_ROW, id: 'optimise', raw_fields: { [mongoName]: null } },
      '23514',
      'pfb_raw_fields_overlap',
      [row],
    );
  });

  it.each(LIMITS)(
    'requires a text value for %s to use its typed column',
    async (column) => {
      const row = { id: 'involve' };
      await accepted(row);
      await refused(
        { id: 'optimise', raw_fields: { [column]: 'text' } },
        '23514',
        'pfb_raw_fields_shape',
        [row],
      );
    },
  );
});
