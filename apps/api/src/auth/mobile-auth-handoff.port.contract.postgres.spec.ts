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
  describeMobileAuthHandoffPortContract,
  type MobileAuthHandoffContractHarness,
} from './mobile-auth-handoff.port.contract';
import type { MobileAuthHandoffSession } from './mobile-auth-handoff.port';
import { PostgresMobileAuthHandoffAdapter } from './mobile-auth-handoff.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[mobile-auth-handoff postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresMobileAuthHandoffAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresMobileAuthHandoffAdapter;
  let broken: PostgresMobileAuthHandoffAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('mobilehandoff');
    brokenSchema = await server.createSchema('handoffbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".mobile_auth_handoffs AS
       SELECT
         NULL::text AS id,
         NULL::text AS code_hash,
         NULL::text AS state_hash,
         NULL::text AS code_challenge,
         NULL::text AS user_id,
         '{}'::jsonb AS session,
         NULL::timestamptz AS created_at,
         NULL::timestamptz AS updated_at
       WHERE (1 / 0) = 0`,
    );
    adapter = new PostgresMobileAuthHandoffAdapter(pool, schema);
    broken = new PostgresMobileAuthHandoffAdapter(
      createBrokenPool(),
      brokenSchema,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresMobileAuthHandoffAdapter,
  ): MobileAuthHandoffContractHarness => {
    const table = () => pgTable('mobile_auth_handoffs', schema);
    return {
      duplicateErrorMatch: { code: '23505' },
      storeErrorMatch: { code: 'ECONNREFUSED' },
      port: () => getAdapter(),
      brokenPort: () => broken,
      reset: async () => {
        await getPool().query(
          `TRUNCATE TABLE "${schema}".mobile_auth_handoffs`,
        );
      },
      seed: async (rows) => {
        for (const row of rows) {
          const createdAt =
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
          await getPool().query(
            pgSql`INSERT INTO ${table()} (
                id, code_hash, state_hash, code_challenge, user_id, session,
                created_at, updated_at
              ) VALUES (
                ${row._id.toHexString()},
                ${row.code_hash},
                ${row.state_hash},
                ${row.code_challenge},
                ${row.user_id},
                ${JSON.stringify(row.session)}::jsonb,
                ${createdAt}::timestamptz,
                now()
              )`.compile(),
          );
        }
      },
      stored: async () => {
        const result = await getPool().query<{
          id: string;
          code_hash: string;
          state_hash: string;
          code_challenge: string;
          user_id: string;
          session: MobileAuthHandoffSession;
          created_at: string | null;
        }>(
          pgSql`SELECT
              id,
              code_hash,
              state_hash,
              code_challenge,
              user_id,
              session,
              ${pgRaw(`to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at`)}
            FROM ${table()}
            ORDER BY id COLLATE "C" ASC`.compile(),
        );
        return result.rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          code_hash: row.code_hash,
          state_hash: row.state_hash,
          code_challenge: row.code_challenge,
          user_id: row.user_id,
          session: row.session,
          ...(row.created_at !== null
            ? { createdAt: new Date(row.created_at) }
            : {}),
        }));
      },
    };
  };

  describeMobileAuthHandoffPortContract(
    'PostgresMobileAuthHandoffAdapter',
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresMobileAuthHandoffAdapter;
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
      tzAdapter = new PostgresMobileAuthHandoffAdapter(tzPool, schema);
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

    describeMobileAuthHandoffPortContract(
      `PostgresMobileAuthHandoffAdapter (${ZONE})`,
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('broken view raises instead of returning null on consume', async () => {
    const viewAdapter = new PostgresMobileAuthHandoffAdapter(
      pool,
      brokenSchema,
    );
    await expect(
      viewAdapter.consume({
        codeHash: 'a'.repeat(64),
        codeChallenge: 'C'.repeat(43),
        stateHash: 'b'.repeat(64),
        notBefore: new Date('2099-01-01T00:00:00.000Z'),
      }),
    ).rejects.toThrow();
  });
});
