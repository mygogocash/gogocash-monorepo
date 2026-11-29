import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import {
  plainDocument,
  PostgresSearchTermsAdapter,
  reviveTermDocument,
  type SearchTermsPrisma,
} from './search-terms.postgres.adapter';
import {
  describeSearchTermsPortContract,
  type TermsStore,
} from './search-terms.port.contract';

/**
 * #6417 Part 4b: the search terms port on PostgreSQL 19, running the same
 * contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips. Under
 * `GOGOCASH_TEST_PG=1` a missing server fails the file instead of skipping.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[search-terms postgres spec] skipped: ${skipReason}`);
}

const FEATURED = 'featured_search_terms';
const BLACKLIST = 'search_blacklists';

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

function tableOf(kind: TermsStore): string {
  return kind === 'featured' ? FEATURED : BLACKLIST;
}

function insertSql(schema: string, kind: TermsStore): string {
  const table = `"${schema}".${tableOf(kind)}`;
  if (kind === 'featured') {
    return `INSERT INTO ${table}
      (id, term, sort_order, created_at, updated_at, doc)
      VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::json)`;
  }
  return `INSERT INTO ${table}
    (id, term, created_at, updated_at, doc)
    VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5::json)`;
}

function timeParam(row: Row, key: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(row, key)) return null;
  const value = row[key];
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

async function insertRow(
  pool: Pool,
  schema: string,
  kind: TermsStore,
  row: Row,
): Promise<void> {
  const plain = plainDocument(row);
  const id = String(plain._id);
  const term = typeof plain.term === 'string' ? plain.term : null;
  const doc = JSON.stringify(plain);
  if (kind === 'featured') {
    const sort = typeof plain.sort_order === 'number' ? plain.sort_order : null;
    await pool.query(insertSql(schema, kind), [
      id,
      term,
      sort,
      timeParam(plain, 'createdAt'),
      timeParam(plain, 'updatedAt'),
      doc,
    ]);
    return;
  }
  await pool.query(insertSql(schema, kind), [
    id,
    term,
    timeParam(plain, 'createdAt'),
    timeParam(plain, 'updatedAt'),
    doc,
  ]);
}

async function readRows(
  pool: Pool,
  schema: string,
  kind: TermsStore,
): Promise<Row[]> {
  const result = await pool.query(
    `SELECT doc FROM "${schema}".${tableOf(kind)} ORDER BY id`,
  );
  return result.rows.map((row: { doc: unknown }) =>
    reviveTermDocument(row.doc),
  );
}

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresSearchTermsAdapter(prisma, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".${FEATURED}, "${schema}".${BLACKLIST}`,
      );
    },
    store: async (kind: TermsStore, ...rows: Row[]) => {
      for (const row of rows) await insertRow(pool, schema, kind, row);
    },
    stored: async (kind: TermsStore) => readRows(pool, schema, kind),
    brokenPort: () => new PostgresSearchTermsAdapter(prisma, brokenSchema),
  };
}

describePostgres('PostgresSearchTermsAdapter on PostgreSQL (#6417)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let prisma: SpecPrismaClient;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0017_search_terms.sql', schema);
    // A view every read of which fails, and which takes no write.
    for (const table of [FEATURED, BLACKLIST]) {
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${table} AS
         SELECT (1/0)::text AS id, NULL::text AS term,
           NULL::double precision AS sort_order,
           NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at,
           NULL::json AS doc`,
      );
    }
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  describeSearchTermsPortContract('PostgreSQL', () =>
    harness(prisma, pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as SpecPrismaClient;
    expect(() => new PostgresSearchTermsAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  it('keeps a primary key only on featured terms, and a case-sensitive unique term on the blacklist', async () => {
    const result = await pool.query(
      `SELECT t.relname AS table, c.conname, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = $1 AND t.relname = ANY($2::text[])
         AND c.contype IN ('p', 'u')
       ORDER BY t.relname, c.contype, c.conname`,
      [schema, [FEATURED, BLACKLIST]],
    );
    expect(result.rows).toEqual([
      {
        table: FEATURED,
        conname: 'featured_search_terms_pkey',
        definition: 'PRIMARY KEY (id)',
      },
      {
        table: BLACKLIST,
        conname: 'search_blacklists_pkey',
        definition: 'PRIMARY KEY (id)',
      },
      {
        table: BLACKLIST,
        conname: 'uniq_search_blacklists_term',
        definition: 'UNIQUE (term)',
      },
    ]);
  });

  describe('a row deleted between the read and the write', () => {
    const id = '6425a1000000000000000002';

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".${FEATURED}, "${schema}".${BLACKLIST}`,
      );
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId(id),
        term: 'synthetic term 2',
        sort_order: 2,
        is_active: true,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
        updatedAt: new Date('2026-11-02T00:00:00.000Z'),
        __v: 0,
      });
    });

    it('answers null and leaves nothing when the row is gone before the update', async () => {
      let calls = 0;
      const racing: SearchTermsPrisma = {
        $queryRaw: (async (query: unknown, ...rest: unknown[]) => {
          calls += 1;
          if (calls === 2) {
            await pool.query(
              `DELETE FROM "${schema}".${FEATURED} WHERE id = $1`,
              [id],
            );
          }
          return prisma.$queryRaw(query as never, ...(rest as never[]));
        }) as SearchTermsPrisma['$queryRaw'],
        $executeRaw: (query, ...rest) =>
          prisma.$executeRaw(query as never, ...(rest as never[])),
      };
      const port = new PostgresSearchTermsAdapter(racing, schema);
      await expect(
        port.updateFeaturedTerm(id, { sort_order: 9 }),
      ).resolves.toBeNull();
      expect(await readRows(pool, schema, 'featured')).toEqual([]);
    });
  });

  describe('a later statement of one method fails', () => {
    const id = '6425a1000000000000000001';

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".${FEATURED}, "${schema}".${BLACKLIST}`,
      );
    });

    function failOnCall(n: number): SearchTermsPrisma {
      let calls = 0;
      return {
        $queryRaw: (async (query: unknown, ...rest: unknown[]) => {
          calls += 1;
          if (calls === n) throw new Error('store down');
          return prisma.$queryRaw(query as never, ...(rest as never[]));
        }) as SearchTermsPrisma['$queryRaw'],
        $executeRaw: (async (query: unknown, ...rest: unknown[]) => {
          calls += 1;
          if (calls === n) throw new Error('store down');
          return prisma.$executeRaw(query as never, ...(rest as never[]));
        }) as SearchTermsPrisma['$executeRaw'],
      };
    }

    it('updateFeaturedTerm throws when the write fails after the read, and the row stays', async () => {
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId(id),
        term: 'synthetic term 1',
        sort_order: 1,
        is_active: true,
        __v: 0,
      });
      const before = await readRows(pool, schema, 'featured');
      const port = new PostgresSearchTermsAdapter(failOnCall(2), schema);
      await expect(
        port.updateFeaturedTerm(id, { sort_order: 4 }),
      ).rejects.toThrow('store down');
      expect(await readRows(pool, schema, 'featured')).toEqual(before);
    });

    it('importBlacklist throws when the insert fails after the read, and answers no counts', async () => {
      const port = new PostgresSearchTermsAdapter(failOnCall(2), schema);
      await expect(
        port.importBlacklist(['synthetic fresh'], 'bulk import'),
      ).rejects.toThrow('store down');
      expect(await readRows(pool, schema, 'blacklist')).toEqual([]);
    });

    it('importBlacklist throws when the touch fails after the read, and the stored row stays', async () => {
      await insertRow(pool, schema, 'blacklist', {
        _id: new Types.ObjectId('6425b2000000000000000001'),
        term: 'synthetic spam',
        reason: 'kept',
        createdAt: new Date('2026-04-01T00:00:00.000Z'),
        updatedAt: new Date('2026-04-01T00:00:00.000Z'),
        __v: 0,
      });
      const before = await readRows(pool, schema, 'blacklist');
      const port = new PostgresSearchTermsAdapter(failOnCall(2), schema);
      await expect(
        port.importBlacklist(['synthetic spam'], 'bulk import'),
      ).rejects.toThrow('store down');
      expect(await readRows(pool, schema, 'blacklist')).toEqual(before);
    });

    it('reorderFeaturedTerms throws when a later id fails, and does not answer', async () => {
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId(id),
        term: 'synthetic term 1',
        sort_order: 4,
        is_active: true,
        __v: 0,
      });
      const second = '6425a1000000000000000002';
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId(second),
        term: 'synthetic term 2',
        sort_order: 5,
        is_active: true,
        __v: 0,
      });
      const port = new PostgresSearchTermsAdapter(failOnCall(2), schema);
      await expect(port.reorderFeaturedTerms([id, second])).rejects.toThrow(
        'store down',
      );
    });
  });

  describe('the sort columns stay equal to doc', () => {
    const port = () => new PostgresSearchTermsAdapter(prisma, schema);

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".${FEATURED}, "${schema}".${BLACKLIST}`,
      );
    });

    async function expectNoDrift(kind: TermsStore): Promise<void> {
      const sort =
        kind === 'featured'
          ? `, sort_order IS DISTINCT FROM (doc->>'sort_order')::double precision AS sort_drift`
          : '';
      const result = await pool.query(
        `SELECT id,
                term IS DISTINCT FROM (doc->>'term') AS term_drift,
                created_at IS DISTINCT FROM (doc->>'createdAt')::timestamptz AS created_drift,
                updated_at IS DISTINCT FROM (doc->>'updatedAt')::timestamptz AS updated_drift
                ${sort}
         FROM "${schema}".${tableOf(kind)}`,
      );
      expect(result.rows.length).toBeGreaterThan(0);
      for (const row of result.rows as Array<Record<string, boolean>>) {
        expect(row.term_drift).toBe(false);
        expect(row.created_drift).toBe(false);
        expect(row.updated_drift).toBe(false);
        if (kind === 'featured') expect(row.sort_drift).toBe(false);
      }
    }

    it('lists featured terms in the order a reorder wrote', async () => {
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId('6425a1000000000000000001'),
        term: 'synthetic a',
        sort_order: 5,
        is_active: true,
        __v: 0,
      });
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId('6425a1000000000000000002'),
        term: 'synthetic b',
        sort_order: 1,
        is_active: true,
        __v: 0,
      });
      await port().reorderFeaturedTerms([
        '6425a1000000000000000002',
        '6425a1000000000000000001',
      ]);
      const listed = await port().listFeaturedTerms();
      expect(listed.map((row) => row.term)).toEqual([
        'synthetic b',
        'synthetic a',
      ]);
      await expectNoDrift('featured');
    });

    it('lists an updated sort_order of 30 last', async () => {
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId('6425a1000000000000000001'),
        term: 'synthetic a',
        sort_order: 1,
        is_active: true,
        __v: 0,
      });
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId('6425a1000000000000000002'),
        term: 'synthetic b',
        sort_order: 2,
        is_active: true,
        __v: 0,
      });
      await port().updateFeaturedTerm('6425a1000000000000000001', {
        sort_order: 30,
      });
      const listed = await port().listFeaturedTerms();
      expect(listed.map((row) => row.term)).toEqual([
        'synthetic b',
        'synthetic a',
      ]);
      await expectNoDrift('featured');
    });

    it('lists a new featured term between sort_order 1 and 5', async () => {
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId('6425a1000000000000000001'),
        term: 'synthetic low',
        sort_order: 1,
        is_active: true,
        __v: 0,
      });
      await insertRow(pool, schema, 'featured', {
        _id: new Types.ObjectId('6425a1000000000000000002'),
        term: 'synthetic high',
        sort_order: 5,
        is_active: true,
        __v: 0,
      });
      await port().addFeaturedTerm({ term: 'synthetic mid', sort_order: 3 });
      const listed = await port().listFeaturedTerms();
      expect(listed.map((row) => row.term)).toEqual([
        'synthetic low',
        'synthetic mid',
        'synthetic high',
      ]);
      await expectNoDrift('featured');
    });

    it('lists a new blacklist entry before an older one', async () => {
      await insertRow(pool, schema, 'blacklist', {
        _id: new Types.ObjectId('6425b2000000000000000001'),
        term: 'synthetic older',
        reason: 'old',
        createdAt: new Date('2026-04-01T00:00:00.000Z'),
        updatedAt: new Date('2026-04-01T00:00:00.000Z'),
        __v: 0,
      });
      await port().addBlacklistEntry({ term: 'synthetic newer' });
      const listed = await port().listBlacklist();
      expect(listed.map((row) => row.term)).toEqual([
        'synthetic newer',
        'synthetic older',
      ]);
      await expectNoDrift('blacklist');
    });

    it('keeps the columns equal to doc after an import inserts one word and touches another', async () => {
      await insertRow(pool, schema, 'blacklist', {
        _id: new Types.ObjectId('6425b2000000000000000001'),
        term: 'synthetic listed',
        reason: 'kept',
        createdAt: new Date('2026-04-01T00:00:00.000Z'),
        updatedAt: new Date('2026-04-01T00:00:00.000Z'),
        __v: 0,
      });
      await port().importBlacklist(
        ['synthetic listed', 'synthetic fresh'],
        'bulk import',
      );
      await expectNoDrift('blacklist');
    });

    it('allows more than one blacklist row whose term is null', async () => {
      const doc = (n: string) => JSON.stringify({ _id: n });
      await pool.query(
        `INSERT INTO "${schema}".${BLACKLIST} (id, term, doc) VALUES ($1, NULL, $2::json), ($3, NULL, $4::json)`,
        [
          '6425b2000000000000000001',
          doc('6425b2000000000000000001'),
          '6425b2000000000000000002',
          doc('6425b2000000000000000002'),
        ],
      );
      const result = await pool.query(
        `SELECT count(*)::text AS count FROM "${schema}".${BLACKLIST} WHERE term IS NULL`,
      );
      expect(result.rows[0].count).toBe('2');
    });
  });
});
