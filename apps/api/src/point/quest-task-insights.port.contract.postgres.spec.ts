import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { now, questId } from './quest-task-catalog.port.contract';
import { describeQuestTaskInsightsPortContract } from './quest-task-insights.port.contract';
import { QuestTaskInsightsPostgresAdapter } from './quest-task-insights.postgres.adapter';
import {
  createBrokenCatalogViews,
  expectPgBrokenError,
  resetCatalogTables,
  seedCatalog,
  storedActivityEvents,
} from './testing/quest-catalog-insights.postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-task-insights postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('QuestTaskInsightsPostgresAdapter on PostgreSQL', () => {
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

  async function withActorUniqueness(work: () => Promise<void>): Promise<void> {
    await pool.query(`
      CREATE UNIQUE INDEX quest_task_activities_actor_unique_test_idx
      ON "${schema}".quest_task_activities (quest_id, task_key, event_type, actor_key, actor_kind)
    `);
    try {
      await work();
    } finally {
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".quest_task_activities_actor_unique_test_idx`,
      );
    }
  }

  describeQuestTaskInsightsPortContract('PostgreSQL', () => ({
    port: () => new QuestTaskInsightsPostgresAdapter(pool, schema),
    brokenPort: () => new QuestTaskInsightsPostgresAdapter(pool, brokenSchema),
    reset: () => resetCatalogTables(pool, schema),
    seed: (rows) => seedCatalog(pool, schema, rows),
    storedEvents: () => storedActivityEvents(pool, schema),
    withActorUniqueness,
    capabilities: {
      expectBrokenError: expectPgBrokenError,
    },
  }));

  describeZones('UTC timestamp fidelity under America/New_York', () => {
    it('persists and returns UTC occurred_at and last_occurred_at under America/New_York', async () => {
      await resetCatalogTables(pool, schema);
      const later = new Date(now.getTime() + 500);
      await withSessionTimeZone('America/New_York', async () => {
        const tzPool = server.newPool(1);
        try {
          const adapter = new QuestTaskInsightsPostgresAdapter(tzPool, schema);
          await adapter.recordEvent({
            quest_id: questId,
            task_key: 'brand-shop',
            event_type: 'click',
            actor_key: 'tz-actor',
            actor_kind: 'user',
            day_bucket: '2026-11-25',
            dedupe_key: 'tz-bucket',
            occurred_at: now,
            task_type: 'brand_purchase',
          });
          await adapter.recordEvent({
            quest_id: questId,
            task_key: 'brand-shop',
            event_type: 'click',
            actor_key: 'tz-actor',
            actor_kind: 'user',
            day_bucket: '2026-11-25',
            dedupe_key: 'tz-bucket',
            occurred_at: later,
            task_type: 'brand_purchase',
          });
        } finally {
          await tzPool.end();
        }
      });

      const events = await storedActivityEvents(pool, schema);
      expect(events).toHaveLength(1);
      expect(events[0].occurred_at).toEqual(now);
      expect(events[0].last_occurred_at).toEqual(later);
    });
  });
});
