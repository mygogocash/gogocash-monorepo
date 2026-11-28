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

import { MongoHomeLayoutAdapter } from './home-layout.mongo.adapter';
import { PostgresHomeLayoutAdapter } from './home-layout.postgres.adapter';
import type {
  HomeLayoutPort,
  HomeLayoutRecord,
  StoredHomeLayout,
} from './home-layout.port';
import {
  HomeLayoutEntry,
  HomeLayoutEntrySchema,
  type HomeLayoutDocument,
} from './schemas/home-layout.schema';

/**
 * #6410 Part 1a: `HomeLayoutPort` answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Both stores run at once. Each scenario is a list of port calls. The spec
 * applies it to both adapters, then reads the same markets back with
 * `findByMarket` and compares the answers:
 *
 * - the set of keys on each row must be equal, after MongoDB's `_id` and
 *   `__v` are removed and pinned;
 * - each value must have the same type. A `Date` on both sides is equal to
 *   the millisecond; a string is equal to the character; `modules` keeps its
 *   order;
 * - each row must be a plain object.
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
      'MongoDB returns each layout with its own `_id` (ObjectId) and `__v` (number); PostgreSQL returns neither.',
    decision:
      'None for the service, which reads market, modules, updated_at and updated_by. The port already promises a plain row; the Mongo adapter still returns the lean document, as it did before this Part.',
  },
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB; PostgreSQL text refuses it and the write throws.',
    decision:
      'None while the service writes module ids from the closed catalog and an admin id. Decide whether the port must refuse it on both stores if a later caller can send one.',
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
  console.warn(`[home-layout parity spec] skipped: ${reason}`);
}

const TABLE = 'market_home_layout';
const T0 = new Date('2026-11-01T01:02:03.004Z');
const T1 = new Date('2026-11-02T05:06:07.008Z');

const ORDER = [
  { id: 'quest_promo', state: 'live' },
  { id: 'hero_banners', state: 'live' },
  { id: 'categories', state: 'hidden' },
  { id: 'top_brands', state: 'live' },
  { id: 'landing_rails', state: 'live' },
];

function layout(overrides: Partial<HomeLayoutRecord> = {}): HomeLayoutRecord {
  return {
    market: 'TH',
    modules: ORDER.map((row) => ({ ...row })),
    updated_at: T0,
    updated_by: 'parity-admin',
    ...overrides,
  };
}

const MARKETS = ['TH', 'th', 'VN', 'THX', 'SG'] as const;

type Scenario = {
  name: string;
  run: (port: HomeLayoutPort) => Promise<void>;
};

const SCENARIOS: Scenario[] = [
  { name: 'an empty store', run: async () => undefined },
  {
    name: 'one layout, the module order kept',
    run: async (port) => {
      await port.replace(layout());
    },
  },
  {
    name: 'a second replace overwrites every field and reorders the modules',
    run: async (port) => {
      await port.replace(layout());
      await port.replace(
        layout({
          modules: [...ORDER]
            .reverse()
            .map((row) => ({ ...row, state: 'hidden' })),
          updated_at: T1,
          updated_by: 'parity-admin-2',
        }),
      );
    },
  },
  {
    name: 'two markets stay distinct, and the other case is absent',
    run: async (port) => {
      await port.replace(layout());
      await port.replace(
        layout({
          market: 'VN',
          modules: ORDER.slice(0, 2),
          updated_by: 'parity-vn',
        }),
      );
    },
  },
  {
    name: 'a longer market stored first is not the exact market',
    run: async (port) => {
      await port.replace(
        layout({
          market: 'THX',
          modules: [{ id: 'quest_promo', state: 'hidden' }],
          updated_by: 'decoy',
        }),
      );
      await port.replace(
        layout({
          modules: [{ id: 'quest_promo', state: 'live' }],
          updated_at: T1,
          updated_by: 'wanted',
        }),
      );
    },
  },
  {
    name: 'an empty module list is a stored layout',
    run: async (port) => {
      await port.replace(layout({ modules: [], updated_by: 'empty' }));
    },
  },
  {
    name: 'a non-ASCII editor id round-trips',
    run: async (port) => {
      await port.replace(
        layout({ updated_by: '\u0e1c\u0e39\u0e49\u0e14\u0e39\u0e41\u0e25-1' }),
      );
    },
  },
];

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

function withoutMongoStoreFields(
  row: StoredHomeLayout | null,
): StoredHomeLayout | null {
  if (row === null) return null;
  const { _id, __v, ...rest } = row as Record<string, unknown>;
  expect(_id).toBeInstanceOf(mongoose.Types.ObjectId);
  expect(typeof __v).toBe('number');
  return rest as StoredHomeLayout;
}

describeBoth('HomeLayoutPort parity: MongoDB and PostgreSQL (#6410)', () => {
  jest.setTimeout(120_000);
  const database = `parity_home_layout_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let entries: Model<HomeLayoutDocument>;
  let server: TestPostgres;
  let schema: string;
  let pool: ReturnType<TestPostgres['newPool']>;
  let prisma: SpecPrismaClient;
  let mongoPort: HomeLayoutPort;
  let postgresPort: HomeLayoutPort;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(mongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    entries = connection.model(
      HomeLayoutEntry.name,
      HomeLayoutEntrySchema,
    ) as never;
    await entries.createCollection();
    await entries.createIndexes();
    mongoPort = new MongoHomeLayoutAdapter(entries);

    server = await startTestPostgres();
    schema = await server.createSchema('parity');
    pool = server.newPool(4);
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0008_market_home_layout.sql', schema);
    postgresPort = new PostgresHomeLayoutAdapter(prisma, schema);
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

  async function readAll(port: HomeLayoutPort) {
    const out: Record<string, StoredHomeLayout | null> = {};
    for (const market of MARKETS) {
      out[market] = await port.findByMarket(market);
    }
    return out;
  }

  async function both(run: Scenario['run']) {
    await run(mongoPort);
    await run(postgresPort);
    return {
      mongo: await readAll(mongoPort),
      postgres: await readAll(postgresPort),
    };
  }

  it('has the scenarios the Part asks for', () => {
    expect(SCENARIOS).toHaveLength(7);
  });

  describe('every read answers the same on both stores', () => {
    it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
      '%s',
      async (_name, scenario) => {
        const { mongo, postgres } = await both(scenario.run);
        for (const market of MARKETS) {
          expect(describeValue(postgres[market])).toEqual(
            describeValue(withoutMongoStoreFields(mongo[market])),
          );
          if (postgres[market] !== null) {
            expect(Object.keys(postgres[market] as object)).not.toContain(
              '_id',
            );
            expect(Object.keys(postgres[market] as object)).not.toContain(
              '__v',
            );
          }
        }
      },
    );
  });

  describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
    it('lists the differences with a reason and a decision each', () => {
      expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
        'mongo-store-fields',
        'nul-character',
      ]);
      for (const difference of KNOWN_DIFFERENCES) {
        expect(difference.reason).not.toBe('');
        expect(difference.decision).not.toBe('');
      }
    });

    it('mongo-store-fields: MongoDB rows carry _id and __v, PostgreSQL rows do not', async () => {
      await mongoPort.replace(layout());
      await postgresPort.replace(layout());
      const mongo = await mongoPort.findByMarket('TH');
      const postgres = await postgresPort.findByMarket('TH');
      expect(Object.keys(mongo ?? {}).sort()).toEqual(
        expect.arrayContaining(['__v', '_id', 'market', 'modules']),
      );
      expect((mongo as Record<string, unknown>)._id).toBeInstanceOf(
        mongoose.Types.ObjectId,
      );
      expect((mongo as Record<string, unknown>).__v).toBe(0);
      expect(Object.keys(postgres ?? {})).not.toContain('_id');
      expect(Object.keys(postgres ?? {})).not.toContain('__v');
      expect(Object.getPrototypeOf(postgres)).toBe(Object.prototype);
    });

    it('nul-character: MongoDB stores U+0000 in a string, PostgreSQL throws', async () => {
      const withNul = layout({ updated_by: 'a\u0000b' });
      await mongoPort.replace(withNul);
      const stored = withoutMongoStoreFields(
        await mongoPort.findByMarket('TH'),
      );
      expect(stored?.updated_by).toBe('a\u0000b');
      const failure = await postgresPort.replace(withNul).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(sqlStateOf(failure)).toBe('22021');
      await expect(postgresPort.findByMarket('TH')).resolves.toBeNull();
    });
  });
});
