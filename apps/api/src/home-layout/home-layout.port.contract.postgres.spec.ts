import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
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

import { PostgresHomeLayoutAdapter } from './home-layout.postgres.adapter';
import type { HomeLayoutRecord } from './home-layout.port';
import { describeHomeLayoutPortContract } from './home-layout.port.contract';

/**
 * #6410 Part 1a: the home layout's port on a PostgreSQL 19, running the same
 * contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips, as the
 * real-MongoDB specs do without a server. Under `GOGOCASH_TEST_PG=1` a
 * missing server fails the file instead of skipping.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[home-layout postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'market_home_layout';
const ZONE = 'America/New_York';

/**
 * The zone cases change the throwaway server's database TimeZone. A named
 * server is never altered, so they run on the local server only.
 */
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresHomeLayoutAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: async () => {
      const result = await pool.query(
        `SELECT market, modules, updated_at, updated_by
         FROM "${schema}".${TABLE} ORDER BY id`,
      );
      return result.rows as Array<Record<string, unknown>>;
    },
    brokenPort: () => new PostgresHomeLayoutAdapter(prisma, brokenSchema),
  };
}

describePostgres('PostgresHomeLayoutAdapter on PostgreSQL (#6410)', () => {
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
    await applyMigrationFile(pool, '0008_market_home_layout.sql', schema);
    // A view every read of which fails (division by zero) and which takes no
    // write (a view like this is not updatable).
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT 1 / 0 AS id, ''::text AS market, '[]'::jsonb AS modules,
         now() AS updated_at, ''::text AS updated_by`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  describeHomeLayoutPortContract('PostgreSQL', () =>
    harness(prisma, pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as SpecPrismaClient;
    expect(() => new PostgresHomeLayoutAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  it('keeps the layout table and its unique market constraint', async () => {
    const result = await pool.query(
      `SELECT conname, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = '${schema}' AND t.relname = '${TABLE}'
         AND c.contype = 'u'`,
    );
    expect(result.rows).toEqual([
      {
        conname: 'uniq_market_home_layout',
        definition: 'UNIQUE (market)',
      },
    ]);
  });

  describe('missing-field and scope-widening', () => {
    const port = () => new PostgresHomeLayoutAdapter(prisma, schema);

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    // Every column the adapter reads is NOT NULL. findByMarket's only
    // predicate is equality on `market`, which a row cannot lack, so there
    // is no missing-field row a `$ne` or `$exists` mutant could keep. The
    // omission of each column is refused, and the market stays unread.
    it.each(['market', 'modules', 'updated_at', 'updated_by'])(
      'refuses a row that lacks %s, and the market stays unread',
      async (column) => {
        const columns = ['market', 'modules', 'updated_at', 'updated_by'];
        const values: Record<string, string> = {
          market: `'TH'`,
          modules: `'[]'::jsonb`,
          updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
          updated_by: `'admin-1'`,
        };
        const kept = columns.filter((name) => name !== column);
        const error = await pool
          .query(
            `INSERT INTO "${schema}".${TABLE} (${kept.join(', ')})
             VALUES (${kept.map((name) => values[name]).join(', ')})`,
          )
          .then(
            () => undefined,
            (caught: unknown) => caught,
          );
        expect(sqlStateOf(error)).toBe('23502');
        await expect(port().findByMarket('TH')).resolves.toBeNull();
      },
    );

    // The decoy market is stored first. A predicate widened to a prefix
    // (`market LIKE 'TH%'`) or dropped, with `ORDER BY id` kept, returns
    // this row. The exact market does not.
    it('findByMarket(TH) returns the TH row, not the longer market stored first', async () => {
      const decoy: HomeLayoutRecord = {
        market: 'THX',
        modules: [{ id: 'quest_promo', state: 'hidden' }],
        updated_at: new Date('2026-11-01T01:02:03.004Z'),
        updated_by: 'decoy',
      };
      const wanted: HomeLayoutRecord = {
        market: 'TH',
        modules: [{ id: 'quest_promo', state: 'live' }],
        updated_at: new Date('2026-11-02T05:06:07.008Z'),
        updated_by: 'wanted',
      };
      await port().replace(decoy);
      await port().replace(wanted);
      const found = await port().findByMarket('TH');
      expect(found).toEqual(expect.objectContaining(wanted));
      await expect(port().findByMarket('th')).resolves.toBeNull();
      await expect(port().findByMarket('THX')).resolves.toEqual(
        expect.objectContaining(decoy),
      );
    });
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let zonePrisma: SpecPrismaClient;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
      zonePrisma = await prismaOnPool(server.newPool(2));
    });

    afterAll(async () => {
      await zonePrisma?.$disconnect().catch(() => undefined);
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeHomeLayoutPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePrisma, zonePool, schema, brokenSchema),
    );
  });
});
