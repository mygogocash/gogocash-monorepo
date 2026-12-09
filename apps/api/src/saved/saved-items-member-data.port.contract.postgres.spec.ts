import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSavedItemsMemberDataPortContract,
  type SavedItemsMemberDataContractHarness,
} from './saved-items-member-data.port.contract';
import { PostgresSavedItemsMemberDataAdapter } from './saved-items-member-data.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[saved-items-member-data postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): SavedItemsMemberDataContractHarness {
  return {
    port: () => new PostgresSavedItemsMemberDataAdapter(pool, schema),
    brokenPort: () =>
      new PostgresSavedItemsMemberDataAdapter(pool, brokenSchema),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".saved_items RESTART IDENTITY`,
      );
    },
    async insertSaved(doc) {
      await pool.query(
        `INSERT INTO "${schema}".saved_items (
           id, user_id, kind, ref, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $5)`,
        [
          new Types.ObjectId().toHexString(),
          doc.userId,
          doc.kind,
          doc.ref,
          doc.createdAt,
        ],
      );
    },
    async countSaved(userId) {
      const res = await pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM "${schema}".saved_items WHERE user_id = $1`,
        [userId],
      );
      return Number(res.rows[0]?.count ?? 0);
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  await pool.query(
    `CREATE OR REPLACE VIEW "${brokenSchema}".saved_items AS
     SELECT * FROM "${schema}".saved_items WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres('PostgresSavedItemsMemberDataAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('savedmemberdata');
    brokenSchema = await server.createSchema('savedmemberdatabroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeSavedItemsMemberDataPortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema),
  );

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(2);
      const { rows } = await zonedPool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeSavedItemsMemberDataPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
