import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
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

import {
  SearchBlacklist,
  SearchBlacklistSchema,
} from './schemas/blacklist.schema';
import {
  FeaturedSearchTerm,
  FeaturedSearchTermSchema,
} from './schemas/featured-term.schema';
import { MongoSearchTermsAdapter } from './search-terms.mongo.adapter';
import { PostgresSearchTermsAdapter } from './search-terms.postgres.adapter';
import type {
  BlacklistRow,
  FeaturedTermRow,
  SearchTermsPort,
} from './search-terms.port';

/**
 * #6417 Part 4b: `SearchTermsPort` answers the same on MongoDB and on
 * PostgreSQL. Each scenario asserts the expected rows on both stores.
 *
 * A generated `_id` is minted by the store, so a row the port creates is
 * compared without `_id`. A row this spec stores itself keeps its id.
 * Timestamps are compared as ISO text. The command's `TZ` is the zone
 * (`TZ=Asia/Bangkok` and `TZ=UTC`); this file does not set `process.env.TZ`.
 */

interface KnownDifference {
  id: string;
  reason: string;
  serviceCanSend: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'generated-id',
    reason:
      'A row the port creates gets a new id from that store. MongoDB uses an ObjectId counter. An import on PostgreSQL mints an ObjectId-shaped id (seconds, then 8 random bytes) and does not move that counter, so the audit row that follows still gets the id the recording expects. The two ids differ.',
    serviceCanSend:
      'The service reads the id the port returns. It does not choose it.',
  },
  {
    id: 'nul-in-text',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB. The PostgreSQL adapter refuses it before the write, so the route answers 500.',
    serviceCanSend:
      'Yes. The route checks that term is a string and does not strip U+0000.',
  },
  {
    id: 'many-null-terms',
    reason:
      "UNIQUE (term) allows many NULL terms. MongoDB's unique index allows one missing or null term.",
    serviceCanSend:
      'No missing term. addBlacklistEntry refuses one. importBlacklist turns a number, boolean or bigint into text and throws on an object or an array. A legacy row can still omit term, and then several SQL NULLs are allowed.',
  },
];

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
  console.warn(`[search-terms parity spec] skipped: ${reason}`);
}

const JUNE = new Date('2026-06-01T00:00:00.000Z');
const MAY = new Date('2026-05-01T00:00:00.000Z');
const DAY = new Date('2026-04-01T00:00:00.000Z');

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

function id(prefix: string, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `${prefix}${String(n).padStart(24 - prefix.length, '0')}`,
  );
}

function iso(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : value;
}

/** The row parity compares. `dropId` is for a row the port itself created. */
function canonical(row: Row, dropId = false): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (dropId && key === '_id') continue;
    out[key] = iso(value);
  }
  return out;
}

function byTerm(rows: Row[], dropId = false): Row[] {
  return [...rows]
    .map((row) => canonical(row, dropId))
    .sort((a, b) => String(a.term).localeCompare(String(b.term)));
}

describeBoth('SearchTermsPort parity, MongoDB and PostgreSQL (#6417)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let prisma: SpecPrismaClient;
  let schema: string;
  let connection: Connection;
  let featured: Model<FeaturedSearchTerm>;
  let blacklist: Model<SearchBlacklist>;
  let mongo: SearchTermsPort;
  let postgres: SearchTermsPort;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('parity');
    pool = server.newPool();
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0017_search_terms.sql', schema);
    postgres = new PostgresSearchTermsAdapter(prisma, schema);
    const database = `data_access_search_terms_parity_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(mongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    featured = connection.model(
      FeaturedSearchTerm.name,
      FeaturedSearchTermSchema,
    );
    blacklist = connection.model(SearchBlacklist.name, SearchBlacklistSchema);
    await featured.createCollection();
    await featured.createIndexes();
    await blacklist.createCollection();
    await blacklist.createIndexes();
    mongo = new MongoSearchTermsAdapter(featured, blacklist);
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE "${schema}".featured_search_terms, "${schema}".search_blacklists`,
    );
    await featured.deleteMany({});
    await blacklist.deleteMany({});
  });

  async function seedFeatured(...rows: Row[]): Promise<void> {
    if (rows.length > 0) await featured.collection.insertMany(rows);
    for (const row of rows) {
      const plain: Row = { ...row, _id: String(row._id) };
      await pool.query(
        `INSERT INTO "${schema}".featured_search_terms
           (id, term, sort_order, created_at, updated_at, doc)
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::json)`,
        [
          plain._id,
          plain.term ?? null,
          typeof plain.sort_order === 'number' ? plain.sort_order : null,
          plain.createdAt instanceof Date
            ? plain.createdAt.toISOString()
            : null,
          plain.updatedAt instanceof Date
            ? plain.updatedAt.toISOString()
            : null,
          JSON.stringify({
            ...plain,
            createdAt:
              plain.createdAt instanceof Date
                ? plain.createdAt.toISOString()
                : plain.createdAt,
            updatedAt:
              plain.updatedAt instanceof Date
                ? plain.updatedAt.toISOString()
                : plain.updatedAt,
          }),
        ],
      );
    }
  }

  async function seedBlacklist(...rows: Row[]): Promise<void> {
    if (rows.length > 0) await blacklist.collection.insertMany(rows);
    for (const row of rows) {
      const plain: Row = {
        ...row,
        _id: (row._id as Types.ObjectId).toHexString(),
      };
      await pool.query(
        `INSERT INTO "${schema}".search_blacklists
           (id, term, created_at, updated_at, doc)
         VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5::json)`,
        [
          plain._id,
          plain.term ?? null,
          plain.createdAt instanceof Date
            ? plain.createdAt.toISOString()
            : null,
          plain.updatedAt instanceof Date
            ? plain.updatedAt.toISOString()
            : null,
          JSON.stringify({
            ...plain,
            createdAt:
              plain.createdAt instanceof Date
                ? plain.createdAt.toISOString()
                : plain.createdAt,
            updatedAt:
              plain.updatedAt instanceof Date
                ? plain.updatedAt.toISOString()
                : plain.updatedAt,
          }),
        ],
      );
    }
  }

  async function bothFeatured(): Promise<
    [FeaturedTermRow[], FeaturedTermRow[]]
  > {
    return [
      await mongo.listFeaturedTerms(),
      await postgres.listFeaturedTerms(),
    ];
  }

  async function bothBlacklist(): Promise<[BlacklistRow[], BlacklistRow[]]> {
    return [await mongo.listBlacklist(), await postgres.listBlacklist()];
  }

  it('lists nothing on an empty store, on both sides', async () => {
    const [mongoTerms, pgTerms] = await bothFeatured();
    const [mongoWords, pgWords] = await bothBlacklist();
    expect(mongoTerms).toEqual([]);
    expect(pgTerms).toEqual([]);
    expect(mongoWords).toEqual([]);
    expect(pgWords).toEqual([]);
    expect(await featured.countDocuments()).toBe(0);
    expect(
      Number(
        (
          await pool.query(
            `SELECT count(*)::text AS count FROM "${schema}".featured_search_terms`,
          )
        ).rows[0].count,
      ),
    ).toBe(0);
  });

  const SAME_NOW = new Date('2026-07-01T00:00:00.000Z');

  function holdClock(run: () => Promise<void>): Promise<void> {
    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'setInterval',
        'setTimeout',
        'clearTimeout',
        'clearInterval',
      ],
      now: SAME_NOW,
    });
    return run().finally(() => {
      jest.useRealTimers();
    });
  }

  it('keeps a decoy term, a lower-case twin and a longer prefix when one id is updated', async () => {
    await holdClock(async () => {
      const decoy = id('ab11', 1);
      const twin = id('ab11', 2);
      const prefix = id('ab11', 3);
      const target = id('ab11', 4);
      await seedFeatured(
        {
          _id: decoy,
          term: 'Synthetic',
          sort_order: 3,
          is_active: true,
          createdAt: DAY,
          updatedAt: DAY,
          __v: 0,
        },
        {
          _id: twin,
          term: 'synthetic',
          sort_order: 4,
          is_active: false,
          createdAt: DAY,
          updatedAt: DAY,
          __v: 0,
        },
        {
          _id: prefix,
          term: 'synthetic extra',
          sort_order: 5,
          is_active: true,
          createdAt: DAY,
          updatedAt: DAY,
          __v: 0,
        },
        {
          _id: target,
          term: 'synthetic target',
          sort_order: 1,
          is_active: true,
          createdAt: DAY,
          updatedAt: JUNE,
          __v: 0,
        },
      );

      const mongoUpdated = await mongo.updateFeaturedTerm(
        target.toHexString(),
        {
          term: 'synthetic renamed',
        },
      );
      const pgUpdated = await postgres.updateFeaturedTerm(
        target.toHexString(),
        {
          term: 'synthetic renamed',
        },
      );
      expect(mongoUpdated?.term).toBe('synthetic renamed');
      expect(pgUpdated?.term).toBe('synthetic renamed');
      expect(canonical(mongoUpdated as Row)).toEqual(
        canonical(pgUpdated as Row),
      );

      const [mongoTerms, pgTerms] = await bothFeatured();
      expect(mongoTerms).toHaveLength(4);
      expect(pgTerms).toHaveLength(4);
      const untouched = ['Synthetic', 'synthetic', 'synthetic extra'];
      for (const term of untouched) {
        expect(mongoTerms.find((row) => row.term === term)?.sort_order).toBe(
          term === 'Synthetic' ? 3 : term === 'synthetic' ? 4 : 5,
        );
        expect(pgTerms.find((row) => row.term === term)?.updatedAt).toEqual(
          DAY,
        );
      }
      expect(byTerm(mongoTerms)).toEqual(byTerm(pgTerms));
    });
  });

  it('imports the exact blacklist spelling and leaves the other case and the longer word', async () => {
    await holdClock(async () => {
      await seedBlacklist(
        {
          _id: id('bb11', 1),
          term: 'synthetic casino',
          reason: 'kept',
          createdAt: DAY,
          updatedAt: DAY,
          __v: 0,
        },
        {
          _id: id('bb11', 2),
          term: 'Synthetic Casino',
          reason: 'other case',
          createdAt: JUNE,
          updatedAt: JUNE,
          __v: 0,
        },
        {
          _id: id('bb11', 3),
          term: 'synthetic casino extra',
          reason: 'longer',
          createdAt: DAY,
          updatedAt: DAY,
          __v: 0,
        },
      );

      const mongoResult = await mongo.importBlacklist(
        ['synthetic casino'],
        'bulk import',
      );
      const pgResult = await postgres.importBlacklist(
        ['synthetic casino'],
        'bulk import',
      );
      expect(mongoResult).toEqual({ inserted: 0, touched: 1 });
      expect(pgResult).toEqual({ inserted: 0, touched: 1 });

      const [mongoWords, pgWords] = await bothBlacklist();
      expect(mongoWords).toHaveLength(3);
      expect(pgWords).toHaveLength(3);
      expect(
        mongoWords.find((row) => row.term === 'Synthetic Casino')?.reason,
      ).toBe('other case');
      expect(
        pgWords.find((row) => row.term === 'synthetic casino extra')?.reason,
      ).toBe('longer');
      expect(
        mongoWords.find((row) => row.term === 'synthetic casino')?.reason,
      ).toBe('kept');
      expect(byTerm(mongoWords)).toEqual(byTerm(pgWords));
    });
  });

  it('lets an equal instant and an earlier instant both replace the stored time', async () => {
    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'setInterval',
        'setTimeout',
        'clearTimeout',
        'clearInterval',
      ],
      now: JUNE,
    });
    try {
      await seedFeatured({
        _id: id('cc11', 1),
        term: 'synthetic clock',
        sort_order: 1,
        is_active: true,
        createdAt: DAY,
        updatedAt: JUNE,
        __v: 0,
      });
      await seedBlacklist({
        _id: id('cc22', 1),
        term: 'synthetic clock',
        reason: 'kept',
        createdAt: DAY,
        updatedAt: JUNE,
        __v: 0,
      });

      const equalMongo = await mongo.importBlacklist(
        ['synthetic clock'],
        'bulk import',
      );
      const equalPg = await postgres.importBlacklist(
        ['synthetic clock'],
        'bulk import',
      );
      expect(equalMongo).toEqual({ inserted: 0, touched: 0 });
      expect(equalPg).toEqual({ inserted: 0, touched: 0 });
      const [equalMongoWords, equalPgWords] = await bothBlacklist();
      expect(iso(equalMongoWords[0]?.updatedAt)).toBe(JUNE.toISOString());
      expect(iso(equalPgWords[0]?.updatedAt)).toBe(JUNE.toISOString());

      const equalTerm = await postgres.updateFeaturedTerm(
        id('cc11', 1).toHexString(),
        { sort_order: 4 },
      );
      const equalTermMongo = await mongo.updateFeaturedTerm(
        id('cc11', 1).toHexString(),
        { sort_order: 4 },
      );
      expect(equalTermMongo?.sort_order).toBe(4);
      expect(equalTerm?.sort_order).toBe(4);
      expect(iso(equalTerm?.updatedAt)).toBe(JUNE.toISOString());

      jest.setSystemTime(MAY);
      const earlierMongo = await mongo.importBlacklist(
        ['synthetic clock'],
        'bulk import',
      );
      const earlierPg = await postgres.importBlacklist(
        ['synthetic clock'],
        'bulk import',
      );
      expect(earlierMongo).toEqual({ inserted: 0, touched: 1 });
      expect(earlierPg).toEqual({ inserted: 0, touched: 1 });
      const [earlierMongoWords, earlierPgWords] = await bothBlacklist();
      expect(iso(earlierMongoWords[0]?.updatedAt)).toBe(MAY.toISOString());
      expect(iso(earlierPgWords[0]?.updatedAt)).toBe(MAY.toISOString());
      expect(earlierPgWords[0]?.reason).toBe('kept');

      const earlierTerm = await postgres.updateFeaturedTerm(
        id('cc11', 1).toHexString(),
        { sort_order: 5 },
      );
      const earlierTermMongo = await mongo.updateFeaturedTerm(
        id('cc11', 1).toHexString(),
        { sort_order: 5 },
      );
      expect(earlierTermMongo?.sort_order).toBe(5);
      expect(earlierTerm?.sort_order).toBe(5);
      expect(iso(earlierTerm?.updatedAt)).toBe(MAY.toISOString());
      expect(iso(earlierTermMongo?.updatedAt)).toBe(MAY.toISOString());
    } finally {
      jest.useRealTimers();
    }
  });

  it('stores a number and a boolean keyword as text, and a second number touches the same row', async () => {
    const firstMongo = await mongo.importBlacklist(
      [5] as unknown as string[],
      'bulk import',
    );
    const firstPg = await postgres.importBlacklist(
      [5] as unknown as string[],
      'bulk import',
    );
    expect(firstMongo).toEqual({ inserted: 1, touched: 0 });
    expect(firstPg).toEqual({ inserted: 1, touched: 0 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const secondMongo = await mongo.importBlacklist(
      [5] as unknown as string[],
      'bulk import',
    );
    const secondPg = await postgres.importBlacklist(
      [5] as unknown as string[],
      'bulk import',
    );
    expect(secondMongo).toEqual({ inserted: 0, touched: 1 });
    expect(secondPg).toEqual({ inserted: 0, touched: 1 });
    const [mongoWords, pgWords] = await bothBlacklist();
    expect(mongoWords.map((row) => row.term)).toEqual(['5']);
    expect(pgWords.map((row) => row.term)).toEqual(['5']);
    expect(mongoWords.map((row) => typeof row.term)).toEqual(['string']);
    expect(pgWords.map((row) => typeof row.term)).toEqual(['string']);
    const column = await pool.query<{ term: string }>(
      `SELECT term FROM "${schema}".search_blacklists ORDER BY id`,
    );
    expect(column.rows.map((row) => row.term)).toEqual(['5']);

    const trueMongo = await mongo.importBlacklist(
      [true] as unknown as string[],
      'bulk import',
    );
    const truePg = await postgres.importBlacklist(
      [true] as unknown as string[],
      'bulk import',
    );
    expect(trueMongo).toEqual({ inserted: 1, touched: 0 });
    expect(truePg).toEqual({ inserted: 1, touched: 0 });
    const listed = await postgres.listBlacklist();
    expect(listed.find((row) => row.term === 'true')?.term).toBe('true');
    const trueColumn = await pool.query<{ term: string }>(
      `SELECT term FROM "${schema}".search_blacklists WHERE term = 'true'`,
    );
    expect(trueColumn.rows).toEqual([{ term: 'true' }]);
    await expect(
      postgres.importBlacklist(
        [{ a: 1 }] as unknown as string[],
        'bulk import',
      ),
    ).rejects.toThrow('Cast to string failed');
    await expect(
      mongo.importBlacklist([{ a: 1 }] as unknown as string[], 'bulk import'),
    ).rejects.toThrow();
  });

  it('reorder: an equal and an earlier instant both win', async () => {
    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'setInterval',
        'setTimeout',
        'clearTimeout',
        'clearInterval',
      ],
      now: JUNE,
    });
    try {
      const a = id('dd11', 1);
      const b = id('dd11', 2);
      await seedFeatured(
        {
          _id: a,
          term: 'synthetic a',
          sort_order: 0,
          is_active: true,
          createdAt: DAY,
          updatedAt: JUNE,
          __v: 0,
        },
        {
          _id: b,
          term: 'synthetic b',
          sort_order: 1,
          is_active: true,
          createdAt: DAY,
          updatedAt: JUNE,
          __v: 0,
        },
      );
      await mongo.reorderFeaturedTerms([b.toHexString(), a.toHexString()]);
      await postgres.reorderFeaturedTerms([b.toHexString(), a.toHexString()]);
      const [equalMongo, equalPg] = await bothFeatured();
      expect(equalMongo.map((row) => row.term)).toEqual([
        'synthetic b',
        'synthetic a',
      ]);
      expect(equalPg.map((row) => row.term)).toEqual([
        'synthetic b',
        'synthetic a',
      ]);
      expect(iso(equalMongo[0]?.updatedAt)).toBe(JUNE.toISOString());
      expect(iso(equalPg[0]?.updatedAt)).toBe(JUNE.toISOString());

      jest.setSystemTime(MAY);
      await mongo.reorderFeaturedTerms([a.toHexString(), b.toHexString()]);
      await postgres.reorderFeaturedTerms([a.toHexString(), b.toHexString()]);
      const [earlierMongo, earlierPg] = await bothFeatured();
      expect(earlierMongo.map((row) => row.term)).toEqual([
        'synthetic a',
        'synthetic b',
      ]);
      expect(earlierPg.map((row) => row.term)).toEqual([
        'synthetic a',
        'synthetic b',
      ]);
      expect(iso(earlierMongo[0]?.updatedAt)).toBe(MAY.toISOString());
      expect(iso(earlierPg[0]?.updatedAt)).toBe(MAY.toISOString());
    } finally {
      jest.useRealTimers();
    }
  });

  it('touches the exact blacklist word when a longer word has the lower id', async () => {
    await seedBlacklist(
      {
        _id: id('ee11', 1),
        term: 'synthetic casino extra',
        reason: 'longer',
        createdAt: DAY,
        updatedAt: DAY,
        __v: 0,
      },
      {
        _id: id('ee11', 2),
        term: 'synthetic casino',
        reason: 'exact',
        createdAt: DAY,
        updatedAt: DAY,
        __v: 0,
      },
    );
    const mongoResult = await mongo.importBlacklist(
      ['synthetic casino'],
      'bulk import',
    );
    const pgResult = await postgres.importBlacklist(
      ['synthetic casino'],
      'bulk import',
    );
    expect(mongoResult).toEqual({ inserted: 0, touched: 1 });
    expect(pgResult).toEqual({ inserted: 0, touched: 1 });
    const [mongoWords, pgWords] = await bothBlacklist();
    expect(
      mongoWords.find((row) => row.term === 'synthetic casino extra')?.reason,
    ).toBe('longer');
    expect(
      pgWords.find((row) => row.term === 'synthetic casino extra')?.updatedAt,
    ).toEqual(DAY);
    expect(
      mongoWords.find((row) => row.term === 'synthetic casino')?.reason,
    ).toBe('exact');
    expect(pgWords.find((row) => row.term === 'synthetic casino')?.reason).toBe(
      'exact',
    );
    expect(
      mongoWords.find((row) => row.term === 'synthetic casino')?.updatedAt,
    ).not.toEqual(DAY);
    expect(
      pgWords.find((row) => row.term === 'synthetic casino')?.updatedAt,
    ).not.toEqual(DAY);
  });

  it('pins the known differences by what each store does', async () => {
    expect(KNOWN_DIFFERENCES.map((item) => item.serviceCanSend)).toEqual([
      'The service reads the id the port returns. It does not choose it.',
      'Yes. The route checks that term is a string and does not strip U+0000.',
      'No missing term. addBlacklistEntry refuses one. importBlacklist turns a number, boolean or bigint into text and throws on an object or an array. A legacy row can still omit term, and then several SQL NULLs are allowed.',
    ]);
    const mongoAdded = await mongo.addFeaturedTerm({
      term: 'synthetic minted',
    });
    const pgAdded = await postgres.addFeaturedTerm({
      term: 'synthetic minted',
    });
    expect(mongoAdded._id).toMatch(/^[0-9a-f]{24}$/);
    expect(pgAdded._id).toMatch(/^[0-9a-f]{24}$/);
    expect(mongoAdded._id).not.toBe(pgAdded._id);
    const mongoFields = canonical(mongoAdded, true);
    const pgFields = canonical(pgAdded, true);
    delete mongoFields.createdAt;
    delete pgFields.createdAt;
    delete mongoFields.updatedAt;
    delete pgFields.updatedAt;
    expect(mongoFields).toEqual(pgFields);

    await expect(
      postgres.addFeaturedTerm({ term: 'a\u0000b' }),
    ).rejects.toThrow('NUL');
    const storedNul = await mongo.addFeaturedTerm({ term: 'a\u0000b' });
    expect(storedNul.term).toBe('a\u0000b');

    const nullTerm = async (n: number) => {
      const rowId = id('ff11', n).toHexString();
      await pool.query(
        `INSERT INTO "${schema}".search_blacklists (id, term, doc)
         VALUES ($1, NULL, $2::json)`,
        [rowId, JSON.stringify({ _id: rowId, term: null })],
      );
    };
    await nullTerm(1);
    await nullTerm(2);
    const nulls = await pool.query(
      `SELECT count(*)::text AS count FROM "${schema}".search_blacklists WHERE term IS NULL`,
    );
    expect(nulls.rows[0].count).toBe('2');
  });
});
