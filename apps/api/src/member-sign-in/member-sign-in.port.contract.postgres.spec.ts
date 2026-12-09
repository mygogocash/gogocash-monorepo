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
  describeMemberSignInPortContract,
  type MemberSignInContractHarness,
} from './member-sign-in.port.contract';
import { PostgresMemberSignInAdapter } from './member-sign-in.postgres.adapter';
import { MEMBER_SIGN_IN_TTL_INDEX } from './schemas/member-sign-in-event.schema';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[member-sign-in postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresMemberSignInAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let noRetentionSchema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresMemberSignInAdapter;
  let withoutRetentionAdapter: PostgresMemberSignInAdapter;
  let broken: PostgresMemberSignInAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('signin');
    noRetentionSchema = await server.createSchema('signinnoret');
    brokenSchema = await server.createSchema('signinbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, noRetentionSchema);
    await pool.query(
      `DROP INDEX "${noRetentionSchema}"."${MEMBER_SIGN_IN_TTL_INDEX}"`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".member_sign_in_events AS
       SELECT
         NULL::text AS id,
         NULL::text AS user_id,
         NULL::timestamptz AS at,
         NULL::text AS action,
         NULL::text AS auth_method,
         NULL::text AS ip,
         NULL::boolean AS ip_trusted,
         NULL::text AS platform,
         NULL::text AS app_version,
         NULL::text AS user_agent,
         NULL::timestamptz AS expires_at
       WHERE (1 / 0) = 0`,
    );
    adapter = new PostgresMemberSignInAdapter(pool, schema);
    withoutRetentionAdapter = new PostgresMemberSignInAdapter(
      pool,
      noRetentionSchema,
    );
    broken = new PostgresMemberSignInAdapter(createBrokenPool(), brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    activePool: Pool,
    activeAdapter: PostgresMemberSignInAdapter,
  ): MemberSignInContractHarness => {
    const table = pgTable('member_sign_in_events', schema);
    return {
      port: () => activeAdapter,
      brokenPort: () => broken,
      withoutRetention: () => withoutRetentionAdapter,
      reset: async () => {
        await activePool.query(
          `TRUNCATE TABLE "${schema}".member_sign_in_events`,
        );
      },
      seed: async (rows) => {
        for (const row of rows) {
          await activePool.query(
            pgSql`INSERT INTO ${table} (
                id, user_id, at, action, auth_method, ip, ip_trusted,
                platform, app_version, user_agent, expires_at
              ) VALUES (
                ${row.id.toLowerCase()},
                ${row.userId.toLowerCase()},
                ${row.at}::timestamptz,
                ${row.action},
                ${row.authMethod},
                ${row.ip},
                ${row.ipTrusted},
                ${row.platform},
                ${row.appVersion},
                ${row.userAgent},
                ${row.expiresAt}::timestamptz
              )`.compile(),
          );
        }
      },
      stored: async () => {
        const result = await activePool.query<{
          id: string;
          user_id: string;
          at: string;
          action: string;
          auth_method: string;
          ip: string;
          ip_trusted: boolean;
          platform: string | null;
          app_version: string | null;
          user_agent: string | null;
          expires_at: string;
        }>(
          pgSql`SELECT
              id,
              user_id,
              ${pgRaw(`to_char(at AT TIME ZONE 'UTC', ${UTC_FMT}) AS at`)},
              action,
              auth_method,
              ip,
              ip_trusted,
              platform,
              app_version,
              user_agent,
              ${pgRaw(`to_char(expires_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS expires_at`)}
            FROM ${table}
            ORDER BY id COLLATE "C" ASC`.compile(),
        );
        return result.rows.map((row) => ({
          id: row.id,
          userId: row.user_id,
          at: new Date(row.at).toISOString(),
          action: row.action,
          authMethod: row.auth_method,
          ip: row.ip,
          ipTrusted: row.ip_trusted,
          platform: row.platform,
          appVersion: row.app_version,
          userAgent: row.user_agent,
          expiresAt: new Date(row.expires_at).toISOString(),
        }));
      },
    };
  };

  describeMemberSignInPortContract('PostgresMemberSignInAdapter', () =>
    harnessFor(pool, adapter),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresMemberSignInAdapter;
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
      tzAdapter = new PostgresMemberSignInAdapter(tzPool, schema);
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

    describeMemberSignInPortContract(
      `PostgresMemberSignInAdapter (${ZONE})`,
      () => harnessFor(tzPool, tzAdapter),
    );
  });

  it('broken view raises instead of returning empty on gather or page', async () => {
    const viewAdapter = new PostgresMemberSignInAdapter(pool, brokenSchema);
    const member = '665f0c0ffee0000000000001';
    await expect(viewAdapter.gather(member)).rejects.toThrow();
    await expect(
      viewAdapter.page({ userId: member, skip: 0, limit: 10 }),
    ).rejects.toThrow();
  });
});
