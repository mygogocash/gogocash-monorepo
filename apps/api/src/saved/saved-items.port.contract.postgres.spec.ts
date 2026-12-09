import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { INVOLVE_SHOP_SOURCE } from 'src/involve-xtra/schemas/involve-shop.schema';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSavedItemsPortContract,
  type SavedItemsContractHarness,
} from './saved-items.port.contract';
import { PostgresSavedItemsAdapter } from './saved-items.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[saved-items postgres spec] skipped: ${skipReason}`);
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
): SavedItemsContractHarness {
  return {
    port: () => new PostgresSavedItemsAdapter(pool, schema),
    brokenSavedPort: () =>
      new PostgresSavedItemsAdapter(pool, schema, {
        savedSchema: brokenSchema,
        shopsSchema: schema,
      }),
    brokenShopPort: () =>
      new PostgresSavedItemsAdapter(pool, schema, {
        savedSchema: schema,
        shopsSchema: brokenSchema,
      }),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".saved_items, "${schema}".involve_shops
         RESTART IDENTITY`,
      );
    },
    async insertShop(shopId, source = INVOLVE_SHOP_SOURCE) {
      await pool.query(
        `INSERT INTO "${schema}".involve_shops (
           id, source, shop_id, shop_id_kind
         ) VALUES ($1, $2, $3, 'number')`,
        [new Types.ObjectId().toHexString(), source, String(shopId)],
      );
    },
    async insertSaved(doc) {
      await pool.query(
        `INSERT INTO "${schema}".saved_items (
           id, user_id, kind, ref, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $5)`,
        [
          doc.id ?? new Types.ObjectId().toHexString(),
          doc.userId,
          doc.kind,
          doc.ref,
          doc.createdAt,
        ],
      );
    },
    async countSaved(userId, kind) {
      const res = await pool.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM "${schema}".saved_items
         WHERE user_id = $1 AND kind = $2`,
        [userId, kind],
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
  for (const table of ['saved_items', 'involve_shops']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
       SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresSavedItemsAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('saveditems');
    brokenSchema = await server.createSchema('saveditemsbroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeSavedItemsPortContract('PostgreSQL 19', () =>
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

    describeSavedItemsPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
