import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgRaw, pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSiweNoncePortContract,
  type SiweNonceContractHarness,
} from './siwe-nonce.port.contract';
import { PostgresSiweNonceAdapter } from './siwe-nonce.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[siwe-nonce postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function createBrokenPool(): Pool {
  const err = Object.assign(new Error('postgres connection refused'), {
    code: 'ECONNREFUSED',
  });
  const reject = () => Promise.reject(err);
  return {
    query: reject,
    connect: reject,
  } as unknown as Pool;
}

describePostgres('PostgresSiweNonceAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresSiweNonceAdapter;
  let broken: PostgresSiweNonceAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('siwenonce');
    brokenSchema = await server.createSchema('siwebroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".siwe_nonces AS
       SELECT
         NULL::text AS id,
         NULL::text AS nonce,
         NULL::text AS address,
         NULL::text AS user_id,
         NULL::text AS purpose,
         NULL::timestamptz AS created_at,
         NULL::timestamptz AS updated_at
       WHERE (1 / 0) = 0`,
    );
    adapter = new PostgresSiweNonceAdapter(pool, schema);
    broken = new PostgresSiweNonceAdapter(createBrokenPool(), brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresSiweNonceAdapter,
  ): SiweNonceContractHarness => {
    const table = () => pgTable('siwe_nonces', schema);
    return {
      duplicateErrorMatch: { code: '23505' },
      storeErrorMatch: { code: 'ECONNREFUSED' },
      supportsMissingFieldVsNull: false,
      supportsTextUserId: false,
      port: () => getAdapter(),
      brokenPort: () => broken,
      reset: async () => {
        await getPool().query(`TRUNCATE TABLE "${schema}".siwe_nonces`);
      },
      seed: async (rows) => {
        for (const row of rows) {
          const userId =
            row.user_id instanceof Types.ObjectId
              ? row.user_id.toHexString()
              : typeof row.user_id === 'string'
                ? row.user_id
                : null;
          const purpose = typeof row.purpose === 'string' ? row.purpose : null;
          const createdAt =
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
          await getPool().query(
            pgSql`INSERT INTO ${table()} (
                id, nonce, address, user_id, purpose, created_at, updated_at
              ) VALUES (
                ${row._id.toHexString()},
                ${row.nonce},
                ${row.address},
                ${userId},
                ${purpose},
                ${createdAt}::timestamptz,
                now()
              )`.compile(),
          );
        }
      },
      stored: async () => {
        const result = await getPool().query<{
          id: string;
          nonce: string;
          address: string;
          user_id: string | null;
          purpose: string | null;
          created_at: string | null;
        }>(
          pgSql`SELECT
              id,
              nonce,
              address,
              user_id,
              purpose,
              ${pgRaw(`to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at`)}
            FROM ${table()}
            ORDER BY id COLLATE "C" ASC`.compile(),
        );
        return result.rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          nonce: row.nonce,
          address: row.address,
          ...(row.user_id !== null
            ? { user_id: new Types.ObjectId(row.user_id) }
            : {}),
          ...(row.purpose !== null ? { purpose: row.purpose } : {}),
          ...(row.created_at !== null
            ? { createdAt: new Date(row.created_at) }
            : {}),
        }));
      },
    };
  };

  describeSiweNoncePortContract(
    'PostgresSiweNonceAdapter',
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresSiweNonceAdapter;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      tzPool = server.newPool(4);
      tzAdapter = new PostgresSiweNonceAdapter(tzPool, schema);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      if (database) {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeSiweNoncePortContract(
      `PostgresSiweNonceAdapter (${ZONE})`,
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('broken view raises instead of returning false on spend', async () => {
    const viewAdapter = new PostgresSiweNonceAdapter(pool, brokenSchema);
    await expect(
      viewAdapter.spendSignIn({
        nonce: 'f'.repeat(32),
        address: '0x' + '1a'.repeat(20),
        notBefore: new Date('2099-01-01T00:00:00.000Z'),
      }),
    ).rejects.toThrow();
  });
});
