import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeQuestTaskActivityPortContract } from './quest-task-activity.port.contract';
import { QuestTaskActivityPostgresAdapter } from './quest-task-activity.postgres.adapter';
import {
  createBrokenCatalogViews,
  resetCatalogTables,
  seedActivities,
} from './testing/quest-catalog-insights.postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-task-activity postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('QuestTaskActivityPostgresAdapter on PostgreSQL', () => {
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

  describeQuestTaskActivityPortContract('PostgreSQL', () => ({
    port: () => new QuestTaskActivityPostgresAdapter(pool, schema),
    brokenPort: () => new QuestTaskActivityPostgresAdapter(pool, brokenSchema),
    reset: () => resetCatalogTables(pool, schema),
    storeActivities: (rows) => seedActivities(pool, schema, rows),
  }));

  describeZones(
    'timestamp boundary stability under America/New_York session timezone',
    () => {
      it('evaluates occurred_at range boundaries in UTC regardless of session TimeZone', async () => {
        await resetCatalogTables(pool, schema);
        const questId = new Types.ObjectId('6403a2a0000000000000a010');
        const from = new Date('2026-11-10T03:00:00.000Z');
        const to = new Date('2026-11-10T04:00:00.000Z');
        await seedActivities(pool, schema, [
          {
            quest_id: questId.toHexString(),
            task_key: 'tz_task',
            event_type: 'view',
            actor_key: 'u:tz1',
            actor_kind: 'user',
            day_bucket: '2026-11-10',
            dedupe_key: 'tz-inside',
            occurrences: 2,
            occurred_at: from,
            last_occurred_at: from,
            task_type: 'brand_purchase',
          },
          {
            quest_id: questId.toHexString(),
            task_key: 'tz_task',
            event_type: 'view',
            actor_key: 'u:tz2',
            actor_kind: 'user',
            day_bucket: '2026-11-10',
            dedupe_key: 'tz-outside',
            occurrences: 9,
            occurred_at: new Date(from.getTime() - 1),
            last_occurred_at: new Date(from.getTime() - 1),
            task_type: 'brand_purchase',
          },
        ]);

        const rows = await withSessionTimeZone('America/New_York', async () => {
          const tzPool = server.newPool(1);
          try {
            return await new QuestTaskActivityPostgresAdapter(
              tzPool,
              schema,
            ).engagementByTask(questId.toHexString(), { from, to });
          } finally {
            await tzPool.end();
          }
        });
        expect(rows).toEqual([
          {
            _id: { task_key: 'tz_task', event_type: 'view' },
            task_type: 'brand_purchase',
            totalOccurrences: 2,
            people: 1,
            peopleAuthed: 1,
          },
        ]);
      });
    },
  );
});
