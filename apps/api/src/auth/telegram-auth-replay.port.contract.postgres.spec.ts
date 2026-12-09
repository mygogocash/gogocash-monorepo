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
  DUPLICATE_EXPIRY,
  describeTelegramAuthReplayPortContract,
  type TelegramAuthReplayContractHarness,
} from './telegram-auth-replay.port.contract';
import { PostgresTelegramAuthReplayAdapter } from './telegram-auth-replay.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[telegram-auth-replay postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresTelegramAuthReplayAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresTelegramAuthReplayAdapter;
  let broken: PostgresTelegramAuthReplayAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('tgreplay');
    brokenSchema = await server.createSchema('tgreplaybroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".telegram_auth_replays AS
       SELECT
         NULL::text AS id,
         NULL::text AS signature_digest,
         NULL::timestamptz AS expires_at,
         NULL::timestamptz AS created_at,
         NULL::timestamptz AS updated_at
       WHERE (1 / 0) = 0`,
    );
    adapter = new PostgresTelegramAuthReplayAdapter(pool, schema);
    broken = new PostgresTelegramAuthReplayAdapter(
      createBrokenPool(),
      brokenSchema,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresTelegramAuthReplayAdapter,
  ): TelegramAuthReplayContractHarness => {
    const table = () => pgTable('telegram_auth_replays', schema);
    return {
      storeErrorMatch: { code: 'ECONNREFUSED' },
      port: () => getAdapter(),
      brokenPort: () => broken,
      duplicatePort: async () => {
        await getPool().query(
          `CREATE UNIQUE INDEX dup_expiry_fence ON "${schema}".telegram_auth_replays (expires_at)`,
        );
        await getPool().query(
          pgSql`INSERT INTO ${table()} (
              id, signature_digest, expires_at, created_at, updated_at
            ) VALUES (
              ${new Types.ObjectId().toHexString()},
              ${'e'.repeat(64)},
              ${DUPLICATE_EXPIRY.toISOString()}::timestamptz,
              now(),
              now()
            )`.compile(),
        );
        return getAdapter();
      },
      reset: async () => {
        await getPool().query(
          `DROP INDEX IF EXISTS "${schema}".dup_expiry_fence`,
        );
        await getPool().query(
          `TRUNCATE TABLE "${schema}".telegram_auth_replays`,
        );
      },
      seed: async (rows) => {
        for (const row of rows) {
          const expiresAt =
            row.expires_at instanceof Date
              ? row.expires_at
              : new Date(String(row.expires_at));
          await getPool().query(
            pgSql`INSERT INTO ${table()} (
                id, signature_digest, expires_at, created_at, updated_at
              ) VALUES (
                ${row._id.toHexString()},
                ${row.signature_digest},
                ${expiresAt.toISOString()}::timestamptz,
                now(),
                now()
              )`.compile(),
          );
        }
      },
      stored: async () => {
        const result = await getPool().query<{
          id: string;
          signature_digest: string;
          expires_at: string;
        }>(
          pgSql`SELECT
              id,
              signature_digest,
              ${pgRaw(`to_char(expires_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS expires_at`)}
            FROM ${table()}
            ORDER BY id COLLATE "C" ASC`.compile(),
        );
        return result.rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          signature_digest: row.signature_digest,
          expires_at: new Date(row.expires_at),
        }));
      },
    };
  };

  describeTelegramAuthReplayPortContract(
    'PostgresTelegramAuthReplayAdapter',
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresTelegramAuthReplayAdapter;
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
      tzAdapter = new PostgresTelegramAuthReplayAdapter(tzPool, schema);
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

    describeTelegramAuthReplayPortContract(
      `PostgresTelegramAuthReplayAdapter (${ZONE})`,
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('broken view raises instead of returning first or replayed', async () => {
    const viewAdapter = new PostgresTelegramAuthReplayAdapter(
      pool,
      brokenSchema,
    );
    await expect(
      viewAdapter.redeemOnce({
        digest: 'f'.repeat(64),
        expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      }),
    ).rejects.toThrow();
  });
});
