import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSupportCampaignInboxPurgePortContract,
  type SupportCampaignInboxPurgeContractHarness,
} from './support-campaign-inbox-purge.port.contract';
import { PostgresSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.postgres.adapter';

/**
 * PostgreSQL 19 contract spec for `SupportCampaignInboxPurgePort`
 * (`0047_notification_campaigns_and_inbox.sql`: `campaign_inbox_items` and
 * `campaign_inbox_cursors`), plus `America/New_York` TimeZone parity.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[support-campaign-inbox-purge postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function asIsoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): SupportCampaignInboxPurgeContractHarness {
  const itemsTable = pgTable('campaign_inbox_items', schema);
  const cursorsTable = pgTable('campaign_inbox_cursors', schema);
  const executor = toPgPoolExecutor(pool);

  return {
    supportsNonTimestampDates: false,
    port: () => new PostgresSupportCampaignInboxPurgeAdapter(pool, schema),
    brokenPort: () =>
      new PostgresSupportCampaignInboxPurgeAdapter(pool, brokenSchema),
    reset: async () => {
      await executor.execute(
        pgSql`TRUNCATE TABLE ${itemsTable}, ${cursorsTable} RESTART IDENTITY`,
      );
    },
    storeItem: async (row) => {
      await executor.execute(pgSql`
        INSERT INTO ${itemsTable} (
          id, user_id, campaign_id, created_at
        ) VALUES (
          ${row._id},
          ${row.user_id},
          ${row.campaign_id ?? '65e000000000000000000001'},
          ${asIsoOrNull(row.created_at)}::timestamptz
        )
      `);
    },
    storeCursor: async (row) => {
      await executor.execute(pgSql`
        INSERT INTO ${cursorsTable} (
          id, user_id, read_through_at, updated_at
        ) VALUES (
          ${row._id},
          ${row.user_id},
          ${asIsoOrNull(row.read_through_at)}::timestamptz,
          ${asIsoOrNull(row.updatedAt)}::timestamptz
        )
      `);
    },
    storedItemIds: async () => {
      const rows = await executor.query<{ id: string }>(pgSql`
        SELECT id FROM ${itemsTable} ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => row.id);
    },
    storedCursorIds: async () => {
      const rows = await executor.query<{ id: string }>(pgSql`
        SELECT id FROM ${cursorsTable} ORDER BY id COLLATE "C" ASC
      `);
      return rows.map((row) => row.id);
    },
  };
}

describe('PostgresSupportCampaignInboxPurgeAdapter (no server)', () => {
  it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
    const conn = {} as PgConnection;
    expect(
      () => new PostgresSupportCampaignInboxPurgeAdapter(conn, 'bad"; DROP'),
    ).toThrow(/schema name/);
  });
});

describePostgres(
  'PostgresSupportCampaignInboxPurgeAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('campaignpurge');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool();
      await applyAllMigrations(pool, schema);

      await pool.query(`
        CREATE VIEW "${brokenSchema}".campaign_inbox_items AS
        SELECT (1 / 0)::text AS id,
               ''::text AS user_id,
               ''::text AS campaign_id,
               now() AS created_at
        WHERE (1 / 0) = 1;

        CREATE VIEW "${brokenSchema}".campaign_inbox_cursors AS
        SELECT (1 / 0)::text AS id,
               ''::text AS user_id,
               now() AS read_through_at,
               now() AS created_at,
               now() AS updated_at
        WHERE (1 / 0) = 1;
      `);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeSupportCampaignInboxPurgePortContract('PostgreSQL', () =>
      harness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool();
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

      describeSupportCampaignInboxPurgePortContract(`PostgreSQL, ${ZONE}`, () =>
        harness(zonePool, schema, brokenSchema),
      );
    });
  },
);
