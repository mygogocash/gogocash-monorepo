import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeQuestRevisionPortContract } from './quest-revision.port.contract';
import { QuestRevisionPostgresAdapter } from './quest-revision.postgres.adapter';
import { fixtureId } from './quest-task-catalog.port.contract';
import {
  createBrokenCatalogViews,
  expectPgBrokenError,
  expectPgDuplicateError,
  resetCatalogTables,
  seedCatalog,
  storedQuests,
} from './testing/quest-catalog-insights.postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-revision postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('QuestRevisionPostgresAdapter on PostgreSQL', () => {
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

  describeQuestRevisionPortContract('PostgreSQL', () => ({
    port: () => new QuestRevisionPostgresAdapter(pool, schema),
    brokenPort: () => new QuestRevisionPostgresAdapter(pool, brokenSchema),
    reset: () => resetCatalogTables(pool, schema),
    seed: (rows) => seedCatalog(pool, schema, rows),
    storedQuests: () => storedQuests(pool, schema),
    capabilities: {
      supportsExplicitNullRevisions: false,
      expectDuplicateError: expectPgDuplicateError,
      expectBrokenError: expectPgBrokenError,
    },
  }));

  describeZones(
    'window overlap and publish instant parity under America/New_York',
    () => {
      it('checks overlap and publish startsAfter in UTC under America/New_York', async () => {
        await resetCatalogTables(pool, schema);
        const start = new Date('2099-08-01T00:00:00.000Z');
        const end = new Date('2099-08-31T23:59:59.999Z');
        await seedCatalog(pool, schema, {
          quests: [
            {
              _id: fixtureId(160),
              quest_type: 'ggq',
              publication_status: 'published',
              start_date: start,
              end_date: end,
            },
          ],
        });

        const overlapping = await withSessionTimeZone(
          'America/New_York',
          async () => {
            const tzPool = server.newPool(1);
            try {
              return await new QuestRevisionPostgresAdapter(
                tzPool,
                schema,
              ).publishedQuestOverlapping('ggq', { start, end });
            } finally {
              await tzPool.end();
            }
          },
        );
        expect(overlapping).toBe(true);
      });
    },
  );
});
