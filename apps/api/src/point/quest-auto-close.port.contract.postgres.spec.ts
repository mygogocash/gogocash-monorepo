import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeQuestAutoClosePortContract } from './quest-auto-close.port.contract';
import { QuestAutoClosePostgresAdapter } from './quest-auto-close.postgres.adapter';
import { fixtureId } from './quest-task-catalog.port.contract';
import {
  createBrokenCatalogViews,
  expectPgBrokenError,
  resetCatalogTables,
  seedCatalog,
} from './testing/quest-catalog-insights.postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-auto-close postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('QuestAutoClosePostgresAdapter on PostgreSQL', () => {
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
    await createBrokenCatalogViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeQuestAutoClosePortContract('PostgreSQL', () => ({
    port: () => new QuestAutoClosePostgresAdapter(pool, schema),
    brokenPort: () => new QuestAutoClosePostgresAdapter(pool, brokenSchema),
    reset: () => resetCatalogTables(pool, schema),
    seed: (rows) => seedCatalog(pool, schema, rows),
    capabilities: {
      supportsExplicitNullStatus: false,
      supportsUnreadableEndDate: false,
      expectBrokenError: expectPgBrokenError,
    },
  }));

  describeZones('UTC timestamp parity under America/New_York', () => {
    it('returns exact UTC Date instants for start_date and end_date under America/New_York', async () => {
      await resetCatalogTables(pool, schema);
      const start = new Date('2026-10-31T17:00:00.000Z');
      const end = new Date('2026-11-28T00:00:00.000Z');
      await seedCatalog(pool, schema, {
        quests: [
          {
            _id: fixtureId(61),
            status: 'open',
            start_date: start,
            end_date: end,
            campaign_revision: 3,
          },
        ],
      });

      const rows = await withSessionTimeZone('America/New_York', async () => {
        const tzPool = server.newPool(1);
        try {
          return await new QuestAutoClosePostgresAdapter(
            tzPool,
            schema,
          ).questsNotClosed();
        } finally {
          await tzPool.end();
        }
      });
      expect(rows).toStrictEqual([
        {
          _id: fixtureId(61),
          status: 'open',
          start_date: start,
          end_date: end,
          campaign_revision: 3,
        },
      ]);
    });
  });
});
