import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Schema } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { SESSION_TIME_ZONES } from 'src/test-support/session-time-zone';
import { UserMyCashbackSchema } from 'src/user/schemas/user-my-cashback.schema';

import {
  classifyBuyerId,
  type BuyerIdClass,
} from '../../../scripts/mycashback-buyer-id-hash';
import { applyAllMigrations } from './money-core.testing';
import { uniqueViolationName } from './unique-violation-name';

/**
 * #6414 Part 4d: the legacy MyCashBack accounts on PostgreSQL 19, DDL only.
 * `0026_user_mycashbacks.sql` builds `user_mycashbacks` (one row per
 * `usermycashbacks` document) and `user_mycashback_balances` (one row per
 * element of its `balance` array). No port or adapter is here: the readers
 * come in their own slices.
 *
 * The path map below sends every stored path of `UserMyCashbackSchema` (the
 * balance entries and both sub-documents walked) to one column, or names it
 * left out (`__v`). It is checked against the Mongoose schema with no
 * database, and against the built catalog. Every CHECK, the unique buyer id
 * key, the entries' foreign key, every NOT NULL and the absence of defaults
 * are pinned by answers: the SQLSTATE, the constraint name and the stored
 * rows. Each refusal first stores a full account and reads it back, and after
 * every write every stored row is asserted, decoys included.
 *
 * Two presence markers keep what the admin MyCashback users recordings answer
 * apart (#7231 review, M1): `banned_stored` holds a stored `banned: null`
 * apart from no `banned`, and `balance_stored` holds a stored `balance: []`
 * apart from no `balance`. Every account row names both, so every fixture
 * below does.
 *
 * Times are bound as `toISOString()` cast to timestamptz and read with
 * `to_char(... AT TIME ZONE 'UTC', ...)`, never parsed by node-pg. Values are
 * synthetic: no real member, phone number, token, password or hash.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user_mycashbacks schema] skipped: ${skipReason}`);
}

const ACCOUNTS = 'user_mycashbacks';
const ENTRIES = 'user_mycashback_balances';
type Table = typeof ACCOUNTS | typeof ENTRIES;
type ColumnType =
  | 'text'
  | 'text[]'
  | 'boolean'
  | 'timestamptz'
  | 'exact_decimal'
  | 'integer'
  | 'jsonb';
interface Column {
  table: Table;
  column: string;
  type: ColumnType;
}
type Row = Record<string, unknown>;

const account = (column: string, type: ColumnType): Column => ({
  table: ACCOUNTS,
  column,
  type,
});
const entry = (column: string, type: ColumnType): Column => ({
  table: ENTRIES,
  column,
  type,
});

/** Where each stored path of `UserMyCashbackSchema` is kept. */
const PATHS: Readonly<Record<string, Column>> = {
  _id: account('id', 'text'),
  buyerId: account('buyer_id', 'text'),
  buyerToken: account('buyer_token', 'text'),
  phoneNumber: account('phone_number', 'text'),
  email: account('email', 'text'),
  publisherId: account('publisher_id', 'text'),
  'balance._id': entry('entry_id', 'text'),
  'balance.amount': entry('amount', 'exact_decimal'),
  'balance.currency': entry('currency', 'text'),
  'balance.lastUpdated': entry('last_updated', 'timestamptz'),
  'balance.createdAt': entry('created_at', 'timestamptz'),
  'balance.updatedAt': entry('updated_at', 'timestamptz'),
  binded: account('binded', 'boolean'),
  firstName: account('first_name', 'text'),
  lastName: account('last_name', 'text'),
  facebookIdentity: account('facebook_identity', 'text'),
  instagramIdentity: account('instagram_identity', 'text'),
  twitterIdentity: account('twitter_identity', 'text'),
  lineIdentity: account('line_identity', 'text'),
  'metadata.currentLanguage': account('metadata_current_language', 'text'),
  'metadata.firstTimeBonusAmount': account(
    'metadata_first_time_bonus_amount',
    'exact_decimal',
  ),
  'metadata.gotFirstTimeBonus': account(
    'metadata_got_first_time_bonus',
    'boolean',
  ),
  'metadata.joinedStairSequenceBonus': account(
    'metadata_joined_stair_sequence_bonus',
    'boolean',
  ),
  'metadata.joinedStairSequenceBonusAt': account(
    'metadata_joined_stair_sequence_bonus_at',
    'timestamptz',
  ),
  'metadata.joinedVipBonus': account('metadata_joined_vip_bonus', 'boolean'),
  'metadata.joinedVipBonusAt': account(
    'metadata_joined_vip_bonus_at',
    'timestamptz',
  ),
  rating: account('rating', 'exact_decimal'),
  address: account('address', 'text'),
  city: account('city', 'text'),
  zipCode: account('zip_code', 'text'),
  banned: account('banned', 'boolean'),
  bannedNote: account('banned_note', 'text'),
  note: account('note', 'text'),
  gender: account('gender', 'text'),
  creditScoreType: account('credit_score_type', 'exact_decimal'),
  isReSeller: account('is_re_seller', 'boolean'),
  dateOfBirth: account('date_of_birth', 'timestamptz'),
  emailVerified: account('email_verified', 'boolean'),
  phoneNumberVerified: account('phone_number_verified', 'boolean'),
  'flags.hasRequestTNGDToken': account(
    'flags_has_request_tngd_token',
    'boolean',
  ),
  'flags.isRedirectedFromBrowser': account(
    'flags_is_redirected_from_browser',
    'boolean',
  ),
  pictureProfile: account('picture_profile', 'text'),
  withdrawalPassword: account('withdrawal_password', 'text'),
  createdAt: account('created_at', 'timestamptz'),
  updatedAt: account('updated_at', 'timestamptz'),
};

/** Stored paths with no column, and why. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  __v: 'the Mongoose version key: nothing reads it, as in 0003 and 0005',
};

/** An entry's account and its place in the array: no MongoDB path of their own. */
const ENTRY_KEY: readonly Column[] = [
  entry('user_mycashback_id', 'text'),
  entry('array_index', 'integer'),
];

/**
 * The presence markers: true when the document holds the key. An entry
 * carries its account's `balance_stored` for the foreign key that ties the
 * two. No MongoDB path of their own.
 */
const MARKERS: readonly Column[] = [
  account('balance_stored', 'boolean'),
  account('banned_stored', 'boolean'),
  account('extra', 'jsonb'),
  account('created_at_kind', 'text'),
  account('created_at_raw', 'jsonb'),
  account('stored_absent_keys', 'text[]'),
  entry('balance_stored', 'boolean'),
];

/** The Mongoose types each column type may hold. */
const HOLDS: Readonly<Record<string, readonly ColumnType[]>> = {
  String: ['text'],
  Boolean: ['boolean'],
  Date: ['timestamptz'],
  // `_id` and `balance._id`, and `publisherId` (a Mixed id path,
  // audit/mixed-object-id-paths.ts): an ObjectId's 24 lowercase hex.
  ObjectId: ['text'],
  Mixed: ['text'],
  // Never integer: no DTO on main limits a Number path of this schema to
  // integers (the coordinator's ruling 1, corrected 29 Nov 2026).
  Number: ['exact_decimal'],
};

/** Every stored path of a schema, walking embedded sub-documents and arrays of them. */
function storedPaths(
  schema: Schema,
  prefix = '',
): Array<{ path: string; instance: string }> {
  const paths: Array<{ path: string; instance: string }> = [];
  schema.eachPath((name, type) => {
    const nested = (type as { schema?: Schema }).schema;
    if (nested) {
      paths.push(...storedPaths(nested, `${prefix}${name}.`));
      return;
    }
    paths.push({ path: `${prefix}${name}`, instance: type.instance });
  });
  return paths;
}

const columnsOf = (table: Table): Column[] => [
  ...(table === ENTRIES ? ENTRY_KEY : []),
  ...MARKERS.filter((column) => column.table === table),
  ...Object.values(PATHS).filter((column) => column.table === table),
];

/** The CHECK constraints of the two tables. Each has a refusal case below. */
const CHECKS = [
  'user_mycashbacks_id_objectid',
  'user_mycashbacks_publisher_id_objectid',
  'user_mycashbacks_buyer_id_present',
  'user_mycashbacks_gender_known',
  'user_mycashbacks_banned_stored',
  'user_mycashbacks_extra_object',
  'user_mycashback_balances_balance_stored',
  'user_mycashback_balances_entry_id_objectid',
  'user_mycashback_balances_array_index_min',
].sort();
const BUYER_ID_KEY = 'uniq_user_mycashback_buyer_id';
const ENTRIES_FKEY = 'user_mycashback_balances_user_mycashback_id_fkey';

/** The D11 money vectors (docs/migration/money-rule.md), as money-vectors.postgres.spec.ts reads them. */
const VECTORS: string[] = (
  JSON.parse(
    readFileSync(
      path.resolve(
        __dirname,
        '../../../../../packages/contracts/src/money-vectors.json',
      ),
      'utf8',
    ),
  ) as { groups: Array<{ vectors: Array<{ input: string }> }> }
).groups.flatMap((group) => group.vectors.map((vector) => vector.input));

/** A 24 character lowercase hex id no other fixture uses. */
const hex24 = (n: number): string => `64d0${n.toString(16).padStart(20, '0')}`;

/** The two buyer id forms the hash script names (scripts/mycashback-buyer-id-hash.ts). */
const PLAIN = 'tmn.0812';
const HASHED = `tmn.${'0'.repeat(30)}42`;

/** Every column of an account holds its own value; the times differ in the milliseconds. */
const FULL: Row = {
  id: hex24(1),
  buyer_id: PLAIN,
  buyer_token: 'tok-tok-tok-4d',
  phone_number: '+66 800 4D 001',
  email: 'Synthetic.Buyer@Example.Invalid',
  publisher_id: hex24(0x901),
  balance_stored: true,
  binded: true,
  first_name: 'Synthetic',
  last_name: 'Buyer',
  facebook_identity: 'fb-synthetic',
  instagram_identity: 'ig-synthetic',
  twitter_identity: 'tw-synthetic',
  line_identity: 'line-synthetic',
  metadata_current_language: 'th',
  metadata_first_time_bonus_amount: '12.50',
  metadata_got_first_time_bonus: true,
  metadata_joined_stair_sequence_bonus: false,
  metadata_joined_stair_sequence_bonus_at: '2026-10-02T03:04:05.006Z',
  metadata_joined_vip_bonus: true,
  metadata_joined_vip_bonus_at: '2026-10-03T04:05:06.007Z',
  rating: '4.75',
  address: '1 Synthetic Road',
  city: 'Synthetic City',
  zip_code: '00000',
  banned: false,
  banned_stored: true,
  banned_note: 'synthetic ban note',
  note: 'synthetic note',
  gender: 'F',
  credit_score_type: '3',
  is_re_seller: true,
  date_of_birth: '1990-01-02T00:00:00.000Z',
  email_verified: false,
  phone_number_verified: true,
  flags_has_request_tngd_token: true,
  flags_is_redirected_from_browser: false,
  picture_profile: 'https://example.invalid/synthetic.png',
  withdrawal_password: 'pw-pw-pw-pw-4d',
  created_at: '2026-01-01T01:01:01.001Z',
  updated_at: '2026-11-01T02:02:02.002Z',
};

/** An entry's half of the foreign key to an account that stores `balance`. */
const IN_BALANCE: Row = { balance_stored: true };

/** The full account's balance: two entries, one THB and one MYR. */
const FULL_ENTRIES: Row[] = [
  {
    user_mycashback_id: hex24(1),
    ...IN_BALANCE,
    array_index: 0,
    entry_id: hex24(0x801),
    amount: '100.50',
    currency: 'THB',
    last_updated: '2026-09-01T00:00:00.011Z',
    created_at: '2026-08-01T00:00:00.012Z',
    updated_at: '2026-09-01T00:00:00.013Z',
  },
  {
    user_mycashback_id: hex24(1),
    ...IN_BALANCE,
    array_index: 1,
    entry_id: hex24(0x802),
    amount: '-0.019',
    currency: 'MYR',
    last_updated: '2026-09-02T00:00:00.021Z',
    created_at: '2026-08-02T00:00:00.022Z',
    updated_at: '2026-09-02T00:00:00.023Z',
  },
];

/**
 * Every boolean of the full account the other way round, and new text. Not
 * `banned_stored`: a stored `banned` keeps it true.
 */
const FLIPPED: Row = {
  ...FULL,
  id: hex24(2),
  buyer_id: 'tmn.0899',
  buyer_token: 'tok-tok-tok-4e',
  email: 'other.buyer@example.invalid',
  gender: 'M',
  balance_stored: false,
  binded: false,
  metadata_got_first_time_bonus: false,
  metadata_joined_stair_sequence_bonus: true,
  metadata_joined_vip_bonus: false,
  banned: true,
  is_re_seller: false,
  email_verified: true,
  phone_number_verified: false,
  flags_has_request_tngd_token: false,
  flags_is_redirected_from_browser: true,
};

/** The markers of a document that holds neither `banned` nor `balance`. */
const NEITHER: Row = { balance_stored: false, banned_stored: false };

/** An account with nothing but its id, its buyer id and its two markers. */
const bare = (n: number, buyerId: string | null): Row =>
  buyerId === null
    ? { id: hex24(n), ...NEITHER }
    : { id: hex24(n), buyer_id: buyerId, ...NEITHER };

/** A bare account whose document holds a `balance` array, so it may hold entries. */
const holding = (n: number, buyerId: string): Row => ({
  ...bare(n, buyerId),
  balance_stored: true,
});

const blank = (table: Table): Row =>
  Object.fromEntries(columnsOf(table).map((column) => [column.column, null]));
/** A row as the table gives it back: every column it was not given is null. */
const asStored = (table: Table, row: Row): Row => ({
  ...blank(table),
  ...row,
});

const UTC_TEXT = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const readExpression = (column: Column): string =>
  column.type === 'timestamptz'
    ? `${UTC_TEXT(column.column)} AS ${column.column}`
    : column.type === 'exact_decimal'
      ? `${column.column}::text AS ${column.column}`
      : column.column;

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** What a statement answered: 'accepted', or the SQLSTATE and constraint that refused it. */
function answerOf(error: unknown): unknown {
  if (error === null) return 'accepted';
  const { code, constraint } = error as {
    code?: unknown;
    constraint?: unknown;
  };
  return { code, constraint };
}
const codeOf = (error: unknown): unknown =>
  error === null ? 'accepted' : (error as { code?: unknown }).code;

describe('the user_mycashbacks path map (#6414 Part 4d)', () => {
  it('maps every stored path of UserMyCashbackSchema once, the balance entries and both sub-documents walked, names __v as left out, and gives no column twice, markers and entry key included', () => {
    const schemaPaths = [
      ...storedPaths(UserMyCashbackSchema).map((path) => path.path),
      UserMyCashbackSchema.get('versionKey') as string,
    ].sort();
    expect(schemaPaths).toHaveLength(46);
    expect(schemaPaths).toEqual(
      [...Object.keys(PATHS), ...Object.keys(LEFT_OUT)].sort(),
    );
    const columns = [...ENTRY_KEY, ...MARKERS, ...Object.values(PATHS)].map(
      (column) => `${column.table}.${column.column}`,
    );
    expect(new Set(columns).size).toBe(columns.length);
  });

  it('gives every path a column type that holds its Mongoose type', () => {
    const wrong = storedPaths(UserMyCashbackSchema)
      .filter(
        ({ path, instance }) =>
          !(HOLDS[instance] ?? []).includes(PATHS[path].type),
      )
      .map(({ path, instance }) => `${path}: ${instance}`);
    expect(wrong).toEqual([]);
  });
});

describeLive(
  'the user_mycashbacks tables on PostgreSQL (#6414 Part 4d)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('mycashbacks');
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".${ENTRIES}, "${schema}".${ACCOUNTS}`,
      );
    });

    type Queryable = Pick<Pool | PoolClient, 'query'>;

    /** One INSERT with bound values; a time is bound as its ISO text cast to timestamptz. */
    async function insert(
      table: Table,
      row: Row,
      on: Queryable = pool,
    ): Promise<void> {
      const types = new Map(
        columnsOf(table).map((column) => [column.column, column.type]),
      );
      const names = Object.keys(row);
      for (const name of names) {
        if (!IDENTIFIER.test(name) || !types.has(name)) {
          throw new Error(`not a column of ${table}: ${name}`);
        }
      }
      const binds = names.map((name, index) =>
        types.get(name) === 'timestamptz'
          ? `$${index + 1}::timestamptz`
          : `$${index + 1}`,
      );
      await on.query(
        `INSERT INTO "${schema}".${table} (${names.join(', ')})
       VALUES (${binds.join(', ')})`,
        names.map((name) => row[name]),
      );
    }

    /** null when the statement was accepted, or the error that refused it. */
    const outcome = (work: Promise<unknown>): Promise<unknown> =>
      work.then(
        () => null,
        (error: unknown) => error,
      );

    /** Stores a row the table must take: a refusal fails here, with the refusal as the answer. */
    async function store(
      table: Table,
      row: Row,
      on: Queryable = pool,
    ): Promise<void> {
      expect(answerOf(await outcome(insert(table, row, on)))).toBe('accepted');
    }

    /** Runs a statement the table must take, failing with the refusal as the answer. */
    async function accepted(text: string, values: unknown[]): Promise<void> {
      expect(answerOf(await outcome(pool.query(text, values)))).toBe(
        'accepted',
      );
    }

    /** Every stored row of both tables, decoys included. */
    async function stored(
      on: Queryable = pool,
    ): Promise<{ accounts: Row[]; entries: Row[] }> {
      const read = async (table: Table, order: string) =>
        (
          await on.query(
            `SELECT ${columnsOf(table).map(readExpression).join(', ')}
             FROM "${schema}".${table} ORDER BY ${order}`,
          )
        ).rows as Row[];
      return {
        accounts: await read(ACCOUNTS, 'id'),
        entries: await read(ENTRIES, 'user_mycashback_id, array_index'),
      };
    }

    /** Stores the full account and its entries, and reads every column back. */
    async function storeFull(): Promise<void> {
      await store(ACCOUNTS, FULL);
      for (const row of FULL_ENTRIES) await store(ENTRIES, row);
      expect(await stored()).toEqual({
        accounts: [asStored(ACCOUNTS, FULL)],
        entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
      });
    }

    /** The stored accounts as id and buyer id, in id order. */
    async function buyerIds(): Promise<Array<[string, unknown]>> {
      return (await stored()).accounts.map((row) => [
        row.id as string,
        row.buyer_id,
      ]);
    }

    /** The catalog rows of the two tables' columns. */
    async function catalogColumns(): Promise<
      Array<{
        table: string;
        column: string;
        type: string;
        notnull: boolean;
        collation: string | null;
      }>
    > {
      const result = await pool.query(
        `SELECT t.relname::text AS table, a.attname::text AS column,
              CASE WHEN ty.typtype = 'd' THEN ty.typname::text
                   ELSE format_type(a.atttypid, a.atttypmod) END AS type,
              a.attnotnull AS notnull,
              CASE WHEN a.attcollation <> ty.typcollation
                   THEN co.collname::text END AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1 AND t.relname::text = ANY($2::text[])
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY t.relname, a.attnum`,
        [schema, [ACCOUNTS, ENTRIES]],
      );
      return result.rows as Array<{
        table: string;
        column: string;
        type: string;
        notnull: boolean;
        collation: string | null;
      }>;
    }

    describe('the catalog', () => {
      it('builds exactly the mapped columns, each with its mapped type, the two entry bookkeeping columns and the three presence marker columns', async () => {
        const built = (await catalogColumns())
          .map(
            (column) =>
              `${column.table}.${column.column} ${column.type.replace('timestamp with time zone', 'timestamptz')}`,
          )
          .sort();
        const mapped = [...ENTRY_KEY, ...MARKERS, ...Object.values(PATHS)]
          .map((column) => `${column.table}.${column.column} ${column.type}`)
          .sort();
        expect(built).toEqual(mapped);
      });

      it('makes NOT NULL only the account id, the entry key and the presence markers: every Mongoose path, required or not, is nullable', async () => {
        const notNull = (await catalogColumns())
          .filter((column) => column.notnull)
          .map((column) => `${column.table}.${column.column}`)
          .sort();
        expect(notNull).toEqual([
          `${ENTRIES}.array_index`,
          `${ENTRIES}.balance_stored`,
          `${ENTRIES}.user_mycashback_id`,
          `${ACCOUNTS}.balance_stored`,
          `${ACCOUNTS}.banned_stored`,
          `${ACCOUNTS}.id`,
        ]);
      });

      it('describes every column whole in one list: its name, type, NOT NULL and collation', async () => {
        const notNull = new Set([
          `${ENTRIES}.user_mycashback_id`,
          `${ENTRIES}.balance_stored`,
          `${ENTRIES}.array_index`,
          `${ACCOUNTS}.id`,
          `${ACCOUNTS}.balance_stored`,
          `${ACCOUNTS}.banned_stored`,
        ]);
        const collated = new Set([
          `${ACCOUNTS}.id`,
          `${ACCOUNTS}.buyer_id`,
          `${ACCOUNTS}.phone_number`,
          `${ACCOUNTS}.email`,
          `${ACCOUNTS}.publisher_id`,
          `${ACCOUNTS}.gender`,
          `${ACCOUNTS}.created_at_kind`,
          `${ACCOUNTS}.stored_absent_keys`,
          `${ENTRIES}.user_mycashback_id`,
          `${ENTRIES}.entry_id`,
          `${ENTRIES}.currency`,
        ]);
        const line = (
          name: string,
          type: string,
          isNotNull: boolean,
          collation: string | null,
        ): string =>
          `${name} ${type}${isNotNull ? ' NOT NULL' : ''}${collation === null ? '' : ` COLLATE ${collation}`}`;
        const built = (await catalogColumns())
          .map((column) =>
            line(
              `${column.table}.${column.column}`,
              column.type.replace('timestamp with time zone', 'timestamptz'),
              column.notnull,
              column.collation,
            ),
          )
          .sort();
        const expected = [...ENTRY_KEY, ...MARKERS, ...Object.values(PATHS)]
          .map((column) => {
            const name = `${column.table}.${column.column}`;
            return line(
              name,
              column.type,
              notNull.has(name),
              collated.has(name) ? 'C' : null,
            );
          })
          .sort();
        expect(built).toEqual(expected);
      });

      it('gives no column a default: every Mongoose default stays the API one', async () => {
        const result = await pool.query(
          `SELECT t.relname::text || '.' || a.attname::text AS column
           FROM pg_attrdef d
           JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
           JOIN pg_class t ON t.oid = d.adrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND t.relname::text = ANY($2::text[])`,
          [schema, [ACCOUNTS, ENTRIES]],
        );
        expect(result.rows).toEqual([]);
      });

      it('puts COLLATE "C" on exactly the ids and the exact-text keys', async () => {
        const collated = (await catalogColumns())
          .filter((column) => column.collation !== null)
          .map(
            (column) =>
              `${column.table}.${column.column} ${String(column.collation)}`,
          )
          .sort();
        expect(collated).toEqual(
          [
            `${ACCOUNTS}.id C`,
            `${ACCOUNTS}.buyer_id C`,
            `${ACCOUNTS}.phone_number C`,
            `${ACCOUNTS}.email C`,
            `${ACCOUNTS}.publisher_id C`,
            `${ACCOUNTS}.gender C`,
            `${ACCOUNTS}.created_at_kind C`,
            `${ACCOUNTS}.stored_absent_keys C`,
            `${ENTRIES}.user_mycashback_id C`,
            `${ENTRIES}.entry_id C`,
            `${ENTRIES}.currency C`,
          ].sort(),
        );
      });

      it('builds exactly the primary keys, the unique buyer id key, the email and phone number indexes and the foreign key target on (id, balance_stored)', async () => {
        const result = await pool.query(
          `SELECT c.relname::text AS name, pg_get_indexdef(i.indexrelid) AS def
           FROM pg_index i
           JOIN pg_class c ON c.oid = i.indexrelid
           JOIN pg_class t ON t.oid = i.indrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND t.relname::text = ANY($2::text[])
          ORDER BY c.relname`,
          [schema, [ACCOUNTS, ENTRIES]],
        );
        const on = (table: string) => `ON ${schema}.${table} USING btree`;
        expect(result.rows).toEqual([
          {
            name: BUYER_ID_KEY,
            def: `CREATE UNIQUE INDEX ${BUYER_ID_KEY} ${on(ACCOUNTS)} (buyer_id) NULLS NOT DISTINCT`,
          },
          {
            name: `${ENTRIES}_pkey`,
            def: `CREATE UNIQUE INDEX ${ENTRIES}_pkey ${on(ENTRIES)} (user_mycashback_id, array_index)`,
          },
          {
            name: `${ACCOUNTS}_email_idx`,
            def: `CREATE INDEX ${ACCOUNTS}_email_idx ${on(ACCOUNTS)} (email)`,
          },
          {
            name: `${ACCOUNTS}_id_balance_stored_key`,
            def: `CREATE UNIQUE INDEX ${ACCOUNTS}_id_balance_stored_key ${on(ACCOUNTS)} (id, balance_stored)`,
          },
          {
            name: `${ACCOUNTS}_phone_number_idx`,
            def: `CREATE INDEX ${ACCOUNTS}_phone_number_idx ${on(ACCOUNTS)} (phone_number)`,
          },
          {
            name: `${ACCOUNTS}_pkey`,
            def: `CREATE UNIQUE INDEX ${ACCOUNTS}_pkey ${on(ACCOUNTS)} (id)`,
          },
        ]);
      });

      it('builds exactly one foreign key: an entry names its account and the account balance marker, and goes with the account', async () => {
        const result = await pool.query(
          `SELECT c.conname::text AS name, t.relname::text AS table,
                  pg_get_constraintdef(c.oid) AS def
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND t.relname::text = ANY($2::text[])
            AND c.contype = 'f'`,
          [schema, [ACCOUNTS, ENTRIES]],
        );
        expect(result.rows).toEqual([
          {
            name: ENTRIES_FKEY,
            table: ENTRIES,
            def: `FOREIGN KEY (user_mycashback_id, balance_stored) REFERENCES ${schema}.${ACCOUNTS}(id, balance_stored) ON DELETE CASCADE`,
          },
        ]);
      });

      it('has a refusal case for every CHECK, and every case names one that exists', async () => {
        const result = await pool.query(
          `SELECT c.conname::text AS name
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND t.relname::text = ANY($2::text[])
            AND c.contype = 'c'
          ORDER BY c.conname`,
          [schema, [ACCOUNTS, ENTRIES]],
        );
        expect(result.rows.map((row: { name: string }) => row.name)).toEqual(
          CHECKS,
        );
      });
    });

    describe('every column, read back', () => {
      it('stores a full account and its two balance entries, and reads every column back as written; a second account holds every boolean the other way', async () => {
        await storeFull();
        await store(ACCOUNTS, FLIPPED);
        expect(await stored()).toEqual({
          accounts: [asStored(ACCOUNTS, FULL), asStored(ACCOUNTS, FLIPPED)],
          entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        });
      });

      it.each(SESSION_TIME_ZONES)(
        'reads every time back as the instant written, with the session in %s',
        async (zone) => {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query(`SELECT set_config('TimeZone', $1, true)`, [
              zone,
            ]);
            const shown = await client.query('SHOW TimeZone');
            expect((shown.rows[0] as { TimeZone: string }).TimeZone).toBe(zone);
            await store(ACCOUNTS, FULL, client);
            await store(ENTRIES, FULL_ENTRIES[0], client);
            expect(await stored(client)).toEqual({
              accounts: [asStored(ACCOUNTS, FULL)],
              entries: [asStored(ENTRIES, FULL_ENTRIES[0])],
            });
          } finally {
            await client.query('ROLLBACK').catch(() => undefined);
            client.release();
          }
        },
      );

      it('reads the 74 D11 vectors', () => {
        expect(VECTORS).toHaveLength(74);
      });

      it('stores every D11 vector as a balance amount and reads it back as the same text', async () => {
        await store(ACCOUNTS, holding(10, PLAIN));
        await accepted(
          `INSERT INTO "${schema}".${ENTRIES}
                (user_mycashback_id, balance_stored, array_index, amount)
         SELECT $1, true, t.i - 1, t.v::numeric
           FROM unnest($2::text[]) WITH ORDINALITY AS t(v, i)`,
          [hex24(10), VECTORS],
        );
        const read = await pool.query(
          `SELECT amount::text AS amount FROM "${schema}".${ENTRIES}
          ORDER BY array_index`,
        );
        expect(read.rows.map((row: { amount: string }) => row.amount)).toEqual(
          VECTORS,
        );
      });

      it.each([
        'rating',
        'metadata_first_time_bonus_amount',
        'credit_score_type',
      ])(
        'stores every D11 vector in %s and reads it back as the same text',
        async (column) => {
          await accepted(
            // Each account its own buyer id: the key lets one account lack it.
            `INSERT INTO "${schema}".${ACCOUNTS}
                  (id, buyer_id, balance_stored, banned_stored, ${column})
           SELECT '64d1' || lpad(to_hex(t.i), 20, '0'), 'vector-' || t.i,
                  false, false, t.v::numeric
             FROM unnest($1::text[]) WITH ORDINALITY AS t(v, i)`,
            [VECTORS],
          );
          const read = await pool.query(
            `SELECT ${column}::text AS value FROM "${schema}".${ACCOUNTS}
            ORDER BY id`,
          );
          expect(read.rows.map((row: { value: string }) => row.value)).toEqual(
            VECTORS,
          );
        },
      );
    });

    describe('the CHECK refusals', () => {
      const BAD_IDS: Array<[string, string]> = [
        ['upper case', hex24(7).toUpperCase()],
        ['23 characters', hex24(7).slice(1)],
        ['25 characters', `${hex24(7)}0`],
        ['a letter past f', `${hex24(7).slice(1)}g`],
        ['the empty string', ''],
      ];

      it.each(BAD_IDS)(
        'refuses an account id that is not 24 lowercase hex: %s',
        async (_why, id) => {
          await storeFull();
          const error = await outcome(
            insert(ACCOUNTS, { ...NEITHER, id, buyer_id: 'b1' }),
          );
          expect(answerOf(error)).toEqual({
            code: '23514',
            constraint: 'user_mycashbacks_id_objectid',
          });
          expect((await stored()).accounts).toEqual([asStored(ACCOUNTS, FULL)]);
        },
      );

      it.each(BAD_IDS)(
        'refuses a publisher id that is not 24 lowercase hex: %s',
        async (_why, publisherId) => {
          await storeFull();
          const error = await outcome(
            insert(ACCOUNTS, { ...bare(7, null), publisher_id: publisherId }),
          );
          expect(answerOf(error)).toEqual({
            code: '23514',
            constraint: 'user_mycashbacks_publisher_id_objectid',
          });
          expect((await stored()).accounts).toEqual([asStored(ACCOUNTS, FULL)]);
        },
      );

      it.each(BAD_IDS)(
        'refuses a balance entry id that is not 24 lowercase hex: %s',
        async (_why, entryId) => {
          await storeFull();
          const error = await outcome(
            insert(ENTRIES, {
              user_mycashback_id: hex24(1),
              ...IN_BALANCE,
              array_index: 2,
              entry_id: entryId,
            }),
          );
          expect(answerOf(error)).toEqual({
            code: '23514',
            constraint: 'user_mycashback_balances_entry_id_objectid',
          });
          expect((await stored()).entries).toEqual(
            FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
          );
        },
      );

      it('refuses an account with no id: the primary key', async () => {
        await storeFull();
        const error = await outcome(
          insert(ACCOUNTS, { ...NEITHER, buyer_id: 'b1' }),
        );
        expect(codeOf(error)).toBe('23502');
        expect((await stored()).accounts).toEqual([asStored(ACCOUNTS, FULL)]);
      });

      it('refuses a second account with the id of a stored one, by the primary key, and keeps the first', async () => {
        await storeFull();
        // Other buyer id and other balance marker: only the key on id is left
        // to refuse it.
        const error = await outcome(insert(ACCOUNTS, bare(1, 'b-same-id')));
        expect(answerOf(error)).toEqual({
          code: '23505',
          constraint: `${ACCOUNTS}_pkey`,
        });
        expect(await stored()).toEqual({
          accounts: [asStored(ACCOUNTS, FULL)],
          entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        });
      });

      it('refuses an empty buyer id, and stores every class the hash script names: plain, hashed, look-alike, other prefix, tmn other and other, a blank id among them', async () => {
        await storeFull();
        const error = await outcome(insert(ACCOUNTS, bare(20, '')));
        expect(answerOf(error)).toEqual({
          code: '23514',
          constraint: 'user_mycashbacks_buyer_id_present',
        });
        const classes: Array<[BuyerIdClass, string]> = [
          ['hashed', HASHED],
          ['look_alike', ' TMN.0812'],
          ['other_prefix', 'abc.0812'],
          ['tmn_other', 'tmn.08-12'],
          ['other', 'synthetic-buyer-1'],
          // Blank but not empty: Mongoose's `required` lets it through, and
          // the rule here is "not empty", not "not blank".
          ['other', '   '],
        ];
        expect(classifyBuyerId(PLAIN)).toBe('plain');
        for (const [index, [kind, buyerId]] of classes.entries()) {
          expect(classifyBuyerId(buyerId)).toBe(kind);
          await store(ACCOUNTS, bare(21 + index, buyerId));
        }
        expect(await buyerIds()).toEqual([
          [hex24(1), PLAIN],
          ...classes.map(([, buyerId], index): [string, unknown] => [
            hex24(21 + index),
            buyerId,
          ]),
        ]);
      });

      it.each(['X', 'm', 'f', 'Female', ' F'])(
        'refuses the gender %p: only M, F, O and the empty string, byte for byte',
        async (gender) => {
          await storeFull();
          const error = await outcome(
            insert(ACCOUNTS, { ...bare(30, 'b30'), gender }),
          );
          expect(answerOf(error)).toEqual({
            code: '23514',
            constraint: 'user_mycashbacks_gender_known',
          });
          expect((await stored()).accounts).toEqual([asStored(ACCOUNTS, FULL)]);
        },
      );

      it('stores each gender of the enum and no gender', async () => {
        await storeFull();
        const genders = ['M', 'O', '', null];
        for (const [index, gender] of genders.entries()) {
          await store(ACCOUNTS, {
            ...bare(31 + index, `b${31 + index}`),
            gender,
          });
        }
        expect(
          (await stored()).accounts.map((row) => [row.id, row.gender]),
        ).toEqual([
          [hex24(1), 'F'],
          ...genders.map((gender, index) => [hex24(31 + index), gender]),
        ]);
      });

      it('refuses a negative entry index, by its CHECK', async () => {
        await storeFull();
        const error = await outcome(
          insert(ENTRIES, {
            user_mycashback_id: hex24(1),
            ...IN_BALANCE,
            array_index: -1,
          }),
        );
        expect(answerOf(error)).toEqual({
          code: '23514',
          constraint: 'user_mycashback_balances_array_index_min',
        });
        expect((await stored()).entries).toEqual(
          FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        );
      });

      const NOT_FINITE = ['NaN', 'Infinity', '-Infinity'];
      it.each(
        NOT_FINITE.flatMap((value) => [
          [value, 'balance amount'],
          [value, 'rating'],
          [value, 'metadata_first_time_bonus_amount'],
          [value, 'credit_score_type'],
        ]),
      )(
        'refuses %s as a %s: exact_decimal holds finite decimals only',
        async (value, where) => {
          await storeFull();
          const error = await outcome(
            where === 'balance amount'
              ? insert(ENTRIES, {
                  user_mycashback_id: hex24(1),
                  ...IN_BALANCE,
                  array_index: 2,
                  amount: value,
                })
              : insert(ACCOUNTS, { ...bare(40, 'b40'), [where]: value }),
          );
          expect(answerOf(error)).toEqual({
            code: '23514',
            constraint: 'exact_decimal_finite',
          });
          expect(await stored()).toEqual({
            accounts: [asStored(ACCOUNTS, FULL)],
            entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
          });
        },
      );

      it('stores a fraction in credit_score_type as written: no DTO on main limits the code to integers', async () => {
        await storeFull();
        await store(ACCOUNTS, { ...bare(41, 'b41'), credit_score_type: '1.5' });
        expect((await stored()).accounts).toEqual([
          asStored(ACCOUNTS, FULL),
          asStored(ACCOUNTS, { ...bare(41, 'b41'), credit_score_type: '1.5' }),
        ]);
      });
    });

    describe('the unique buyer id (user-my-cashback.schema.ts:54-55)', () => {
      it('refuses a second account with the same buyer id, twice, by its key, and keeps the first; the test pool redacts the refusal, so it never carries the buyer id', async () => {
        await storeFull();
        for (const n of [50, 51]) {
          const error = await outcome(insert(ACCOUNTS, bare(n, PLAIN)));
          expect({
            code: codeOf(error),
            key: uniqueViolationName(error),
          }).toEqual({ code: '23505', key: BUYER_ID_KEY });
          const fields = error as {
            message?: unknown;
            detail?: unknown;
          } | null;
          expect(String(fields?.message)).not.toContain(PLAIN);
          expect(fields?.detail).toBeUndefined();
          expect(await buyerIds()).toEqual([[hex24(1), PLAIN]]);
        }
      });

      it('refuses a repeated hashed buyer id, and keeps the plain one beside it', async () => {
        await storeFull();
        await store(ACCOUNTS, bare(52, HASHED));
        const error = await outcome(insert(ACCOUNTS, bare(53, HASHED)));
        expect({
          code: codeOf(error),
          key: uniqueViolationName(error),
        }).toEqual({ code: '23505', key: BUYER_ID_KEY });
        expect(await buyerIds()).toEqual([
          [hex24(1), PLAIN],
          [hex24(52), HASHED],
        ]);
      });

      it('lets exactly one account lack a buyer id, as the MongoDB unique index does: NULLS NOT DISTINCT', async () => {
        await storeFull();
        await store(ACCOUNTS, bare(54, null));
        const error = await outcome(insert(ACCOUNTS, bare(55, null)));
        expect({
          code: codeOf(error),
          key: uniqueViolationName(error),
        }).toEqual({ code: '23505', key: BUYER_ID_KEY });
        expect(await buyerIds()).toEqual([
          [hex24(1), PLAIN],
          [hex24(54), null],
        ]);
      });

      it('keeps accounts whose buyer ids differ only in letter case, by a digit more or less, or by padding: the key is exact', async () => {
        await storeFull();
        const decoys = [
          'TMN.0812',
          'tmn.08120',
          'tmn.081',
          ' tmn.0812',
          'tmn.0812 ',
        ];
        const kept: Array<[string, unknown]> = [[hex24(1), PLAIN]];
        for (const [index, buyerId] of decoys.entries()) {
          await store(ACCOUNTS, bare(60 + index, buyerId));
          kept.push([hex24(60 + index), buyerId]);
          expect(await buyerIds()).toEqual(kept);
        }
      });
    });

    describe('the balance entries', () => {
      it('refuses an entry for an account that is not stored', async () => {
        await storeFull();
        const error = await outcome(
          insert(ENTRIES, {
            user_mycashback_id: hex24(70),
            ...IN_BALANCE,
            array_index: 0,
          }),
        );
        expect(answerOf(error)).toEqual({
          code: '23503',
          constraint: ENTRIES_FKEY,
        });
        expect((await stored()).entries).toEqual(
          FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        );
      });

      it('refuses a second entry at one place of one account, and an entry with no place or no account', async () => {
        await storeFull();
        const repeated = await outcome(
          insert(ENTRIES, {
            user_mycashback_id: hex24(1),
            ...IN_BALANCE,
            array_index: 1,
          }),
        );
        expect(answerOf(repeated)).toEqual({
          code: '23505',
          constraint: `${ENTRIES}_pkey`,
        });
        expect(
          codeOf(
            await outcome(
              insert(ENTRIES, { user_mycashback_id: hex24(1), ...IN_BALANCE }),
            ),
          ),
        ).toBe('23502');
        expect(
          codeOf(
            await outcome(insert(ENTRIES, { ...IN_BALANCE, array_index: 3 })),
          ),
        ).toBe('23502');
        expect((await stored()).entries).toEqual(
          FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        );
      });

      it('keeps the entries in array order, and deletes an account with its entries and no other account entries', async () => {
        await storeFull();
        await store(ACCOUNTS, holding(71, 'b71'));
        for (const index of [2, 0, 1]) {
          await store(ENTRIES, {
            user_mycashback_id: hex24(71),
            ...IN_BALANCE,
            array_index: index,
            amount: String(index + 1),
          });
        }
        await accepted(`DELETE FROM "${schema}".${ACCOUNTS} WHERE id = $1`, [
          hex24(1),
        ]);
        expect(await stored()).toEqual({
          accounts: [asStored(ACCOUNTS, holding(71, 'b71'))],
          entries: [0, 1, 2].map((index) =>
            asStored(ENTRIES, {
              user_mycashback_id: hex24(71),
              ...IN_BALANCE,
              array_index: index,
              amount: String(index + 1),
            }),
          ),
        });
      });
    });

    describe('the rows the readers store (the seeds rule)', () => {
      it('stores an account with nothing but an id and its two markers: no default fills a column', async () => {
        await storeFull();
        await store(ACCOUNTS, bare(80, null));
        expect((await stored()).accounts).toEqual([
          asStored(ACCOUNTS, FULL),
          asStored(ACCOUNTS, bare(80, null)),
        ]);
      });

      it('stores an account with no buyer token (member activity) and one with no buyer id, email, phone or name (the admin recorded world)', async () => {
        await storeFull();
        await store(ACCOUNTS, bare(81, 'synthetic-never-read'));
        await store(ACCOUNTS, {
          ...bare(82, null),
          buyer_token: 'tok-tok-tok-82',
          withdrawal_password: 'pw-pw-pw-82',
        });
        expect((await stored()).accounts).toEqual([
          asStored(ACCOUNTS, FULL),
          asStored(ACCOUNTS, bare(81, 'synthetic-never-read')),
          asStored(ACCOUNTS, {
            ...bare(82, null),
            buyer_token: 'tok-tok-tok-82',
            withdrawal_password: 'pw-pw-pw-82',
          }),
        ]);
      });

      it('stores the entries the readers store: no amount (admin), only an amount and a currency (PDPA gather), no currency (legacy rows)', async () => {
        await storeFull();
        await store(ACCOUNTS, holding(83, 'b83'));
        const rows: Row[] = [
          {
            user_mycashback_id: hex24(83),
            ...IN_BALANCE,
            array_index: 0,
            entry_id: hex24(0x803),
            currency: 'THB',
            last_updated: '2026-11-01T05:00:00.000Z',
          },
          {
            user_mycashback_id: hex24(83),
            ...IN_BALANCE,
            array_index: 1,
            amount: '5',
            currency: 'MYR',
          },
          {
            user_mycashback_id: hex24(83),
            ...IN_BALANCE,
            array_index: 2,
            amount: '7',
          },
        ];
        for (const row of rows) await store(ENTRIES, row);
        expect((await stored()).entries).toEqual([
          ...FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
          ...rows.map((row) => asStored(ENTRIES, row)),
        ]);
      });

      it('keeps an email and a buyer id as given: the lowercase setter and any trim stay in the API', async () => {
        await storeFull();
        await store(ACCOUNTS, {
          ...bare(84, ' TMN.0899 '),
          email: 'MIXED.Case@Example.Invalid',
        });
        const row = (await stored()).accounts[1];
        expect([row.buyer_id, row.email]).toEqual([
          ' TMN.0899 ',
          'MIXED.Case@Example.Invalid',
        ]);
      });
    });

    describe('a stored null and an empty list, kept apart from a missing field (#7231 review, M1)', () => {
      /** The four `banned` states the admin recordings answer, as (banned_stored, banned). */
      const BANNED_STATES: Row[] = [
        { banned_stored: false, banned: null },
        { banned_stored: true, banned: null },
        { banned_stored: true, banned: false },
        { banned_stored: true, banned: true },
      ];

      /** A bare account without one of its columns. */
      const without = (row: Row, column: string): Row =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => key !== column),
        );

      it('stores the four banned states (no field, null, false and true) and gives each back as stored', async () => {
        await storeFull();
        const rows = BANNED_STATES.map((state, index) => ({
          ...bare(90 + index, `b${90 + index}`),
          ...state,
        }));
        for (const row of rows) await store(ACCOUNTS, row);
        expect(await stored()).toEqual({
          accounts: [
            asStored(ACCOUNTS, FULL),
            ...rows.map((row) => asStored(ACCOUNTS, row)),
          ],
          entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        });
        expect(
          (await stored()).accounts
            .slice(1)
            .map((row) => [row.banned_stored, row.banned]),
        ).toEqual([
          [false, null],
          [true, null],
          [true, false],
          [true, true],
        ]);
      });

      it.each([false, true])(
        'refuses an account that says banned is not stored yet holds banned %p, by user_mycashbacks_banned_stored',
        async (banned) => {
          await storeFull();
          const error = await outcome(
            insert(ACCOUNTS, { ...bare(94, 'b94'), banned }),
          );
          expect(answerOf(error)).toEqual({
            code: '23514',
            constraint: 'user_mycashbacks_banned_stored',
          });
          expect((await stored()).accounts).toEqual([asStored(ACCOUNTS, FULL)]);
        },
      );

      const NO_ACCOUNT_MARKER: Array<[string, Row]> = [
        ['banned_stored left out', without(bare(95, 'b95'), 'banned_stored')],
        ['banned_stored NULL', { ...bare(95, 'b95'), banned_stored: null }],
        [
          'banned_stored NULL beside banned true, which the CHECK alone would pass',
          { ...bare(95, 'b95'), banned_stored: null, banned: true },
        ],
        ['balance_stored left out', without(bare(95, 'b95'), 'balance_stored')],
        ['balance_stored NULL', { ...bare(95, 'b95'), balance_stored: null }],
      ];

      it.each(NO_ACCOUNT_MARKER)(
        'refuses an account with %s: each marker is NOT NULL with no default (23502)',
        async (_why, row) => {
          await storeFull();
          const error = await outcome(insert(ACCOUNTS, row));
          expect(answerOf(error)).toEqual({
            code: '23502',
            constraint: undefined,
          });
          expect((await stored()).accounts).toEqual([asStored(ACCOUNTS, FULL)]);
        },
      );

      it('stores balance [] apart from no balance field and gives each back as stored: [] is true with no entry, no field is false with no entry', async () => {
        await storeFull();
        await store(ACCOUNTS, holding(96, 'b96'));
        await store(ACCOUNTS, bare(97, 'b97'));
        expect(await stored()).toEqual({
          accounts: [
            asStored(ACCOUNTS, FULL),
            asStored(ACCOUNTS, holding(96, 'b96')),
            asStored(ACCOUNTS, bare(97, 'b97')),
          ],
          entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        });
        expect(
          (await stored()).accounts.map((row) => [row.id, row.balance_stored]),
        ).toEqual([
          [hex24(1), true],
          [hex24(96), true],
          [hex24(97), false],
        ]);
      });

      it('refuses an entry under an account whose balance is not stored, by the entries foreign key, and keeps every row', async () => {
        await storeFull();
        await store(ACCOUNTS, bare(97, 'b97'));
        const error = await outcome(
          insert(ENTRIES, {
            user_mycashback_id: hex24(97),
            ...IN_BALANCE,
            array_index: 0,
            amount: '1',
          }),
        );
        expect(answerOf(error)).toEqual({
          code: '23503',
          constraint: ENTRIES_FKEY,
        });
        expect(await stored()).toEqual({
          accounts: [
            asStored(ACCOUNTS, FULL),
            asStored(ACCOUNTS, bare(97, 'b97')),
          ],
          entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        });
      });

      it('refuses an entry that says its account stores no balance, by user_mycashback_balances_balance_stored, even under such an account', async () => {
        await storeFull();
        await store(ACCOUNTS, bare(97, 'b97'));
        const error = await outcome(
          insert(ENTRIES, {
            user_mycashback_id: hex24(97),
            balance_stored: false,
            array_index: 0,
          }),
        );
        expect(answerOf(error)).toEqual({
          code: '23514',
          constraint: 'user_mycashback_balances_balance_stored',
        });
        expect((await stored()).entries).toEqual(
          FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        );
      });

      // hex24(70) is not stored: were the marker nullable, its NULL would pass
      // the CHECK and skip the foreign key, and the entry would stand alone.
      const NO_ENTRY_MARKER: Array<[string, Row]> = [
        ['left out', { user_mycashback_id: hex24(70), array_index: 0 }],
        [
          'NULL',
          {
            user_mycashback_id: hex24(70),
            balance_stored: null,
            array_index: 0,
          },
        ],
      ];

      it.each(NO_ENTRY_MARKER)(
        'refuses an entry whose balance marker is %s: NOT NULL with no default (23502)',
        async (_why, entryRow) => {
          await storeFull();
          const error = await outcome(insert(ENTRIES, entryRow));
          expect(answerOf(error)).toEqual({
            code: '23502',
            constraint: undefined,
          });
          expect((await stored()).entries).toEqual(
            FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
          );
        },
      );

      it('refuses to mark an account that holds entries as storing no balance, by the entries foreign key, and allows it once its entries are gone', async () => {
        await storeFull();
        const markNotStored = `UPDATE "${schema}".${ACCOUNTS}
                                  SET balance_stored = false WHERE id = $1`;
        const refused = await outcome(pool.query(markNotStored, [hex24(1)]));
        expect(answerOf(refused)).toEqual({
          code: '23503',
          constraint: ENTRIES_FKEY,
        });
        expect(await stored()).toEqual({
          accounts: [asStored(ACCOUNTS, FULL)],
          entries: FULL_ENTRIES.map((row) => asStored(ENTRIES, row)),
        });
        await accepted(
          `DELETE FROM "${schema}".${ENTRIES} WHERE user_mycashback_id = $1`,
          [hex24(1)],
        );
        await accepted(markNotStored, [hex24(1)]);
        expect(await stored()).toEqual({
          accounts: [asStored(ACCOUNTS, { ...FULL, balance_stored: false })],
          entries: [],
        });
      });

      it('refuses a non-object extra value, by user_mycashbacks_extra_object', async () => {
        await storeFull();
        const refused = await outcome(
          pool.query(
            `INSERT INTO "${schema}".${ACCOUNTS} (id, buyer_id, balance_stored, banned_stored, extra)
             VALUES ($1, $2, false, false, $3::jsonb)`,
            [hex24(99), 'b99', JSON.stringify(['not-an-object'])],
          ),
        );
        expect(answerOf(refused)).toEqual({
          code: '23514',
          constraint: 'user_mycashbacks_extra_object',
        });
        expect((await stored()).accounts).toEqual([asStored(ACCOUNTS, FULL)]);
      });
    });
  },
);
