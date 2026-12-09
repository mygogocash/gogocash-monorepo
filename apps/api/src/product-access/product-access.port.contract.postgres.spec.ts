import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeProductAccessMemberReadsContract,
  describeProductAccessPortContract,
  MEMBER_READ_MS_PER_ACCOUNT,
  type ProductAccessContractHarness,
  type ProductAccessMemberReadsHarness,
} from './product-access.port.contract';
import { PostgresProductAccessAdapter } from './product-access.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[product-access postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Expected ObjectId or 24-hex string, got ${String(value)}`);
}

function createCoreHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): ProductAccessContractHarness {
  return {
    port: () => new PostgresProductAccessAdapter(pool, schema),
    brokenPort: () => new PostgresProductAccessAdapter(pool, brokenSchema),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".product_access,
                        "${schema}".product_access_grants
         RESTART IDENTITY`,
      );
    },
    async storedAccess() {
      const res = await pool.query<{
        product: string;
        mode: string;
        updated_by: string;
      }>(
        `SELECT product, mode, updated_by
         FROM "${schema}".product_access
         ORDER BY product COLLATE "C" ASC`,
      );
      return res.rows;
    },
    async storedGrants() {
      const res = await pool.query<{
        product: string;
        user_id: string;
        granted_by: string;
        created_at: Date | null;
      }>(
        `SELECT product, user_id, granted_by, created_at
         FROM "${schema}".product_access_grants
         ORDER BY product COLLATE "C" ASC, user_id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => ({
        product: row.product,
        user_id: row.user_id,
        granted_by: row.granted_by,
        ...(row.created_at !== null ? { createdAt: row.created_at } : {}),
      }));
    },
    async seedAccess(row) {
      await pool.query(
        `INSERT INTO "${schema}".product_access (
           id, product, mode, updated_by
         ) VALUES ($1, $2, $3, $4)`,
        [
          new Types.ObjectId().toHexString(),
          row.product,
          row.mode,
          row.updatedBy,
        ],
      );
    },
    async seedGrant(row) {
      await pool.query(
        `INSERT INTO "${schema}".product_access_grants (
           id, product, user_id, granted_by, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz)`,
        [
          new Types.ObjectId().toHexString(),
          row.product,
          oidHex(row.userId),
          row.grantedBy,
          row.createdAt.toISOString(),
        ],
      );
    },
  };
}

function createMemberReadsHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  slowSchema: string,
): ProductAccessMemberReadsHarness {
  return {
    port: () => new PostgresProductAccessAdapter(pool, schema),
    brokenPort: () => new PostgresProductAccessAdapter(pool, brokenSchema),
    slowPort: () =>
      new PostgresProductAccessAdapter(pool, schema, {
        usersSchema: slowSchema,
      }),
    isTimeLimitError: (error) => sqlStateOf(error) === '57014',
    supportsBsonMixedContactTypes: false,
    async reset() {
      await pool.query(`TRUNCATE TABLE "${schema}".users CASCADE`);
    },
    async storeUser(row) {
      const id = oidHex(row._id ?? new Types.ObjectId());
      const firebaseUid =
        typeof row.id_firebase === 'string'
          ? row.id_firebase
          : `contract-${id}`;
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, email, verified_phone_e164,
           market, country, username, disabled
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          id,
          firebaseUid,
          typeof row.email === 'string' ? row.email : null,
          typeof row.verified_phone_e164 === 'string'
            ? row.verified_phone_e164
            : null,
          typeof row.market === 'string' ? row.market : null,
          typeof row.country === 'string' ? row.country : null,
          typeof row.name === 'string' ? row.name : null,
          typeof row.disabled === 'boolean' ? row.disabled : null,
        ],
      );
      return id;
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const table of ['product_access', 'product_access_grants', 'users']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
       SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

async function createSlowUsersView(
  pool: Pool,
  schema: string,
  slowSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${slowSchema}"`);
  await pool.query(
    `CREATE OR REPLACE VIEW "${slowSchema}".users AS
     SELECT u.*
     FROM "${schema}".users u
     WHERE pg_sleep(${MEMBER_READ_MS_PER_ACCOUNT / 1000} * (char_length(u.id) / char_length(u.id))) IS NOT NULL`,
  );
}

describePostgres('PostgresProductAccessAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let slowSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('prodaccess');
    brokenSchema = await server.createSchema('prodaccessbroken');
    slowSchema = await server.createSchema('prodaccessslow');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
    await createSlowUsersView(pool, schema, slowSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeProductAccessPortContract('PostgreSQL 19', () =>
    createCoreHarness(pool, schema, brokenSchema),
  );

  describeProductAccessMemberReadsContract('PostgreSQL 19', () =>
    createMemberReadsHarness(pool, schema, brokenSchema, slowSchema),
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
      zonedPool = server.newPool(4);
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

    describeProductAccessPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createCoreHarness(zonedPool, schema, brokenSchema),
    );
  });
});
