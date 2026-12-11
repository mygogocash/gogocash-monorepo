import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { QUEST_TASK_V2_CANONICAL_FENCE_ID as FENCE_ID } from './quest-task-index.contract';
import { PostgresQuestTaskTransactionAdapter } from './quest-task-transaction.postgres.adapter';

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
});
