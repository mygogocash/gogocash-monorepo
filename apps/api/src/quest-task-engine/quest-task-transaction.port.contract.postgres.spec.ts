import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { QUEST_TASK_V2_CANONICAL_FENCE_ID as FENCE_ID } from './quest-task-index.contract';
import { PostgresQuestTaskTransactionAdapter } from './quest-task-transaction.postgres.adapter';
import { QuestTaskTransactionService } from './quest-task-transaction.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-task-transaction postgres spec] skipped: ${skipReason}`);
}

describePostgres('QuestTaskTransactionPort (PostgreSQL)', () => {
  let server: TestPostgres;
  let pool: Pool;
  const schema = 'quest_tx_test';
  const brokenSchema = 'quest_tx_broken';

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await applyAllMigrations(pool, schema);

    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".quest_source_config_fence AS
      SELECT (1 / 0)::text AS id,
             (1 / 0)::text AS fence_key,
             0::bigint AS revision
    `);
  });

  afterAll(async () => {
    if (server) {
      await server.stop();
    }
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE TABLE "${schema}".quest_source_config_fence`);
  });

  it('reports supported postgres capability and present fence schema', async () => {
    const adapter = new PostgresQuestTaskTransactionAdapter(pool, schema);
    await expect(adapter.capability()).resolves.toEqual({
      supported: true,
      topology: 'postgres',
      logical_sessions: true,
    });
    await expect(adapter.inspectIdentityIndexes()).resolves.toEqual({
      missing: [],
      taskV2ArtifactsDetected: true,
    });
  });

  it('reads null when canonical fence row is absent and returns record when present', async () => {
    const adapter = new PostgresQuestTaskTransactionAdapter(pool, schema);
    await expect(adapter.readCanonicalSourceConfigFence()).resolves.toBeNull();

    await pool.query(
      `INSERT INTO "${schema}".quest_source_config_fence (id, fence_key, revision) VALUES ($1, $2, $3)`,
      [FENCE_ID, FENCE_ID, 4],
    );

    await expect(adapter.readCanonicalSourceConfigFence()).resolves.toEqual({
      _id: FENCE_ID,
      fence_key: FENCE_ID,
      revision: 4,
    });
  });

  it('fails closed when fence view errors', async () => {
    const broken = new PostgresQuestTaskTransactionAdapter(pool, brokenSchema);
    await expect(broken.readCanonicalSourceConfigFence()).rejects.toThrow(
      /readiness could not be verified/,
    );
  });

  // #9126: account registration takes its legacy path, the only caller of
  // upsertUserByFirebase, when durableJournalRequired() answers false. On
  // PostgreSQL that answer would need the fence table to be absent, and the
  // fence read refuses an absent table first, so sign-up refuses (503)
  // instead. These pin that no PostgreSQL database answers false.
  describe('durableJournalRequired with task v2 off (#9126)', () => {
    const absentSchema = 'quest_tx_absent';
    const originalFlag = process.env.QUEST_TASK_V2_ENABLED;

    beforeAll(async () => {
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${absentSchema}"`);
    });

    beforeEach(() => {
      process.env.QUEST_TASK_V2_ENABLED = 'false';
    });

    afterEach(() => {
      if (originalFlag === undefined) {
        delete process.env.QUEST_TASK_V2_ENABLED;
      } else {
        process.env.QUEST_TASK_V2_ENABLED = originalFlag;
      }
    });

    const serviceOn = (onSchema: string) =>
      new QuestTaskTransactionService(
        undefined,
        new PostgresQuestTaskTransactionAdapter(pool, onSchema),
      );

    it('refuses when the fence table is absent', async () => {
      await expect(
        serviceOn(absentSchema).durableJournalRequired(),
      ).rejects.toThrow(/readiness could not be verified/);
    });

    it('refuses when the fence table has no canonical row', async () => {
      await expect(serviceOn(schema).durableJournalRequired()).rejects.toThrow(
        /canonical source\/config fence is missing/,
      );
    });

    it('answers true when the canonical row is present', async () => {
      await pool.query(
        `INSERT INTO "${schema}".quest_source_config_fence (id, fence_key, revision) VALUES ($1, $2, $3)`,
        [FENCE_ID, FENCE_ID, 0],
      );
      await expect(serviceOn(schema).durableJournalRequired()).resolves.toBe(
        true,
      );
    });
  });
});
