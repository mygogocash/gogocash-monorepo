import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresNotificationSkipCountAdapter } from './notification-skip-count.postgres.adapter';
import { describeNotificationSkipCountPortContract } from './notification-skip-count.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const TABLE = 'notification_skip_counts';
const MIGRATION = '0047_notification_and_campaign_tables.sql';

type Pool = ReturnType<TestPostgres['newPool']>;

async function readStored(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT day, event_key, channel, reason, count
     FROM "${schema}".${TABLE}
     ORDER BY day, event_key, channel, reason`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    day: row.day,
    event_key: row.event_key,
    channel: row.channel,
    reason: row.reason,
    count: Number(row.count),
  }));
}

function buildHarness(
  pool: Pool,
  schemas: {
    main: string;
    unindexed: string;
    missing: string;
    broken: string;
  },
) {
  return {
    port: () => new PostgresNotificationSkipCountAdapter(pool, schemas.main),
    unindexedPort: () =>
      new PostgresNotificationSkipCountAdapter(pool, schemas.unindexed),
    missingCollectionPort: () =>
      new PostgresNotificationSkipCountAdapter(pool, schemas.missing),
    reset: async () => {
      await pool.query(`TRUNCATE "${schemas.main}".${TABLE}`);
    },
    stored: () => readStored(pool, schemas.main),
    brokenPort: () =>
      new PostgresNotificationSkipCountAdapter(pool, schemas.broken),
  };
}

describePostgres(
  'PostgresNotificationSkipCountAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schemas: {
      main: string;
      unindexed: string;
      missing: string;
      broken: string;
    };

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool();
      schemas = {
        main: await pg.createSchema('notifskipmain'),
        unindexed: await pg.createSchema('notifskipunindexed'),
        missing: await pg.createSchema('notifskipmissing'),
        broken: await pg.createSchema('notifskipbroken'),
      };
      await applyMigrationFile(pool, MIGRATION, schemas.main);
      await applyMigrationFile(pool, MIGRATION, schemas.unindexed);
      await pool.query(
        `DROP INDEX "${schemas.unindexed}".notification_skip_count_unique_v1`,
      );
      await pool.query(
        `CREATE VIEW "${schemas.broken}".${TABLE} AS
         SELECT * FROM "${schemas.main}".${TABLE} WHERE (1 / 0) = 0`,
      );
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop();
    });

    describeNotificationSkipCountPortContract('PostgreSQL', () =>
      buildHarness(pool, schemas),
    );

    describe('PostgreSQL non-UTC TimeZone (America/New_York)', () => {
      it('preserves Bangkok calendar days and skip totals under America/New_York', async () => {
        await withSessionTimeZone('America/New_York', async () => {
          const tzPool = pg.newPool();
          try {
            const tzSchema = await pg.createSchema('notifskipny');
            await applyMigrationFile(tzPool, MIGRATION, tzSchema);
            const adapter = new PostgresNotificationSkipCountAdapter(
              tzPool,
              tzSchema,
            );
            await expect(adapter.uniqueKeyReady()).resolves.toBe(true);
            await adapter.increment(
              {
                day: '2026-11-01',
                event_key: 'withdrawal.paid',
                channel: 'email',
                reason: 'opted_out',
              },
              { maxTimeMS: 5_000 },
            );
            await adapter.increment(
              {
                day: '2026-11-02',
                event_key: 'withdrawal.paid',
                channel: 'email',
                reason: 'opted_out',
              },
              { maxTimeMS: 5_000 },
            );
            const groups = await adapter.skipTotalsByMessage(
              { fromDay: '2026-11-01', toDay: '2026-11-02' },
              { maxTimeMS: 5_000 },
            );
            expect(groups).toEqual([
              {
                _id: {
                  event_key: 'withdrawal.paid',
                  channel: 'email',
                  reason: 'opted_out',
                },
                count: 2,
                first_day: '2026-11-01',
              },
            ]);
          } finally {
            await tzPool.end().catch(() => undefined);
          }
        });
      });
    });
  },
);
