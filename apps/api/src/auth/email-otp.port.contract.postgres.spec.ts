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
  describeEmailOtpPortContract,
  type EmailOtpContractHarness,
} from './email-otp.port.contract';
import { PostgresEmailOtpAdapter } from './email-otp.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[email-otp postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresEmailOtpAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresEmailOtpAdapter;
  let broken: PostgresEmailOtpAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('emailotp');
    brokenSchema = await server.createSchema('emailotpbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".email_otp_verifications AS
       SELECT
         NULL::text AS id,
         NULL::text AS email,
         NULL::text AS otp_hash,
         NULL::timestamptz AS expires_at,
         NULL::integer AS attempts,
         NULL::integer AS failed_total,
         NULL::timestamptz AS locked_until,
         NULL::boolean AS verified,
         NULL::timestamptz AS created_at,
         NULL::timestamptz AS updated_at
       WHERE (1 / 0) = 0`,
    );
    adapter = new PostgresEmailOtpAdapter(pool, schema);
    broken = new PostgresEmailOtpAdapter(createBrokenPool(), brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresEmailOtpAdapter,
  ): EmailOtpContractHarness => {
    const table = () => pgTable('email_otp_verifications', schema);
    return {
      storeErrorMatch: { code: 'ECONNREFUSED' },
      supportsMissingRequiredFields: false,
      port: () => getAdapter(),
      brokenPort: () => broken,
      reset: async () => {
        await getPool().query(
          `TRUNCATE TABLE "${schema}".email_otp_verifications`,
        );
      },
      seed: async (rows) => {
        for (const row of rows) {
          const expiresAt = (row.expiresAt as Date).toISOString();
          const lockedUntil =
            row.lockedUntil instanceof Date
              ? row.lockedUntil.toISOString()
              : null;
          await getPool().query(
            pgSql`INSERT INTO ${table()} (
                id, email, otp_hash, expires_at, attempts, failed_total,
                locked_until, verified, created_at, updated_at
              ) VALUES (
                ${row._id.toHexString()},
                ${row.email},
                ${row.otpHash},
                ${expiresAt}::timestamptz,
                ${row.attempts},
                ${row.failedTotal},
                ${lockedUntil}::timestamptz,
                ${row.verified},
                now(),
                now()
              )`.compile(),
          );
        }
      },
      stored: async () => {
        const result = await getPool().query<{
          id: string;
          email: string;
          otp_hash: string;
          expires_at: string;
          attempts: number;
          failed_total: number;
          locked_until: string | null;
          verified: boolean;
        }>(
          pgSql`SELECT
              id,
              email,
              otp_hash,
              ${pgRaw(`to_char(expires_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS expires_at`)},
              attempts,
              failed_total,
              ${pgRaw(`to_char(locked_until AT TIME ZONE 'UTC', ${UTC_FMT}) AS locked_until`)},
              verified
            FROM ${table()}
            ORDER BY id COLLATE "C" ASC`.compile(),
        );
        return result.rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          email: row.email,
          otpHash: row.otp_hash,
          expiresAt: new Date(row.expires_at),
          attempts: row.attempts,
          failedTotal: row.failed_total,
          lockedUntil:
            row.locked_until !== null ? new Date(row.locked_until) : null,
          verified: row.verified,
        }));
      },
    };
  };

  describeEmailOtpPortContract(
    'PostgresEmailOtpAdapter',
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresEmailOtpAdapter;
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
      tzAdapter = new PostgresEmailOtpAdapter(tzPool, schema);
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

    describeEmailOtpPortContract(
      `PostgresEmailOtpAdapter (${ZONE})`,
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('broken view raises instead of returning null on findByEmail', async () => {
    const viewAdapter = new PostgresEmailOtpAdapter(pool, brokenSchema);
    await expect(
      viewAdapter.findByEmail('member-address-fixture'),
    ).rejects.toThrow();
  });
});
