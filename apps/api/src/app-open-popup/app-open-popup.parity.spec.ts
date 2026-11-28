import mongoose, { type Connection, type Model } from 'mongoose';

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
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { MongoAppOpenPopupAdapter } from './app-open-popup.mongo.adapter';
import { PostgresAppOpenPopupAdapter } from './app-open-popup.postgres.adapter';
import type {
  AppOpenPopupPort,
  AppOpenPopupRow,
  StoredAppOpenPopupSet,
} from './app-open-popup.port';
import {
  AppOpenPopupSet,
  AppOpenPopupSetSchema,
  type AppOpenPopupSetDocument,
} from './schemas/app-open-popup.schema';

/**
 * #6410 Part 2a: `AppOpenPopupPort` answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Both stores run at once. Each scenario writes through the port, then
 * asserts the expected stored rows on BOTH stores before it compares the
 * port's answers. A pair of nulls cannot pass: every scenario's expected
 * rows are non-empty, and both stores must hold them.
 *
 * Needs a real MongoDB (`QA_LOCAL_MONGO_URI`, a loopback URI: `npm run
 * test:mongo`) and a PostgreSQL (`POSTGRES_TEST_BIN`, or the server
 * `POSTGRES_TEST_URL` names). When either store is missing, the whole file
 * skips. Plain `npx jest` skips it for lack of MongoDB, which is what CI does.
 */

interface KnownDifference {
  id: string;
  reason: string;
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'mongo-store-fields',
    reason:
      'MongoDB returns each set with its own `_id` (ObjectId), `__v` (number) and the schema timestamps `createdAt` and `updatedAt`; PostgreSQL returns none of them.',
    decision:
      'None for the service, which reads key, market and popups. The timestamps belong to the store. The port already promises a plain row; the Mongo adapter still returns the lean document, as it did before this Part.',
  },
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB; PostgreSQL jsonb refuses it (SQLSTATE 22P05) and the write throws.',
    decision:
      'None while the service writes popup fields it has already validated. Decide whether the port must refuse it on both stores if a later caller can send one.',
  },
  {
    id: 'write-time-casting',
    reason:
      'P1. A popup written with a padded popup_id, an extra key and no platforms is trimmed, stripped and given the platforms default by Mongoose. PostgreSQL stores that JSON as given.',
    decision: 'the service never sends this',
  },
  {
    id: 'key-without-market',
    reason:
      'P2. A stored set keyed VN with no market makes replaceMarketSet(VN) throw E11000 on MongoDB. PostgreSQL overwrites that row and sets market VN.',
    decision: 'the service never sends this',
  },
  {
    id: 'default-key-beside-legacy',
    reason:
      "P3. replaceMarketSet('default') beside the legacy singleton throws E11000 on MongoDB. PostgreSQL turns that singleton into market default with the new popups, and findThSet then answers it.",
    decision: 'the service never sends this',
  },
];

// First, before any reason to skip: an empty or unusable POSTGRES_TEST_URL
// fails this file. It must never skip or fall back to the local server.
externalPostgresConfigured();

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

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
  console.warn(`[app-open-popup parity spec] skipped: ${reason}`);
}

const TABLE = 'app_open_popup_sets';

function popup(overrides: Partial<AppOpenPopupRow> = {}): AppOpenPopupRow {
  return {
    popup_id: 'pop-a',
    order: 1,
    image_desktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    image_mobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link: 'quest',
    duration: '5',
    start_date: '2026-11-01',
    end_forever: false,
    end_date: '2026-11-30',
    enabled: true,
    platforms: ['web', 'ios', 'android'],
    ...overrides,
  };
}

const LEGACY = popup({ popup_id: 'pop-legacy', link: 'legacy' });
const TH = popup({ popup_id: 'pop-th', link: 'th' });
const VN = popup({ popup_id: 'pop-vn', link: 'vn', platforms: ['ios'] });
const THX = popup({ popup_id: 'pop-thx', link: 'longer' });
const LOWER = popup({ popup_id: 'pop-lower', link: 'lower' });
const X = popup({ popup_id: 'pop-x', link: 'first' });
const Y = popup({ popup_id: 'pop-y', link: 'second', order: 2 });
const X_AGAIN = popup({ popup_id: 'pop-x', link: 'third' });
const CUSTOM = popup({
  popup_id: 'pop-custom',
  order: 2,
  platforms: ['android', 'ios'],
});
const WITH_DEFAULT = popup({
  popup_id: 'pop-default',
  link: 'default-platforms',
  platforms: ['web', 'ios', 'android'],
});

type StoredRow = { key: string; market?: string; popups: AppOpenPopupRow[] };

type Answers = {
  th: StoredAppOpenPopupSet | null;
  marketTH: StoredAppOpenPopupSet | null;
  marketth: StoredAppOpenPopupSet | null;
  marketTHX: StoredAppOpenPopupSet | null;
  marketVN: StoredAppOpenPopupSet | null;
  marketSG: StoredAppOpenPopupSet | null;
};

type Scenario = {
  name: string;
  run: (port: AppOpenPopupPort) => Promise<void>;
  rows: StoredRow[];
  answers: Answers;
};

function row(
  key: string,
  popups: AppOpenPopupRow[],
  market?: string,
): StoredRow {
  return market === undefined ? { key, popups } : { key, market, popups };
}

function answers(overrides: Partial<Answers> = {}): Answers {
  return {
    th: null,
    marketTH: null,
    marketth: null,
    marketTHX: null,
    marketVN: null,
    marketSG: null,
    ...overrides,
  };
}

const SCENARIOS: Scenario[] = [
  {
    name: 'the legacy singleton sits beside named TH and VN sets',
    run: async (port) => {
      await port.replaceThSet([LEGACY]);
      await port.replaceMarketSet('TH', [TH]);
      await port.replaceMarketSet('VN', [VN]);
    },
    rows: [
      row('TH', [TH], 'TH'),
      row('VN', [VN], 'VN'),
      row('default', [LEGACY]),
    ],
    answers: answers({
      th: { key: 'TH', market: 'TH', popups: [TH] },
      marketTH: { key: 'TH', market: 'TH', popups: [TH] },
      marketVN: { key: 'VN', market: 'VN', popups: [VN] },
    }),
  },
  {
    name: 'findThSet prefers the set with market TH over the legacy singleton',
    run: async (port) => {
      await port.replaceThSet([LEGACY]);
      await port.replaceMarketSet('TH', [TH]);
    },
    rows: [row('TH', [TH], 'TH'), row('default', [LEGACY])],
    answers: answers({
      th: { key: 'TH', market: 'TH', popups: [TH] },
      marketTH: { key: 'TH', market: 'TH', popups: [TH] },
    }),
  },
  {
    name: 'replaceThSet writes only the live TH spelling and leaves the legacy singleton',
    run: async (port) => {
      await port.replaceThSet([LEGACY]);
      await port.replaceMarketSet('TH', [TH]);
      await port.replaceThSet([X_AGAIN]);
    },
    rows: [row('TH', [X_AGAIN], 'TH'), row('default', [LEGACY])],
    answers: answers({
      th: { key: 'TH', market: 'TH', popups: [X_AGAIN] },
      marketTH: { key: 'TH', market: 'TH', popups: [X_AGAIN] },
    }),
  },
  {
    name: 'replaceThSet on an empty store adds the legacy singleton, with no market',
    run: async (port) => {
      await port.replaceThSet([LEGACY]);
    },
    rows: [row('default', [LEGACY])],
    answers: answers({
      th: { key: 'default', popups: [LEGACY] },
    }),
  },
  {
    name: 'platforms keeps its default and its array through a round trip',
    run: async (port) => {
      await port.replaceMarketSet('VN', [WITH_DEFAULT, VN, CUSTOM]);
    },
    rows: [row('VN', [WITH_DEFAULT, VN, CUSTOM], 'VN')],
    answers: answers({
      marketVN: {
        key: 'VN',
        market: 'VN',
        popups: [WITH_DEFAULT, VN, CUSTOM],
      },
    }),
  },
  {
    name: 'replacing with X, then Y, then X again reads X, and one row remains',
    run: async (port) => {
      await port.replaceMarketSet('VN', [X]);
      await port.replaceMarketSet('VN', [Y]);
      await port.replaceMarketSet('VN', [X_AGAIN]);
    },
    rows: [row('VN', [X_AGAIN], 'VN')],
    answers: answers({
      marketVN: { key: 'VN', market: 'VN', popups: [X_AGAIN] },
    }),
  },
  {
    name: 'THX stored first, then th, then TH, stay three exact sets',
    run: async (port) => {
      await port.replaceMarketSet('THX', [THX]);
      await port.replaceMarketSet('th', [LOWER]);
      await port.replaceMarketSet('TH', [TH]);
    },
    rows: [
      row('TH', [TH], 'TH'),
      row('THX', [THX], 'THX'),
      row('th', [LOWER], 'th'),
    ],
    answers: answers({
      th: { key: 'TH', market: 'TH', popups: [TH] },
      marketTH: { key: 'TH', market: 'TH', popups: [TH] },
      marketth: { key: 'th', market: 'th', popups: [LOWER] },
      marketTHX: { key: 'THX', market: 'THX', popups: [THX] },
    }),
  },
];

function byKey(rows: StoredRow[]): StoredRow[] {
  return [...rows].sort((left, right) =>
    left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
  );
}

function describeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return { type: 'Date', ms: value.getTime(), iso: value.toISOString() };
  }
  if (typeof value === 'string') return { type: 'string', value };
  if (Array.isArray(value)) {
    return { type: 'array', value: value.map(describeValue) };
  }
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return {
      type: 'object',
      plain: Object.getPrototypeOf(object) === Object.prototype,
      keys: Object.keys(object).sort(),
      values: Object.fromEntries(
        Object.keys(object)
          .sort()
          .map((key) => [key, describeValue(object[key])]),
      ),
    };
  }
  return {
    type: value === null ? 'null' : typeof value,
    value: value === undefined ? 'undefined' : String(value),
  };
}

const MONGO_STORE_FIELDS = ['_id', '__v', 'createdAt', 'updatedAt'] as const;

function withoutMongoStoreFields(
  row: StoredAppOpenPopupSet | null,
): StoredAppOpenPopupSet | null {
  if (row === null) return null;
  const copy = { ...(row as Record<string, unknown>) };
  for (const field of MONGO_STORE_FIELDS) delete copy[field];
  return copy as StoredAppOpenPopupSet;
}

describeBoth('AppOpenPopupPort parity: MongoDB and PostgreSQL (#6410)', () => {
  jest.setTimeout(120_000);
  const database = `parity_app_open_popup_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let sets: Model<AppOpenPopupSetDocument>;
  let server: TestPostgres;
  let schema: string;
  let pool: ReturnType<TestPostgres['newPool']>;
  let prisma: SpecPrismaClient;
  let mongoPort: AppOpenPopupPort;
  let postgresPort: AppOpenPopupPort;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(mongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    sets = connection.model(
      AppOpenPopupSet.name,
      AppOpenPopupSetSchema,
    ) as never;
    await sets.createCollection();
    await sets.createIndexes();
    mongoPort = new MongoAppOpenPopupAdapter(sets as never);

    server = await startTestPostgres();
    schema = await server.createSchema('parity');
    pool = server.newPool(4);
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0009_app_open_popup_sets.sql', schema);
    postgresPort = new PostgresAppOpenPopupAdapter(prisma, schema);
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    await server?.stop();
  });

  beforeEach(async () => {
    await sets.deleteMany({});
    await pool.query(`TRUNCATE "${schema}".${TABLE}`);
  });

  async function mongoStored(): Promise<StoredRow[]> {
    const docs = await connection
      .collection(sets.collection.name)
      .find({}, { projection: { _id: 0, __v: 0, createdAt: 0, updatedAt: 0 } })
      .toArray();
    return byKey(docs as unknown as StoredRow[]);
  }

  async function postgresStored(): Promise<StoredRow[]> {
    const result = await pool.query<{
      key: string;
      market: string | null;
      popups: AppOpenPopupRow[];
    }>(`SELECT key, market, popups FROM "${schema}".${TABLE}`);
    return byKey(
      result.rows.map((stored) =>
        stored.market === null
          ? { key: stored.key, popups: stored.popups }
          : { key: stored.key, market: stored.market, popups: stored.popups },
      ),
    );
  }

  async function readAll(port: AppOpenPopupPort): Promise<Answers> {
    return {
      th: await port.findThSet(),
      marketTH: await port.findMarketSet('TH'),
      marketth: await port.findMarketSet('th'),
      marketTHX: await port.findMarketSet('THX'),
      marketVN: await port.findMarketSet('VN'),
      marketSG: await port.findMarketSet('SG'),
    };
  }

  it('has the scenarios the Part asks for', () => {
    expect(SCENARIOS.map((scenario) => scenario.name)).toEqual([
      'the legacy singleton sits beside named TH and VN sets',
      'findThSet prefers the set with market TH over the legacy singleton',
      'replaceThSet writes only the live TH spelling and leaves the legacy singleton',
      'replaceThSet on an empty store adds the legacy singleton, with no market',
      'platforms keeps its default and its array through a round trip',
      'replacing with X, then Y, then X again reads X, and one row remains',
      'THX stored first, then th, then TH, stay three exact sets',
    ]);
    for (const scenario of SCENARIOS) {
      expect(scenario.rows.length).toBeGreaterThan(0);
    }
  });

  describe('every write lands on both stores, then every read answers the same', () => {
    it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
      '%s',
      async (_name, scenario) => {
        await scenario.run(mongoPort);
        await scenario.run(postgresPort);
        const mongoRows = await mongoStored();
        const postgresRows = await postgresStored();
        expect(mongoRows).toEqual(byKey(scenario.rows));
        expect(postgresRows).toEqual(byKey(scenario.rows));
        const mongo = await readAll(mongoPort);
        const postgres = await readAll(postgresPort);
        const expected = describeValue(scenario.answers);
        const seen: Answers = {
          th: withoutMongoStoreFields(mongo.th),
          marketTH: withoutMongoStoreFields(mongo.marketTH),
          marketth: withoutMongoStoreFields(mongo.marketth),
          marketTHX: withoutMongoStoreFields(mongo.marketTHX),
          marketVN: withoutMongoStoreFields(mongo.marketVN),
          marketSG: withoutMongoStoreFields(mongo.marketSG),
        };
        expect(describeValue(seen)).toEqual(expected);
        expect(describeValue(postgres)).toEqual(expected);
      },
    );
  });

  describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
    it('lists the differences with a reason and a decision each', () => {
      expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
        'mongo-store-fields',
        'nul-character',
        'write-time-casting',
        'key-without-market',
        'default-key-beside-legacy',
      ]);
      for (const difference of KNOWN_DIFFERENCES) {
        expect(difference.reason).not.toBe('');
        expect(difference.decision).not.toBe('');
      }
    });

    it('mongo-store-fields: MongoDB rows carry _id, __v and timestamps, PostgreSQL rows do not', async () => {
      await mongoPort.replaceMarketSet('VN', [VN]);
      await postgresPort.replaceMarketSet('VN', [VN]);
      expect(await mongoStored()).toEqual([row('VN', [VN], 'VN')]);
      expect(await postgresStored()).toEqual([row('VN', [VN], 'VN')]);
      const mongo = await mongoPort.findMarketSet('VN');
      const postgres = await postgresPort.findMarketSet('VN');
      expect(Object.keys(mongo ?? {}).sort()).toEqual(
        expect.arrayContaining([
          '__v',
          '_id',
          'createdAt',
          'key',
          'market',
          'popups',
          'updatedAt',
        ]),
      );
      expect((mongo as Record<string, unknown>)._id).toBeInstanceOf(
        mongoose.Types.ObjectId,
      );
      expect((mongo as Record<string, unknown>).__v).toBe(0);
      expect(Object.keys(postgres ?? {})).not.toContain('_id');
      expect(Object.keys(postgres ?? {})).not.toContain('__v');
      expect(Object.keys(postgres ?? {})).not.toContain('createdAt');
      expect(Object.keys(postgres ?? {})).not.toContain('updatedAt');
      expect(Object.getPrototypeOf(postgres)).toBe(Object.prototype);
    });

    it('nul-character: MongoDB stores U+0000 in a string, PostgreSQL throws', async () => {
      const withNul = popup({ link: 'a\u0000b' });
      await mongoPort.replaceMarketSet('VN', [withNul]);
      expect((await mongoStored())[0]?.popups[0]?.link).toBe('a\u0000b');
      const failure = await postgresPort.replaceMarketSet('VN', [withNul]).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(sqlStateOf(failure)).toBe('22P05');
      expect(await postgresStored()).toEqual([]);
      await expect(postgresPort.findMarketSet('VN')).resolves.toBeNull();
    });

    it('write-time-casting: Mongoose trims, drops an extra key and fills platforms; PostgreSQL stores the JSON', async () => {
      const written = popup({ popup_id: ' pop-a ' }) as AppOpenPopupRow & {
        extra?: string;
        platforms?: AppOpenPopupRow['platforms'];
      };
      written.extra = 'kept-by-postgres';
      delete written.platforms;
      await mongoPort.replaceMarketSet('VN', [written]);
      await postgresPort.replaceMarketSet('VN', [written]);
      const mongoPopup = (await mongoStored())[0]?.popups[0] as Record<
        string,
        unknown
      >;
      const postgresPopup = (await postgresStored())[0]?.popups[0] as Record<
        string,
        unknown
      >;
      expect(mongoPopup.popup_id).toBe('pop-a');
      expect(mongoPopup.platforms).toEqual(['web', 'ios', 'android']);
      expect(mongoPopup).not.toHaveProperty('extra');
      expect(postgresPopup.popup_id).toBe(' pop-a ');
      expect(postgresPopup).not.toHaveProperty('platforms');
      expect(postgresPopup.extra).toBe('kept-by-postgres');
    });

    it('key-without-market: replaceMarketSet(VN) throws E11000 on MongoDB and overwrites on PostgreSQL', async () => {
      const oldPopups = [popup({ popup_id: 'pop-old' })];
      const next = [popup({ popup_id: 'pop-new' })];
      await sets.collection.insertOne({ key: 'VN', popups: oldPopups });
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
           (key, popups, created_at, updated_at)
         VALUES ('VN', $1::jsonb, now(), now())`,
        [JSON.stringify(oldPopups)],
      );
      const failure = await mongoPort.replaceMarketSet('VN', next).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect((failure as { code?: unknown }).code).toBe(11000);
      await postgresPort.replaceMarketSet('VN', next);
      expect(await postgresStored()).toEqual([row('VN', next, 'VN')]);
      expect(await mongoStored()).toEqual([{ key: 'VN', popups: oldPopups }]);
    });

    it("default-key-beside-legacy: replaceMarketSet('default') throws E11000 on MongoDB and findThSet answers the rewritten row on PostgreSQL", async () => {
      const legacy = [popup({ popup_id: 'pop-legacy' })];
      const next = [popup({ popup_id: 'pop-named' })];
      await mongoPort.replaceThSet(legacy);
      await postgresPort.replaceThSet(legacy);
      const failure = await mongoPort.replaceMarketSet('default', next).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect((failure as { code?: unknown }).code).toBe(11000);
      await postgresPort.replaceMarketSet('default', next);
      expect(await postgresStored()).toEqual([row('default', next, 'default')]);
      await expect(postgresPort.findThSet()).resolves.toEqual({
        key: 'default',
        market: 'default',
        popups: next,
      });
      expect(await mongoStored()).toEqual([row('default', legacy)]);
    });
  });
});
