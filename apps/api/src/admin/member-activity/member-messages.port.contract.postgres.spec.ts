import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMemberMessagesPortContract,
  type MemberMessagesContractHarness,
} from './member-activity.port.contract';
import { PostgresMemberMessagesAdapter } from './member-messages.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[member-messages postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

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

describePostgres('PostgresMemberMessagesAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let slowSchema: string;
  let pool: Pool;
  let adapter: PostgresMemberMessagesAdapter;
  let broken: PostgresMemberMessagesAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('msgread');
    brokenSchema = await server.createSchema('msgbroken');
    slowSchema = await server.createSchema('msgslow');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".notification_deliveries AS
       SELECT
         NULL::text AS id,
         NULL::text AS user_id,
         NULL::text AS event_key,
         NULL::text AS channel,
         NULL::text AS idempotency_key,
         NULL::text AS status,
         NULL::text AS skip_reason,
         NULL::text AS undeliverable_reason,
         NULL::text AS provider_message_id,
         NULL::timestamptz AS sent_at,
         NULL::text AS provider_error_kind,
         '{}'::jsonb AS vars,
         '{}'::jsonb AS provider_outcome,
         NULL::timestamptz AS created_at,
         NULL::timestamptz AS updated_at
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${slowSchema}".notification_deliveries AS
       SELECT
         'a70100000000000000000099'::text AS id,
         'a70100000000000000000001'::text AS user_id,
         'withdrawal.paid'::text AS event_key,
         'email'::text AS channel,
         'k'::text AS idempotency_key,
         'sent'::text AS status,
         NULL::text AS skip_reason,
         NULL::text AS undeliverable_reason,
         NULL::text AS provider_message_id,
         NULL::timestamptz AS sent_at,
         NULL::text AS provider_error_kind,
         '{}'::jsonb AS vars,
         '{}'::jsonb AS provider_outcome,
         NULL::timestamptz AS created_at,
         NULL::timestamptz AS updated_at
       WHERE pg_sleep(1) IS NOT DISTINCT FROM NULL`,
    );
    adapter = new PostgresMemberMessagesAdapter(pool, schema);
    broken = new PostgresMemberMessagesAdapter(
      createBrokenPool(),
      brokenSchema,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresMemberMessagesAdapter,
  ): MemberMessagesContractHarness => {
    const table = () => pgTable('notification_deliveries', schema);
    return {
      supportsTextUserId: false,
      messages: () => getAdapter(),
      brokenMessages: () => broken,
      reset: async () => {
        await getPool().query(
          `TRUNCATE TABLE "${schema}".notification_deliveries`,
        );
      },
      store: async (kind, ...rows) => {
        if (kind !== 'deliveries') {
          throw new Error(`Unexpected store kind ${kind}`);
        }
        for (const row of rows) {
          const id =
            row._id instanceof Types.ObjectId
              ? row._id.toHexString()
              : String(row._id);
          const userId =
            row.user_id instanceof Types.ObjectId
              ? row.user_id.toHexString()
              : String(row.user_id);
          const sentAt =
            row.sent_at instanceof Date ? row.sent_at.toISOString() : null;
          const createdAt =
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
          await getPool().query(
            pgSql`INSERT INTO ${table()} (
                id, user_id, event_key, channel, idempotency_key, status,
                provider_message_id, sent_at, provider_error_kind, vars,
                provider_outcome, created_at, updated_at
              ) VALUES (
                ${id},
                ${userId},
                ${row.event_key},
                ${row.channel},
                ${row.idempotency_key},
                ${row.status},
                ${row.provider_message_id ?? null},
                ${sentAt}::timestamptz,
                ${row.provider_error_kind ?? null},
                ${row.vars !== undefined ? JSON.stringify(row.vars) : null}::jsonb,
                ${row.provider_outcome !== undefined ? JSON.stringify(row.provider_outcome) : null}::jsonb,
                ${createdAt}::timestamptz,
                now()
              )`.compile(),
          );
        }
      },
    };
  };

  describeMemberMessagesPortContract('PostgresMemberMessagesAdapter', () =>
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresMemberMessagesAdapter;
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
      tzAdapter = new PostgresMemberMessagesAdapter(tzPool, schema);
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

    describeMemberMessagesPortContract(
      `PostgresMemberMessagesAdapter (${ZONE})`,
      () =>
        harnessFor(
          () => tzPool,
          () => tzAdapter,
        ),
    );
  });

  it('broken view raises instead of returning empty on messageRows or countMessages', async () => {
    const viewAdapter = new PostgresMemberMessagesAdapter(pool, brokenSchema);
    const memberId = 'a70100000000000000000001';
    await expect(
      viewAdapter.messageRows({ memberId, channel: null, page: 1, limit: 50 }),
    ).rejects.toThrow();
    await expect(
      viewAdapter.countMessages({ memberId, channel: null }),
    ).rejects.toThrow();
  });

  it('statement timeout cancels a slow query with 57014', async () => {
    const slowAdapter = new PostgresMemberMessagesAdapter(pool, slowSchema, 50);
    const memberId = 'a70100000000000000000001';
    await expect(
      slowAdapter.messageRows({ memberId, channel: null, page: 1, limit: 50 }),
    ).rejects.toMatchObject({ code: '57014' });
    await expect(
      slowAdapter.countMessages({ memberId, channel: null }),
    ).rejects.toMatchObject({ code: '57014' });
  });
});
