import mongoose, { type Connection, type Model } from 'mongoose';

import type { AppChromeFeatureBadge } from '@gogocash/contracts';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { MongoAppChromeAdapter } from './app-chrome.mongo.adapter';
import type {
  AppChromeCell,
  AppChromePort,
  StoredAppChromeCell,
} from './app-chrome.port';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';
import {
  AppChromeEntry,
  AppChromeEntrySchema,
  type AppChromeEntryDocument,
} from './schemas/app-chrome.schema';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

/*
 * Collation. The throwaway PostgreSQL is initialised with the C locale. A
 * unique constraint under any deterministic collation still compares text
 * exactly, so keys that differ by case or by Unicode form stay distinct. Only
 * a non-deterministic collation would fold them. No scenario depends on text
 * order, because the adapter orders rows by an internal id. On a server named by
 * `POSTGRES_TEST_URL` the scenarios for case and for Unicode form run on that
 * server's own collation, and `postgres-server-facts.spec.ts` states the
 * answer for it.
 */

/**
 * #6589 Part 2: the app chrome's port answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Both stores run at once. Each scenario below is a list of port calls. The
 * spec applies it to both adapters, then reads every cell back with
 * `listCells` and compares the two answers with a strict comparison:
 *
 * - the set of keys on each row must be equal. A key that is absent on one
 *   side and present as `undefined` or `null` on the other is a failure;
 * - each value must have the same type. A `Date` on both sides is equal to
 *   the millisecond; a string on both sides is equal to the character;
 * - the order of the rows must be equal (unless a scenario says it is not);
 * - each row must be a plain object.
 *
 * Every difference that exists is listed in `KNOWN_DIFFERENCES` and pinned by
 * a test that asserts what each store returns. The comparison itself is never
 * loosened to hide one.
 *
 * Needs a real MongoDB (QA_LOCAL_MONGO_URI, a loopback URI: `npm run
 * test:mongo -w gogocash-api -- src/app-chrome/app-chrome.parity.spec.ts`)
 * and a PostgreSQL: the throwaway one of `local-postgres.ts`
 * (POSTGRES_TEST_BIN), or the server `POSTGRES_TEST_URL` names (the helper
 * never prints it, and every table lives in a random schema it drops). The
 * MongoDB side stays local. When either store is missing, the whole file
 * skips. Plain `npx jest` skips it for lack of MongoDB, which is what CI does.
 */

/** A difference between the two stores that this spec found and pins. */
interface KnownDifference {
  id: string;
  /** What differs, in one line. */
  reason: string;
  /** What the founder or owner has to decide. */
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'mongo-store-fields',
    reason:
      'MongoDB lists each row with its own `_id` (ObjectId) and `__v` (number); PostgreSQL lists neither.',
    decision:
      'None for the service, which drops unknown fields. Say whether the port should promise rows without store-only fields, and strip them in the Mongo adapter if so.',
  },
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB; PostgreSQL text refuses it and the write throws.',
    decision:
      'None while the service only writes destinations from closed lists. Decide whether the port must refuse it on both stores.',
  },
];

// First, before any reason to skip: an empty or unusable POSTGRES_TEST_URL
// fails this file. It must never skip or fall back to the local server.
externalPostgresConfigured();

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

/** Why the whole file skips, or `null` when both stores are there. */
function skipReason(): string | null {
  if (!mongoUri) {
    return 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)';
  }
  const postgres = postgresTestSkipReason();
  return postgres === null ? null : `no PostgreSQL: ${postgres}`;
}

const reason = skipReason();
const describeBoth = reason === null ? describe : describe.skip;
if (reason !== null) {
  console.warn(`[app-chrome parity spec] skipped: ${reason}`);
}

const TABLE = 'market_app_chrome';
const T0 = new Date('2026-11-01T01:02:03.004Z');
const T1 = new Date('2026-11-02T05:06:07.008Z');
const T2 = new Date('2026-11-03T10:11:12.999Z');

type BadgedCell = AppChromeCell & { badge: AppChromeFeatureBadge };

function cell(overrides: Partial<AppChromeCell> = {}): AppChromeCell {
  return {
    market: 'XA',
    slot: 'bottom_nav_4',
    destination: 'dest-one',
    updated_at: T0,
    updated_by: 'parity-admin',
    ...overrides,
  };
}

function badged(
  badge: AppChromeFeatureBadge,
  overrides: Partial<AppChromeCell> = {},
): BadgedCell {
  return { ...cell(overrides), badge };
}

/** A slot name the port's type does not list, for the case tests. */
const oddSlot = (name: string): AppChromeCell['slot'] =>
  name as AppChromeCell['slot'];

type Scenario = {
  name: string;
  run: (port: AppChromePort) => Promise<void>;
  /**
   * How many rows the scenario must leave, on each store. Asserted before the
   * two stores are compared, so two identical empty answers cannot pass.
   */
  rows: number;
  /** The `market/slot` keys in order (sorted when `unordered`). */
  keys: string[];
  /**
   * True when the order of the rows may legitimately differ between the
   * stores (concurrent writes). The sets are compared instead.
   */
  unordered?: true;
};

// A fixed shuffle, so a failure repeats.
const SHUFFLED_MARKETS = ['XD', 'XB', 'XF', 'XA', 'XE', 'XC'];
const SHUFFLED_SLOTS = [
  'mobile.density',
  'bottom_nav_4',
  'feature.spend',
] as const;
const SHUFFLED_CELLS: BadgedCell[] = SHUFFLED_MARKETS.flatMap((market, i) =>
  SHUFFLED_SLOTS.map((slot, j) =>
    badged(i % 2 === 0 ? 'beta' : 'none', {
      market,
      slot,
      destination: `dest-${market}-${slot}`,
      updated_at: new Date(T0.getTime() + (i * 3 + j) * 1001),
    }),
  ),
).sort((a, b) => (a.destination < b.destination ? 1 : -1));

const SHUFFLED_KEYS = SHUFFLED_CELLS.map(
  (next) => `${next.market}/${next.slot}`,
);

const LONG_TEXT = `${'ก'.repeat(2500)}${'x'.repeat(2500)}`;

const SCENARIOS: Scenario[] = [
  { name: 'an empty store', rows: 0, keys: [], run: async () => undefined },
  {
    name: 'one cell, seeded',
    rows: 1,
    keys: ['XA/bottom_nav_4'],
    run: async (port) => port.insertCellIfAbsent(cell()),
  },
  {
    name: 'one cell, upserted with a badge',
    rows: 1,
    keys: ['XA/bottom_nav_4'],
    run: async (port) => port.upsertCell(badged('beta')),
  },
  {
    name: 'many cells in several markets, written in a shuffled order',
    rows: 18,
    keys: SHUFFLED_KEYS,
    run: async (port) => {
      for (const next of SHUFFLED_CELLS) {
        await port.upsertCell(next);
      }
    },
  },
  {
    name: 'many seeded cells, written in a shuffled order',
    rows: 18,
    keys: SHUFFLED_KEYS,
    run: async (port) => {
      for (const next of SHUFFLED_CELLS) {
        const { badge: _badge, ...seed } = next;
        await port.insertCellIfAbsent(seed);
      }
    },
  },
  {
    name: 'insertCellIfAbsent on an existing cell leaves it unchanged',
    rows: 1,
    keys: ['XA/bottom_nav_4'],
    run: async (port) => {
      await port.upsertCell(badged('beta', { destination: 'chosen' }));
      await port.insertCellIfAbsent(
        cell({ destination: 'seed', updated_at: T1, updated_by: 'seed' }),
      );
    },
  },
  {
    name: 'insertCellIfAbsent on a seeded cell leaves it unchanged',
    rows: 1,
    keys: ['XA/bottom_nav_4'],
    run: async (port) => {
      await port.insertCellIfAbsent(cell());
      await port.insertCellIfAbsent(
        cell({ destination: 'second', updated_at: T1, updated_by: 'second' }),
      );
    },
  },
  {
    name: 'upsertCell creates, then updates every field, and the cell keeps its place',
    rows: 3,
    keys: ['XA/bottom_nav_4', 'XB/bottom_nav_4', 'XC/bottom_nav_4'],
    run: async (port) => {
      await port.upsertCell(badged('none', { market: 'XA' }));
      await port.upsertCell(
        badged('none', { market: 'XB', destination: 'other' }),
      );
      await port.upsertCell(badged('none', { market: 'XC' }));
      await port.upsertCell(
        badged('beta', {
          market: 'XA',
          destination: 'changed',
          updated_at: T2,
          updated_by: 'second-admin',
        }),
      );
    },
  },
  {
    name: 'badge absent, then set, then set back to none',
    rows: 2,
    keys: ['XA/bottom_nav_4', 'XB/bottom_nav_4'],
    run: async (port) => {
      // The port has no way to clear a badge: `upsertCell` always writes one,
      // so "cleared" is the badge value `none`, not an absent field.
      await port.insertCellIfAbsent(cell());
      await port.insertCellIfAbsent(cell({ market: 'XB' }));
      await port.upsertCell(badged('beta'));
      await port.upsertCell(badged('none', { updated_at: T1 }));
    },
  },
  {
    name: 'timestamps with a millisecond part',
    rows: 3,
    keys: ['XA/bottom_nav_4', 'XB/bottom_nav_4', 'XC/bottom_nav_4'],
    run: async (port) => {
      await port.upsertCell(
        badged('none', {
          market: 'XA',
          updated_at: new Date('2026-11-01T01:02:03.001Z'),
        }),
      );
      await port.upsertCell(
        badged('none', {
          market: 'XB',
          updated_at: new Date('2026-11-01T01:02:03.999Z'),
        }),
      );
      await port.insertCellIfAbsent(
        cell({
          market: 'XC',
          updated_at: new Date('2026-12-31T23:59:59.123Z'),
        }),
      );
    },
  },
  {
    name: 'extreme timestamps',
    rows: 3,
    keys: ['XA/bottom_nav_4', 'XB/bottom_nav_4', 'XC/bottom_nav_4'],
    run: async (port) => {
      await port.upsertCell(badged('none', { updated_at: new Date(0) }));
      await port.upsertCell(
        badged('none', {
          market: 'XB',
          updated_at: new Date('9999-12-31T23:59:59.999Z'),
        }),
      );
      await port.upsertCell(
        badged('none', {
          market: 'XC',
          updated_at: new Date('1969-12-31T23:59:59.999Z'),
        }),
      );
    },
  },
  {
    name: 'strings: Thai text, an emoji, padded spaces, an empty string, 5,000 characters',
    rows: 6,
    keys: [
      'XA/bottom_nav_4',
      'XB/bottom_nav_4',
      'XC/bottom_nav_4',
      'XD/bottom_nav_4',
      'XE/bottom_nav_4',
      'XF/bottom_nav_4',
    ],
    run: async (port) => {
      await port.upsertCell(
        badged('none', {
          market: 'XA',
          destination: 'สวัสดี ทดสอบ ภาษาไทย',
          updated_by: 'ผู้ดูแล-ทดสอบ',
        }),
      );
      await port.upsertCell(
        badged('none', {
          market: 'XB',
          destination: 'party 🎉🚀 time',
          updated_by: '👩🏽‍💻',
        }),
      );
      await port.upsertCell(
        badged('none', { market: 'XC', destination: '  padded  ' }),
      );
      await port.upsertCell(badged('none', { market: 'XD', destination: '' }));
      await port.upsertCell(
        badged('none', { market: 'XE', destination: LONG_TEXT }),
      );
      await port.insertCellIfAbsent(
        cell({
          market: 'XF',
          destination: '  seeded padded  ',
          updated_by: '',
        }),
      );
    },
  },
  {
    name: 'keys with Thai text, an emoji and padded spaces',
    rows: 5,
    keys: [
      'ไทย/bottom_nav_4',
      '🇹🇭/bottom_nav_4',
      ' XA/bottom_nav_4',
      'XA /bottom_nav_4',
      'XA/bottom_nav_4',
    ],
    run: async (port) => {
      await port.upsertCell(badged('none', { market: 'ไทย' }));
      await port.upsertCell(badged('none', { market: '🇹🇭' }));
      await port.upsertCell(badged('none', { market: ' XA' }));
      await port.upsertCell(badged('none', { market: 'XA ' }));
      await port.upsertCell(badged('none', { market: 'XA' }));
    },
  },
  {
    name: 'markets that differ only by case are two cells',
    rows: 3,
    keys: ['XA/bottom_nav_4', 'xa/bottom_nav_4', 'Xa/bottom_nav_4'],
    run: async (port) => {
      await port.upsertCell(
        badged('none', { market: 'XA', destination: 'up' }),
      );
      await port.upsertCell(
        badged('beta', { market: 'xa', destination: 'low' }),
      );
      await port.insertCellIfAbsent(
        cell({ market: 'Xa', destination: 'mixed' }),
      );
      await port.upsertCell(
        badged('none', { market: 'xa', destination: 'low-again' }),
      );
    },
  },
  {
    name: 'slots that differ only by case are two cells',
    rows: 3,
    keys: ['XA/bottom_nav_4', 'XA/BOTTOM_NAV_4', 'XA/Bottom_Nav_4'],
    run: async (port) => {
      await port.upsertCell(
        badged('none', { slot: 'bottom_nav_4', destination: 'lower' }),
      );
      await port.upsertCell(
        badged('none', {
          slot: oddSlot('BOTTOM_NAV_4'),
          destination: 'upper',
        }),
      );
      await port.insertCellIfAbsent(
        cell({ slot: oddSlot('Bottom_Nav_4'), destination: 'mixed' }),
      );
    },
  },
  {
    name: 'keys that differ only by Unicode form are two cells',
    rows: 2,
    keys: ['X\u00e9/bottom_nav_4', 'Xe\u0301/bottom_nav_4'],
    run: async (port) => {
      // "é" as one code point, then as "e" plus a combining accent.
      await port.upsertCell(badged('none', { market: 'X\u00e9' }));
      await port.upsertCell(badged('none', { market: 'Xe\u0301' }));
    },
  },
  {
    name: 'a lone surrogate in a string',
    rows: 1,
    keys: ['XA/bottom_nav_4'],
    run: async (port) => {
      await port.upsertCell(badged('none', { destination: 'a\ud800b' }));
    },
  },
  {
    name: 'the same upsert applied 20 times at once leaves one row',
    rows: 1,
    keys: ['XA/bottom_nav_4'],
    unordered: true,
    run: async (port) => {
      const same = badged('beta', {
        destination: 'same',
        updated_at: T1,
        updated_by: 'racer',
      });
      await Promise.all(
        Array.from({ length: 20 }, () => port.upsertCell(same)),
      );
    },
  },
  {
    name: 'the same seed applied 20 times at once leaves one row',
    rows: 1,
    keys: ['XA/bottom_nav_4'],
    unordered: true,
    run: async (port) => {
      const same = cell({ destination: 'same', updated_by: 'seed' });
      await Promise.all(
        Array.from({ length: 20 }, () => port.insertCellIfAbsent(same)),
      );
    },
  },
  {
    // The order of the 20 rows is the order the writes happen to reach each
    // store. That can differ between the stores, legitimately, so only the
    // sets are compared.
    name: '20 different cells inserted at once make 20 rows',
    rows: 20,
    keys: Array.from(
      { length: 20 },
      (_, i) => `X${String.fromCharCode(65 + i)}/bottom_nav_4`,
    ).sort(),
    unordered: true,
    run: async (port) => {
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          port.upsertCell(
            badged(i % 2 === 0 ? 'beta' : 'none', {
              market: `X${String.fromCharCode(65 + i)}`,
              destination: `dest-${i}`,
              updated_at: new Date(T0.getTime() + i),
            }),
          ),
        ),
      );
    },
  },
];

/** One value, described so that type and exact content both show. */
function describeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return { type: 'Date', ms: value.getTime(), iso: value.toISOString() };
  }
  if (typeof value === 'string') {
    return { type: 'string', value };
  }
  return {
    type:
      value === null
        ? 'null'
        : typeof value === 'object'
          ? `object:${(value as object).constructor?.name ?? 'none'}`
          : typeof value,
    value: value === undefined ? 'undefined' : String(value),
  };
}

/**
 * A row as plain data for a deep comparison: its prototype, its sorted keys
 * (an `undefined` or `null` value is a key, so it shows), and each value
 * described by type and content.
 */
function describeRow(row: unknown): unknown {
  const object = row as Record<string, unknown>;
  const proto: unknown = Object.getPrototypeOf(object);
  return {
    plain: proto === Object.prototype,
    keys: Object.keys(object).sort(),
    values: Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, describeValue(object[key])]),
    ),
  };
}

const keysOf = (rows: StoredAppChromeCell[]) =>
  rows.map((row) => `${String(row.market)}/${String(row.slot)}`);

const describeRows = (rows: StoredAppChromeCell[]) => rows.map(describeRow);

/** Sorted by market and slot, for a comparison of sets. */
function bySet(rows: StoredAppChromeCell[]): StoredAppChromeCell[] {
  return [...rows].sort((a, b) =>
    `${String(a.market)}\u0000${String(a.slot)}` <
    `${String(b.market)}\u0000${String(b.slot)}`
      ? -1
      : 1,
  );
}

/**
 * What the pinned MongoDB difference looks like: every row has `_id` and
 * `__v`. This asserts it, removes both and returns the rest, so the
 * comparison of the other fields is as strict as it is.
 */
function withoutMongoStoreFields(
  rows: StoredAppChromeCell[],
): StoredAppChromeCell[] {
  return rows.map((row) => {
    const { _id, __v, ...rest } = row as Record<string, unknown>;
    expect(_id).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(typeof __v).toBe('number');
    return rest as StoredAppChromeCell;
  });
}

function expectNoStoreFields(rows: StoredAppChromeCell[]): void {
  for (const row of rows) {
    expect(Object.keys(row)).not.toContain('_id');
    expect(Object.keys(row)).not.toContain('__v');
  }
}

describeBoth('AppChromePort parity: MongoDB and PostgreSQL (#6589)', () => {
  jest.setTimeout(120_000);
  const database = `parity_app_chrome_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let entries: Model<AppChromeEntryDocument>;
  let server: TestPostgres;
  let schema: string;
  let pool: ReturnType<TestPostgres['newPool']>;
  let prisma: SpecPrismaClient;
  let mongoPort: AppChromePort;
  let postgresPort: AppChromePort;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(mongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    entries = connection.model(
      AppChromeEntry.name,
      AppChromeEntrySchema,
    ) as never;
    await entries.createCollection();
    await entries.createIndexes();
    mongoPort = new MongoAppChromeAdapter(entries);

    server = await startTestPostgres();
    schema = await server.createSchema('parity');
    pool = server.newPool(8);
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0001_market_app_chrome.sql', schema);
    postgresPort = new PostgresAppChromeAdapter(prisma, schema);
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    await server?.stop();
  });

  beforeEach(async () => {
    await entries.deleteMany({});
    await pool.query(`TRUNCATE "${schema}".${TABLE}`);
  });

  /** Both stores, the same calls, then both answers. */
  async function both(run: Scenario['run']) {
    await run(mongoPort);
    await run(postgresPort);
    return {
      mongo: await mongoPort.listCells(),
      postgres: await postgresPort.listCells(),
    };
  }

  it('has the scenarios the Part asks for', () => {
    expect(SCENARIOS).toHaveLength(20);
  });

  describe('every read answers the same on both stores', () => {
    it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
      '%s',
      async (_name, scenario) => {
        const { mongo, postgres } = await both(scenario.run);
        expectNoStoreFields(postgres);
        const mongoRows = withoutMongoStoreFields(mongo);
        // The writes must have left rows: two identical empty answers would
        // otherwise pass. Checked on each store before they are compared.
        for (const rows of [mongoRows, postgres]) {
          expect(rows).toHaveLength(scenario.rows);
          const found = keysOf(rows);
          expect(scenario.unordered ? [...found].sort() : found).toEqual(
            scenario.keys,
          );
        }
        if (scenario.unordered) {
          expect(describeRows(bySet(mongoRows))).toEqual(
            describeRows(bySet(postgres)),
          );
        } else {
          expect(describeRows(mongoRows)).toEqual(describeRows(postgres));
        }
      },
    );
  });

  describe('pinned expectations behind the scenarios', () => {
    it('an empty store lists no rows on both', async () => {
      const { mongo, postgres } = await both(async () => undefined);
      expect(mongo).toEqual([]);
      expect(postgres).toEqual([]);
    });

    it('a seeded cell has no badge key on either store', async () => {
      const { mongo, postgres } = await both(async (port) =>
        port.insertCellIfAbsent(cell()),
      );
      expect(Object.keys(withoutMongoStoreFields(mongo)[0]).sort()).toEqual([
        'destination',
        'market',
        'slot',
        'updated_at',
        'updated_by',
      ]);
      expect(Object.keys(postgres[0]).sort()).toEqual([
        'destination',
        'market',
        'slot',
        'updated_at',
        'updated_by',
      ]);
    });

    it('the shuffled cells keep the order they were first written, on both', async () => {
      const { mongo, postgres } = await both(async (port) => {
        for (const next of SHUFFLED_CELLS) await port.upsertCell(next);
      });
      const expected = SHUFFLED_CELLS.map(
        (next) => `${next.market}/${next.slot}`,
      );
      const names = (rows: StoredAppChromeCell[]) =>
        rows.map((row) => `${String(row.market)}/${String(row.slot)}`);
      expect(names(mongo)).toEqual(expected);
      expect(names(postgres)).toEqual(expected);
    });

    it('a cell updated later keeps its place and takes every new field, on both', async () => {
      const scenario = SCENARIOS.find((s) => s.name.startsWith('upsertCell'))!;
      const { mongo, postgres } = await both(scenario.run);
      for (const rows of [withoutMongoStoreFields(mongo), postgres]) {
        expect(rows.map((row) => row.market)).toEqual(['XA', 'XB', 'XC']);
        expect(rows[0]).toEqual({
          market: 'XA',
          slot: 'bottom_nav_4',
          destination: 'changed',
          badge: 'beta',
          updated_at: T2,
          updated_by: 'second-admin',
        });
        expect(rows[0].updated_at).toBeInstanceOf(Date);
      }
    });

    it('a badge goes from absent to beta to none, never back to absent, on both', async () => {
      const scenario = SCENARIOS.find((s) => s.name.startsWith('badge'))!;
      const { mongo, postgres } = await both(scenario.run);
      for (const rows of [withoutMongoStoreFields(mongo), postgres]) {
        expect(rows.map((row) => row.badge)).toEqual(['none', undefined]);
        expect(Object.keys(rows[1])).not.toContain('badge');
      }
    });

    it('times keep their milliseconds, on both', async () => {
      const scenario = SCENARIOS.find((s) => s.name.startsWith('timestamps'))!;
      const { mongo, postgres } = await both(scenario.run);
      for (const rows of [withoutMongoStoreFields(mongo), postgres]) {
        expect(
          rows.map((row) => (row.updated_at as Date).toISOString()),
        ).toEqual([
          '2026-11-01T01:02:03.001Z',
          '2026-11-01T01:02:03.999Z',
          '2026-12-31T23:59:59.123Z',
        ]);
      }
    });

    it('strings come back exactly, on both', async () => {
      const scenario = SCENARIOS.find((s) => s.name.startsWith('strings'))!;
      const { mongo, postgres } = await both(scenario.run);
      for (const rows of [withoutMongoStoreFields(mongo), postgres]) {
        expect(rows.map((row) => row.destination)).toEqual([
          'สวัสดี ทดสอบ ภาษาไทย',
          'party 🎉🚀 time',
          '  padded  ',
          '',
          LONG_TEXT,
          '  seeded padded  ',
        ]);
        expect(LONG_TEXT).toHaveLength(5000);
        expect(rows[5].updated_by).toBe('');
      }
    });

    it('TH and th, XA and Xa, and two slots that differ by case, are separate keys on both', async () => {
      const markets = SCENARIOS.find((s) => s.name.startsWith('markets that'))!;
      const slots = SCENARIOS.find((s) => s.name.startsWith('slots that'))!;
      const first = await both(markets.run);
      expect(
        withoutMongoStoreFields(first.mongo).map((row) => row.market),
      ).toEqual(['XA', 'xa', 'Xa']);
      expect(first.postgres.map((row) => row.market)).toEqual([
        'XA',
        'xa',
        'Xa',
      ]);
      expect(first.postgres[1].destination).toBe('low-again');
      await entries.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      const second = await both(slots.run);
      expect(
        withoutMongoStoreFields(second.mongo).map((row) => row.slot),
      ).toEqual(['bottom_nav_4', 'BOTTOM_NAV_4', 'Bottom_Nav_4']);
      expect(second.postgres.map((row) => row.slot)).toEqual([
        'bottom_nav_4',
        'BOTTOM_NAV_4',
        'Bottom_Nav_4',
      ]);
    });

    it('a lone surrogate comes back as U+FFFD on both stores: the round trip is lossy', async () => {
      const scenario = SCENARIOS.find((s) => s.name.startsWith('a lone'))!;
      const { mongo, postgres } = await both(scenario.run);
      // The input is "a", U+D800, "b". Both stores replace the unpaired
      // surrogate with the replacement character U+FFFD (found by running it).
      // The text is not kept. The stores agree, so this is not a difference
      // between them, but the value that comes back is not the value written.
      for (const rows of [withoutMongoStoreFields(mongo), postgres]) {
        expect(rows).toHaveLength(1);
        expect(rows[0].destination).toBe('a\ufffdb');
        expect(rows[0].destination).not.toBe('a\ud800b');
      }
    });

    it('20 identical upserts leave one row with the same content, on both', async () => {
      const scenario = SCENARIOS.find((s) =>
        s.name.startsWith('the same upsert'),
      )!;
      const { mongo, postgres } = await both(scenario.run);
      for (const rows of [withoutMongoStoreFields(mongo), postgres]) {
        expect(rows).toEqual([
          {
            market: 'XA',
            slot: 'bottom_nav_4',
            destination: 'same',
            badge: 'beta',
            updated_at: T1,
            updated_by: 'racer',
          },
        ]);
      }
    });

    it('20 different cells make 20 rows, on both', async () => {
      const scenario = SCENARIOS.find((s) =>
        s.name.startsWith('20 different'),
      )!;
      const { mongo, postgres } = await both(scenario.run);
      expect(mongo).toHaveLength(20);
      expect(postgres).toHaveLength(20);
    });
  });

  describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
    it('lists the differences with a reason and a decision each', () => {
      expect(KNOWN_DIFFERENCES.map((d) => d.id)).toEqual([
        'mongo-store-fields',
        'nul-character',
      ]);
      for (const difference of KNOWN_DIFFERENCES) {
        expect(difference.reason).not.toBe('');
        expect(difference.decision).not.toBe('');
      }
    });

    it('mongo-store-fields: MongoDB rows carry _id and __v, PostgreSQL rows do not', async () => {
      const { mongo, postgres } = await both(async (port) => {
        await port.insertCellIfAbsent(cell());
        await port.upsertCell(badged('beta', { market: 'XB' }));
      });
      for (const row of mongo) {
        expect(Object.keys(row).sort()).toEqual(
          expect.arrayContaining(['__v', '_id']),
        );
        expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
        expect((row as Record<string, unknown>)._id).toBeInstanceOf(
          mongoose.Types.ObjectId,
        );
        expect((row as Record<string, unknown>).__v).toBe(0);
      }
      for (const row of postgres) {
        expect(Object.keys(row)).not.toContain('_id');
        expect(Object.keys(row)).not.toContain('__v');
        expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
      }
    });

    it('nul-character: MongoDB stores U+0000 in a string, PostgreSQL throws', async () => {
      const withNul = badged('none', { destination: 'a\u0000b' });
      await mongoPort.upsertCell(withNul);
      const [stored] = withoutMongoStoreFields(await mongoPort.listCells());
      expect(stored.destination).toBe('a\u0000b');
      const failure = await postgresPort.upsertCell(withNul).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(failure).toBeInstanceOf(Error);
      // 22021: character_not_in_repertoire, PostgreSQL's code for a NUL.
      // Prisma reports the SQLSTATE inside its own error (`P2010`).
      expect(sqlStateOf(failure)).toBe('22021');
      expect(await postgresPort.listCells()).toEqual([]);
    });
  });
});
