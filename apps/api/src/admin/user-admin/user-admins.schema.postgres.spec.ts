import type { Schema } from 'mongoose';
import type { Pool } from 'pg';

import { runMigrations } from 'src/data-access/postgres/migration-runner';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { UserAdminSchema } from './schemas/user-admin.schema';

/**
 * #6417 Part 2a: the `user_admins` table on PostgreSQL 19, DDL only. It holds
 * the MongoDB collection `useradmins` (`UserAdmin`,
 * schemas/user-admin.schema.ts). No adapter reads or writes it yet, so this
 * spec has no port, no sentinel and no second store. Every CHECK, the primary
 * key, the exact email key, the lower(email) lookup index, the two stored-null
 * markers and the absence of a column default are pinned by the SQLSTATE, the
 * constraint name and the rows left behind.
 *
 * The migration runner builds every file in migrations/ on an empty schema,
 * as a deploy does, so the spec names no file and a renumber changes nothing
 * here. Each test starts from one stored account with every column set, read
 * back first, and each test that writes ends by reading every stored row, so a
 * refused write that stored something, or a write that changed the first
 * account, fails by its rows.
 *
 * Times are bound as `toISOString()::timestamptz` and read with
 * `to_char(... AT TIME ZONE 'UTC', ...)`: node-pg would parse a zone-less
 * `AT TIME ZONE 'UTC'` value in the process zone. Every value is synthetic:
 * the hashes are plain text that is no hash.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user_admins schema] skipped: ${skipReason}`);
}

type Row = Record<string, unknown>;
type Refusal = { code: string | null; constraint: string | null };

/** Where each stored path of `UserAdmin` lives: a column, or nowhere and why. */
const PATHS: ReadonlyArray<{ path: string; column: string | null }> = [
  { path: '_id', column: 'id' },
  { path: 'username', column: 'username' },
  { path: 'password', column: 'password' },
  { path: 'email', column: 'email' },
  { path: 'session_version', column: 'session_version' },
  { path: 'role', column: 'role' },
  { path: 'scope.kind', column: 'scope_kind' },
  { path: 'scope.regionIds', column: 'scope_region_ids' },
  { path: 'scope.countryCodes', column: 'scope_country_codes' },
  { path: 'createdAt', column: 'created_at' },
  { path: 'updatedAt', column: 'updated_at' },
  // Mongoose's version key: 0 on every account the API creates, and no
  // reader acts on it. The named exclusion.
  { path: '__v', column: null },
];

/** Every column, in table order, with its type, collation and null rule. */
const CATALOG = [
  ['id', 'text', 'C', true],
  ['username', 'text', 'C', false],
  ['password', 'text', 'C', false],
  ['email', 'text', 'C', false],
  ['session_version', 'bigint', null, false],
  // No MongoDB path: true only for a generation stored as null.
  ['session_version_stored_null', 'boolean', null, false],
  ['role', 'text', 'C', false],
  // No MongoDB path: true only for a role stored as null.
  ['role_stored_null', 'boolean', null, false],
  ['scope_kind', 'text', 'C', false],
  ['scope_region_ids', 'text[]', 'C', false],
  ['scope_country_codes', 'text[]', 'C', false],
  ['created_at', 'timestamp with time zone', null, false],
  ['updated_at', 'timestamp with time zone', null, false],
  ['seq', 'bigint', null, false],
  ['session_version_text', 'text', 'C', false],
  ['extra', 'jsonb', null, false],
] as const;
const COLUMNS = CATALOG.map(([column]) => column);
const MARKERS = [
  'session_version_stored_null',
  'role_stored_null',
  'seq',
  'session_version_text',
  'extra',
];

/** Every stored path of a schema: an embedded sub-document's fields, not the sub-document. */
function storedPaths(schema: Schema, prefix = ''): string[] {
  const paths: string[] = [];
  schema.eachPath((name, type) => {
    const nested = (type as { schema?: Schema }).schema;
    if (type.instance === 'Embedded' && nested) {
      paths.push(...storedPaths(nested, `${prefix}${name}.`));
      return;
    }
    paths.push(`${prefix}${name}`);
  });
  return paths;
}

/** A 24-hex account id: `2a` for this Part, then a counter in hex. */
const idOf = (n: number) => `2a${n.toString(16).padStart(22, '0')}`;

/** The first account: every column set, each to a value no other column holds. */
const FULL: Row = {
  id: '2a00000000000000000000fa',
  username: 'Synthetic Admin Full',
  password: 'not-a-hash-full',
  email: 'full.admin@example.invalid',
  session_version: 7,
  role: 'custom_role_full',
  scope_kind: 'region',
  scope_region_ids: ['sea', 'north'],
  scope_country_codes: ['TH', 'VN'],
  created_at: new Date('2099-11-01T05:00:00.123Z'),
  updated_at: new Date('2099-11-02T06:30:00.456Z'),
};

/** Another account, unlike the first in every key: `n` picks its id and email. */
const other = (n: number, row: Row = {}): Row => ({
  id: idOf(n),
  email: `admin-${n}@example.invalid`,
  ...row,
});

/** A row as `storedRows` reads it: every business column, null when not stored. */
function asStored(row: Row): Row {
  const out: Row = {};
  for (const column of COLUMNS) {
    if (column === 'seq') continue;
    const value = row[column];
    if (value === undefined || value === null) out[column] = null;
    else if (value instanceof Date) out[column] = value.toISOString();
    else if (column === 'session_version') out[column] = String(value);
    else out[column] = value;
  }
  return out;
}

/** The table's rows in id order, read outside any adapter. */
const byId = (rows: Row[]) =>
  [...rows].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));

const utcText = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

describe('the UserAdmin paths (#6417 Part 2a)', () => {
  it('maps every path of UserAdmin to a column or a named exclusion', () => {
    const versionKey = UserAdminSchema.get('versionKey') as string;
    const paths = [
      ...storedPaths(UserAdminSchema).filter((path) => path !== versionKey),
      versionKey,
    ].sort();
    expect(PATHS.map((row) => row.path).sort()).toEqual(paths);
    expect(
      PATHS.filter((row) => row.column === null).map((row) => row.path),
    ).toEqual(['__v']);
    expect(
      [
        ...PATHS.flatMap((row) => (row.column ? [row.column] : [])),
        ...MARKERS,
      ].sort(),
    ).toEqual([...COLUMNS].sort());
  });
});

describeLive('the user_admins table on PostgreSQL 19 (#6417 Part 2a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let applied: string[] = [];

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('useradmins');
    pool = server.newPool(2);
    applied = (await runMigrations(pool, schema, { apply: true })).appliedNow;
  });

  afterAll(async () => {
    await server?.stop();
  });

  const table = () => `"${schema}".user_admins`;

  async function insert(row: Row): Promise<void> {
    const columns = Object.keys(row);
    const values = columns.map((column) => {
      const value = row[column];
      return value instanceof Date ? value.toISOString() : value;
    });
    const params = columns.map((column, index) =>
      column.endsWith('_at') ? `$${index + 1}::timestamptz` : `$${index + 1}`,
    );
    await pool.query(
      `INSERT INTO ${table()} (${columns.join(', ')})
       VALUES (${params.join(', ')})`,
      values,
    );
  }

  /**
   * 'stored', or the refusal: its SQLSTATE and the constraint it names, read
   * as unique-violation-name.ts reads it (from the error's fields).
   */
  async function attempt(row: Row): Promise<'stored' | Refusal> {
    try {
      await insert(row);
      return 'stored';
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      return {
        code: typeof code === 'string' ? code : null,
        constraint: uniqueViolationName(error) ?? null,
      };
    }
  }

  async function storedRows(): Promise<Row[]> {
    const result = await pool.query(
      `SELECT id, username, password, email,
              session_version, session_version_stored_null,
              session_version_text, extra,
              role, role_stored_null,
              scope_kind, scope_region_ids, scope_country_codes,
              ${utcText('created_at')} AS created_at,
              ${utcText('updated_at')} AS updated_at
         FROM ${table()} ORDER BY id`,
    );
    return result.rows as Row[];
  }

  /** Every stored row is exactly these, the first account included. */
  async function expectStored(...rows: Row[]): Promise<void> {
    expect(await storedRows()).toEqual(byId([FULL, ...rows].map(asStored)));
  }

  /** Runs `work` on one connection inside a transaction it rolls back. */
  async function inRolledBack<T>(
    work: (
      query: (sql: string, values?: unknown[]) => Promise<Row[]>,
    ) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      return await work(async (sql, values) => {
        const result = await client.query(sql, values);
        return result.rows as Row[];
      });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  beforeEach(async () => {
    await pool.query(`TRUNCATE ${table()}`);
    await insert(FULL);
    expect(await storedRows()).toEqual([asStored(FULL)]);
  });

  describe('the catalog', () => {
    it('is built by one migration file, named for the table', () => {
      expect(
        applied.filter((name) => name.endsWith('_user_admins.sql')),
      ).toHaveLength(1);
    });

    it('builds the columns of the path table and the two stored-null markers, each with its type, collation and null rule, and no default', async () => {
      const result = await pool.query(
        `SELECT a.attname AS column,
                format_type(a.atttypid, a.atttypmod) AS type,
                CASE WHEN a.attcollation = 0 THEN NULL ELSE co.collname END AS collation,
                a.attnotnull AS notnull,
                pg_get_expr(d.adbin, d.adrelid) AS default
           FROM pg_attribute a
           LEFT JOIN pg_collation co ON co.oid = a.attcollation
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY a.attnum`,
        [table()],
      );
      expect(result.rows).toEqual(
        CATALOG.map(([column, type, collation, notnull]) => ({
          column,
          type,
          collation,
          notnull,
          default: null,
        })),
      );
    });

    it('keeps three indexes: the primary key, the exact email key with NULLS NOT DISTINCT, and the lower(email) lookup', async () => {
      const result = await pool.query(
        `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = $1::regclass ORDER BY c.relname`,
        [table()],
      );
      const indexes = (result.rows as Array<{ name: string; def: string }>).map(
        (row) => ({ ...row, def: row.def.split(`${schema}.`).join('') }),
      );
      expect(indexes).toEqual([
        {
          name: 'user_admins_email_1',
          def: 'CREATE UNIQUE INDEX user_admins_email_1 ON user_admins USING btree (email) NULLS NOT DISTINCT',
        },
        {
          name: 'user_admins_email_lower',
          def: 'CREATE INDEX user_admins_email_lower ON user_admins USING btree (lower(email))',
        },
        {
          name: 'user_admins_pkey',
          def: 'CREATE UNIQUE INDEX user_admins_pkey ON user_admins USING btree (id)',
        },
      ]);
    });

    it('holds exactly the named constraints, and no trigger, rule or row policy', async () => {
      const constraints = await pool.query(
        `SELECT conname AS name, contype AS type
           FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY conname`,
        [table()],
      );
      // PostgreSQL 18 and later list a NOT NULL as a constraint of its own:
      // the key column's is the only one.
      expect(constraints.rows).toEqual([
        { name: 'user_admins_email_present', type: 'c' },
        { name: 'user_admins_extra_object', type: 'c' },
        { name: 'user_admins_id_not_null', type: 'n' },
        { name: 'user_admins_id_objectid', type: 'c' },
        { name: 'user_admins_password_present', type: 'c' },
        { name: 'user_admins_pkey', type: 'p' },
        { name: 'user_admins_role_stored_null', type: 'c' },
        { name: 'user_admins_scope_kind', type: 'c' },
        { name: 'user_admins_session_version_min', type: 'c' },
        { name: 'user_admins_session_version_stored_null', type: 'c' },
        { name: 'user_admins_username_present', type: 'c' },
      ]);
      const others = await pool.query(
        `SELECT (SELECT count(*) FROM pg_trigger WHERE tgrelid = $1::regclass)::int AS triggers,
                (SELECT count(*) FROM pg_rewrite WHERE ev_class = $1::regclass)::int AS rules,
                (SELECT count(*) FROM pg_policy WHERE polrelid = $1::regclass)::int AS policies,
                (SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass) AS row_security`,
        [table()],
      );
      expect(others.rows).toEqual([
        { triggers: 1, rules: 0, policies: 0, row_security: false },
      ]);
    });
  });

  describe('every column', () => {
    it('reads back every column of the first account as written, each value unlike every other column', async () => {
      const [row] = await storedRows();
      expect(row).toStrictEqual({
        id: '2a00000000000000000000fa',
        username: 'Synthetic Admin Full',
        password: 'not-a-hash-full',
        email: 'full.admin@example.invalid',
        session_version: '7',
        session_version_stored_null: null,
        session_version_text: null,
        extra: null,
        role: 'custom_role_full',
        role_stored_null: null,
        scope_kind: 'region',
        scope_region_ids: ['sea', 'north'],
        scope_country_codes: ['TH', 'VN'],
        created_at: '2099-11-01T05:00:00.123Z',
        updated_at: '2099-11-02T06:30:00.456Z',
      });
    });

    it('stores an account with only its id and leaves every other column null: no SQL default, so viewer and 0 stay the API defaults', async () => {
      const bare = { id: idOf(1) };
      expect(await attempt(bare)).toBe('stored');
      await expectStored(bare);
      const [row] = (
        await pool.query(
          `SELECT role, session_version FROM ${table()} WHERE id = $1`,
          [idOf(1)],
        )
      ).rows as Row[];
      expect(row).toEqual({ role: null, session_version: null });
    });
  });

  describe('id', () => {
    it.each<[string, string]>([
      ['in capitals', '2A00000000000000000000FA'],
      ['of 23 characters', '2a00000000000000000000f'],
      ['of 25 characters', '2a00000000000000000000fab'],
      ['with a letter past f', '2a00000000000000000000fg'],
      ['empty', ''],
    ])(
      'refuses an id %s (23514 user_admins_id_objectid)',
      async (_label, id) => {
        expect(await attempt(other(1, { id }))).toEqual({
          code: '23514',
          constraint: 'user_admins_id_objectid',
        });
        await expectStored();
      },
    );

    it('refuses a second account with the same id (23505 user_admins_pkey), and stores an id one character away', async () => {
      expect(await attempt(other(1, { id: FULL.id }))).toEqual({
        code: '23505',
        constraint: 'user_admins_pkey',
      });
      const near = other(2, { id: '2a00000000000000000000fb' });
      expect(await attempt(near)).toBe('stored');
      await expectStored(near);
    });

    it('refuses an account with no id (23502: the key column, no constraint name)', async () => {
      expect(await attempt(other(1, { id: null }))).toEqual({
        code: '23502',
        constraint: null,
      });
      await expectStored();
    });
  });

  describe('email', () => {
    it('refuses the same exact email for another account (23505 user_admins_email_1, read through uniqueViolationName)', async () => {
      expect(await attempt(other(1, { email: FULL.email }))).toEqual({
        code: '23505',
        constraint: 'user_admins_email_1',
      });
      await expectStored();
    });

    it('stores two accounts whose emails differ only in letter case, as both contracts store them', async () => {
      const twin = other(1, { email: 'Full.Admin@Example.Invalid' });
      expect(await attempt(twin)).toBe('stored');
      await expectStored(twin);
    });

    it('stores an email a stored one starts with, and one that starts with a stored one', async () => {
      const longer = other(1, { email: 'full.admin@example.invalid.longer' });
      const shorter = other(2, { email: 'full.admin@example.inv' });
      expect(await attempt(longer)).toBe('stored');
      expect(await attempt(shorter)).toBe('stored');
      await expectStored(longer, shorter);
    });

    it('keeps one account without an email and refuses a second (23505 user_admins_email_1): MongoDB email_1 is unique and not sparse', async () => {
      const first = { id: idOf(1) };
      expect(await attempt(first)).toBe('stored');
      expect(await attempt({ id: idOf(2) })).toEqual({
        code: '23505',
        constraint: 'user_admins_email_1',
      });
      await expectStored(first);
    });

    it('finds both letter cases of an email through user_admins_email_lower, the case-ignoring read', async () => {
      const twin = other(1, { email: 'Full.Admin@Example.Invalid' });
      const decoy = other(2, { email: 'full.admin@example.invalid.longer' });
      await insert(twin);
      await insert(decoy);
      const read = `SELECT id FROM ${table()} WHERE lower(email) = lower('FULL.ADMIN@example.invalid') ORDER BY id`;
      const plan = await inRolledBack(async (query) => {
        await query('SET LOCAL enable_seqscan = off');
        return query(`EXPLAIN (COSTS OFF) ${read}`);
      });
      expect(
        plan.map((line) => String(line['QUERY PLAN'])).join('\n'),
      ).toContain('user_admins_email_lower');
      expect((await pool.query(read)).rows).toEqual(
        byId([twin, FULL]).map((row) => ({ id: row.id })),
      );
      await expectStored(twin, decoy);
    });

    it('folds A to Z only (COLLATE "C"): a capital past Z is not lowered, where a strength-2 collation ignores its case', async () => {
      const accented = other(1, { email: 'Élan.Admin@example.invalid' });
      await insert(accented);
      expect(
        (
          await pool.query(
            `SELECT lower(email) AS lowered FROM ${table()} WHERE id = $1`,
            [accented.id],
          )
        ).rows,
      ).toEqual([{ lowered: 'Élan.admin@example.invalid' }]);
      expect(
        (
          await pool.query(
            `SELECT id FROM ${table()} WHERE lower(email) = lower($1)`,
            ['élan.admin@example.invalid'],
          )
        ).rows,
      ).toEqual([]);
      await expectStored(accented);
    });
  });

  describe('session_version', () => {
    it('stores generation 0 and a generation past 2^31, and refuses a negative one (23514 user_admins_session_version_min)', async () => {
      const zero = other(1, { session_version: 0 });
      const wide = other(2, { session_version: 3_000_000_000 });
      expect(await attempt(zero)).toBe('stored');
      expect(await attempt(wide)).toBe('stored');
      expect(await attempt(other(3, { session_version: -1 }))).toEqual({
        code: '23514',
        constraint: 'user_admins_session_version_min',
      });
      await expectStored(zero, wide);
    });

    it('refuses a fractional generation (22P02): a generation is a whole number', async () => {
      expect(await attempt(other(1, { session_version: 1.5 }))).toEqual({
        code: '22P02',
        constraint: null,
      });
      await expectStored();
    });

    it('keeps a generation stored as null apart from a missing one through session_version_stored_null', async () => {
      const storedNull = other(1, {
        session_version: null,
        session_version_stored_null: true,
      });
      const missing = other(2);
      expect(await attempt(storedNull)).toBe('stored');
      expect(await attempt(missing)).toBe('stored');
      await expectStored(storedNull, missing);
    });

    it.each<[string, Row]>([
      [
        'true beside a generation',
        { session_version: 3, session_version_stored_null: true },
      ],
      ['false with no generation', { session_version_stored_null: false }],
      [
        'false beside a generation',
        { session_version: 3, session_version_stored_null: false },
      ],
    ])(
      'refuses the marker %s (23514 user_admins_session_version_stored_null)',
      async (_label, row) => {
        expect(await attempt(other(1, row))).toEqual({
          code: '23514',
          constraint: 'user_admins_session_version_stored_null',
        });
        await expectStored();
      },
    );
  });

  describe('role', () => {
    it('keeps a role stored as null apart from a missing one through role_stored_null, and keeps each role text exactly', async () => {
      const storedNull = other(1, { role: null, role_stored_null: true });
      const missing = other(2);
      const upper = other(3, { role: 'SUPER_ADMIN' });
      const lower = other(4, { role: 'super_admin' });
      for (const row of [storedNull, missing, upper, lower]) {
        expect(await attempt(row)).toBe('stored');
      }
      await expectStored(storedNull, missing, upper, lower);
    });

    it.each<[string, Row]>([
      ['true beside a role', { role: 'viewer', role_stored_null: true }],
      ['false with no role', { role_stored_null: false }],
      ['false beside a role', { role: 'viewer', role_stored_null: false }],
    ])(
      'refuses the marker %s (23514 user_admins_role_stored_null)',
      async (_label, row) => {
        expect(await attempt(other(1, row))).toEqual({
          code: '23514',
          constraint: 'user_admins_role_stored_null',
        });
        await expectStored();
      },
    );
  });

  describe('scope', () => {
    it('stores each scope kind of the enum, and refuses any other text, another letter case included (23514 user_admins_scope_kind)', async () => {
      const kinds = ['hq', 'region', 'country'].map((kind, index) =>
        other(index + 1, { scope_kind: kind }),
      );
      for (const row of kinds) expect(await attempt(row)).toBe('stored');
      for (const kind of ['HQ', 'Country', 'global', '']) {
        expect(await attempt(other(9, { scope_kind: kind }))).toEqual({
          code: '23514',
          constraint: 'user_admins_scope_kind',
        });
      }
      await expectStored(...kinds);
    });

    it('keeps a region or country list stored empty apart from a list never stored', async () => {
      const empty = other(1, {
        scope_kind: 'hq',
        scope_region_ids: [],
        scope_country_codes: [],
      });
      const never = other(2, { scope_kind: 'hq' });
      expect(await attempt(empty)).toBe('stored');
      expect(await attempt(never)).toBe('stored');
      await expectStored(empty, never);
    });
  });

  describe('required text', () => {
    it.each<[string, string]>(
      ['username', 'password', 'email'].map((column) => [
        column,
        `user_admins_${column}_present`,
      ]),
    )(
      'refuses an empty %s (23514 %s), as Mongoose refuses an empty required string',
      async (column, constraint) => {
        expect(await attempt(other(1, { [column]: '' }))).toEqual({
          code: '23514',
          constraint,
        });
        await expectStored();
      },
    );
  });

  describe('times', () => {
    it('stores created_at and updated_at as instants: the same UTC text whatever the session zone', async () => {
      const createdAt = new Date('2099-11-03T23:30:00.789Z');
      const updatedAt = new Date('2099-11-04T00:15:00.012Z');
      const read = await inRolledBack(async (query) => {
        await query(`SET LOCAL TimeZone = 'America/New_York'`);
        await query(
          `INSERT INTO ${table()} (id, email, created_at, updated_at)
           VALUES ($1, $2, $3::timestamptz, $4::timestamptz)`,
          [
            idOf(1),
            'zone.admin@example.invalid',
            createdAt.toISOString(),
            updatedAt.toISOString(),
          ],
        );
        return query(
          `SELECT ${utcText('created_at')} AS created_at,
                  ${utcText('updated_at')} AS updated_at
             FROM ${table()} WHERE id = $1`,
          [idOf(1)],
        );
      });
      expect(read).toEqual([
        {
          created_at: '2099-11-03T23:30:00.789Z',
          updated_at: '2099-11-04T00:15:00.012Z',
        },
      ]);
      expect(new Date(String(read[0].created_at)).getTime()).toBe(
        createdAt.getTime(),
      );
      await expectStored();
    });
  });
});
