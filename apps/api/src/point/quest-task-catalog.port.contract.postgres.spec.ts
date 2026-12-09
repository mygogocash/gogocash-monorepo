import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import {
  describeQuestTaskCatalogPortContract,
  fixtureId,
  now,
} from './quest-task-catalog.port.contract';
import { QuestTaskCatalogPostgresAdapter } from './quest-task-catalog.postgres.adapter';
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
  console.warn(`[quest-task-catalog postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('QuestTaskCatalogPostgresAdapter on PostgreSQL', () => {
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

  describeQuestTaskCatalogPortContract('PostgreSQL', () => ({
    port: () => new QuestTaskCatalogPostgresAdapter(pool, schema),
    brokenPort: () => new QuestTaskCatalogPostgresAdapter(pool, brokenSchema),
    withoutBrands: () =>
      new QuestTaskCatalogPostgresAdapter(pool, schema, {
        includeBrands: false,
      }),
    reset: () => resetCatalogTables(pool, schema),
    seed: (rows) => seedCatalog(pool, schema, rows),
    capabilities: {
      expectBrokenError: expectPgBrokenError,
    },
  }));

  describeZones(
    'live window comparison stability under America/New_York',
    () => {
      it('matches start_date and end_date boundaries in UTC under America/New_York', async () => {
        await resetCatalogTables(pool, schema);
        const target = {
          _id: fixtureId(91),
          quest_type: 'ggq',
          start_date: now,
          end_date: now,
        };
        await seedCatalog(pool, schema, { quests: [target] });

        const [byId, monthly] = await withSessionTimeZone(
          'America/New_York',
          async () => {
            const tzPool = server.newPool(1);
            try {
              const adapter = new QuestTaskCatalogPostgresAdapter(
                tzPool,
                schema,
              );
              return await Promise.all([
                adapter.liveQuestById(target._id, now),
                adapter.liveMonthlyQuest(now),
              ]);
            } finally {
              await tzPool.end();
            }
          },
        );
        expect(byId).toStrictEqual(target);
        expect(monthly).toStrictEqual(target);
      });
    },
  );
});
