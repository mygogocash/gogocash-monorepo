import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeDailyCheckinMemberPortContract,
  type DailyCheckinMemberContractHarness,
} from './daily-checkin-member.port.contract';
import { PostgresDailyCheckinMemberAdapter } from './daily-checkin-member.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[daily-checkin-member postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function timestamptzOrNull(value: unknown) {
  if (value === null || value === undefined) return pgSql`NULL::timestamptz`;
  const date = value instanceof Date ? value : new Date(String(value));
  return pgSql`${date.toISOString()}::timestamptz`;
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id
    WHERE (1 / 0) = 0
  `);
}

describePostgres('PostgresDailyCheckinMemberAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (
    getPool: () => Pool = () => pool,
  ): DailyCheckinMemberContractHarness => ({
    port: () => new PostgresDailyCheckinMemberAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresDailyCheckinMemberAdapter(getPool(), brokenSchema),
    reset: async () => {
      await getPool().query(`TRUNCATE "${schema}".users CASCADE`);
    },
    storeMember: async (row) => {
      const id = hexId(row._id);
      const exec = toPgExecutor(getPool());
      const usersTable = pgTable('users', schema);
      await exec.execute(pgSql`
          INSERT INTO ${usersTable} (
            id,
            id_firebase,
            market,
            username,
            disabled,
            anonymized_at,
            deletion_requested_at,
            deletion_scheduled_for,
            created_at
          ) VALUES (
            ${id},
            ${typeof row.id_firebase === 'string' ? row.id_firebase : `firebase-${id}`},
            ${typeof row.market === 'string' ? row.market : null},
            ${typeof row.username === 'string' ? row.username : null},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${timestamptzOrNull(row.anonymized_at)},
            ${timestamptzOrNull(row.deletion_requested_at)},
            ${timestamptzOrNull(row.deletion_scheduled_for)},
            ${timestamptzOrNull(row.createdAt)}
          )
        `);
    },
  });

  describeDailyCheckinMemberPortContract('PostgreSQL', () => harness());

  describeZones(`with database TimeZone=${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeDailyCheckinMemberPortContract(`PostgreSQL (${ZONE})`, () =>
      harness(() => zonePool),
    );
  });
});
