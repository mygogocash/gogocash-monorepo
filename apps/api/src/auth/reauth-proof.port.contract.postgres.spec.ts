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
  describeReauthProofPortContract,
  type ReauthProofContractHarness,
} from './reauth-proof.port.contract';
import { PostgresReauthProofAdapter } from './reauth-proof.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[reauth-proof postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresReauthProofAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresReauthProofAdapter;
  let broken: PostgresReauthProofAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('reauthproof');
    brokenSchema = await server.createSchema('reauthbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".reauth_proofs AS
       SELECT
         NULL::text AS id,
         NULL::text AS proof_hash,
         NULL::text AS user_id,
         NULL::text AS purpose,
         NULL::text AS method,
         NULL::text AS subject_hash,
         NULL::text AS status,
         NULL::timestamptz AS issued_at,
         NULL::timestamptz AS expires_at,
         NULL::timestamptz AS consumed_at,
         NULL::timestamptz AS created_at,
         NULL::timestamptz AS updated_at
       WHERE (1 / 0) = 0`,
    );
    adapter = new PostgresReauthProofAdapter(pool, schema);
    broken = new PostgresReauthProofAdapter(createBrokenPool(), brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresReauthProofAdapter,
  ): ReauthProofContractHarness => {
    const table = () => pgTable('reauth_proofs', schema);
    return {
      duplicateErrorMatch: { code: '23505' },
      storeErrorMatch: { code: 'ECONNREFUSED' },
      supportsMissingRequiredFields: false,
      supportsTextUserId: false,
      port: () => getAdapter(),
      brokenPort: () => broken,
      reset: async () => {
        await getPool().query(`TRUNCATE TABLE "${schema}".reauth_proofs`);
      },
      seed: async (rows) => {
        for (const row of rows) {
          const userId =
            row.user_id instanceof Types.ObjectId
              ? row.user_id.toHexString()
              : String(row.user_id);
          const issuedAt = (row.issued_at as Date).toISOString();
          const expiresAt = (row.expires_at as Date).toISOString();
          const consumedAt =
            row.consumed_at instanceof Date
              ? row.consumed_at.toISOString()
              : null;
          await getPool().query(
            pgSql`INSERT INTO ${table()} (
                id, proof_hash, user_id, purpose, method, subject_hash,
                status, issued_at, expires_at, consumed_at, created_at, updated_at
              ) VALUES (
                ${row._id.toHexString()},
                ${row.proof_hash},
                ${userId},
                ${row.purpose},
                ${row.method},
                ${row.subject_hash},
                ${row.status},
                ${issuedAt}::timestamptz,
                ${expiresAt}::timestamptz,
                ${consumedAt}::timestamptz,
                now(),
                now()
              )`.compile(),
          );
        }
      },
      stored: async () => {
        const result = await getPool().query<{
          id: string;
          proof_hash: string;
          user_id: string;
          purpose: string;
          method: string;
          subject_hash: string;
          status: string;
          issued_at: string;
          expires_at: string;
          consumed_at: string | null;
        }>(
          pgSql`SELECT
              id,
              proof_hash,
              user_id,
              purpose,
              method,
              subject_hash,
              status,
              ${pgRaw(`to_char(issued_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS issued_at`)},
              ${pgRaw(`to_char(expires_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS expires_at`)},
              ${pgRaw(`to_char(consumed_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS consumed_at`)}
            FROM ${table()}
            ORDER BY id COLLATE "C" ASC`.compile(),
        );
        return result.rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          proof_hash: row.proof_hash,
          user_id: new Types.ObjectId(row.user_id),
          purpose: row.purpose,
          method: row.method,
          subject_hash: row.subject_hash,
          status: row.status,
          issued_at: new Date(row.issued_at),
          expires_at: new Date(row.expires_at),
          ...(row.consumed_at !== null
            ? { consumed_at: new Date(row.consumed_at) }
            : {}),
        }));
      },
    };
  };

  describeReauthProofPortContract(
    'PostgresReauthProofAdapter',
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresReauthProofAdapter;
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
      tzAdapter = new PostgresReauthProofAdapter(tzPool, schema);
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

    describeReauthProofPortContract(
      `PostgresReauthProofAdapter (${ZONE})`,
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('broken view raises instead of returning null on spend', async () => {
    const viewAdapter = new PostgresReauthProofAdapter(pool, brokenSchema);
    await expect(
      viewAdapter.spend({
        proofHash: 'proof-hash-fixture',
        userId: new Types.ObjectId('639905b00000000000000001'),
        purpose: 'phone_change',
        now: new Date('2099-01-01T00:00:00.000Z'),
      }),
    ).rejects.toThrow();
  });
});
