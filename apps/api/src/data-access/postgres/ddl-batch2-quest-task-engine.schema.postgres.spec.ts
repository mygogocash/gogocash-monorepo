import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { SESSION_TIME_ZONES } from 'src/test-support/session-time-zone';

import { applyAllMigrations } from './money-core.testing';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[ddl-batch2-quest-task-engine schema] skipped: ${skipReason}`);
}

const TABLES = [
  'quest_account_transitions',
  'quest_task_contributions',
  'quest_conversion_quarantine',
  'quest_task_conversion_state',
  'quest_conversion_transitions',
  'quest_event_ingestions',
  'quest_outbox',
  'quest_source_config_fence',
  'quest_task_progress',
] as const;

const oid = (n: number) =>
  `65b00000000000000000${n.toString(16).padStart(4, '0')}`;
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

describeLive('DDL Batch 2: quest-task-engine tables on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let client: PoolClient;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('ddlqte');
    await applyAllMigrations(pool, schema);
  });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query(`SELECT set_config('search_path', $1, false)`, [schema]);
    await client.query(`TRUNCATE ${TABLES.join(', ')}`);
  });

  afterEach(() => client?.release(true));
  afterAll(async () => server?.stop());

  it('creates all 9 quest-task-engine tables with expected unique indexes', async () => {
    const { rows } = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables
        WHERE schemaname = $1 AND tablename = ANY($2::text[])
        ORDER BY tablename`,
      [schema, [...TABLES]],
    );
    expect(rows.map((r) => r.tablename)).toEqual([...TABLES].sort());

    const idxRes = await client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = ANY($2::text[])`,
      [schema, [...TABLES]],
    );
    const names = new Set(idxRes.rows.map((r) => r.indexname));
    expect(names.has('uniq_quest_account_transition')).toBe(true);
    expect(names.has('uniq_quest_contribution_transition')).toBe(true);
    expect(names.has('uniq_quest_conversion_quarantine')).toBe(true);
    expect(names.has('uniq_quest_conversion_state')).toBe(true);
    expect(names.has('uniq_quest_conversion_transition')).toBe(true);
    expect(names.has('uniq_quest_event_ingestion')).toBe(true);
    expect(names.has('uniq_quest_outbox_source_event')).toBe(true);
    expect(names.has('uniq_quest_source_config_fence')).toBe(true);
    expect(names.has('uniq_quest_task_progress')).toBe(true);
  });

  it('keeps exact_decimal precision, cap_reason enums, and string _id on quest_source_config_fence', async () => {
    const questId = oid(1);
    const userId = oid(2);

    await client.query(
      `INSERT INTO quest_source_config_fence (id, fence_key, revision)
       VALUES ('global-fence', 'quest-config-v2', 4)`,
    );
    await expect(
      client.query(
        `INSERT INTO quest_source_config_fence (id, fence_key, revision)
         VALUES ('other-id', 'quest-config-v2', 5)`,
      ),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'uniq_quest_source_config_fence',
    });

    await client.query(
      `INSERT INTO quest_task_progress (
         id, quest_id, task_key, progress_scope_key, beneficiary_user_id,
         task_type, current_value, target_value, completed, active_award,
         award_epoch, active_awarded_points, active_gogopass_bonus_points,
         cap_reached, cap_reason, config_revision
       ) VALUES (
         $1, $2, 't1', 'scope-1', $3,
         'spend', '12.3456', '100', false, false,
         0, '0', '0',
         true, 'max_referrals_per_user_missing', 1
       )`,
      [oid(3), questId, userId],
    );

    const progress = await client.query<{ current_value: string }>(
      `SELECT current_value::text AS current_value FROM quest_task_progress WHERE id = $1`,
      [oid(3)],
    );
    expect(progress.rows[0].current_value).toBe('12.3456');

    await expect(
      client.query(
        `INSERT INTO quest_task_progress (
           id, quest_id, task_key, progress_scope_key, beneficiary_user_id,
           task_type, current_value, target_value, completed, active_award,
           award_epoch, active_awarded_points, active_gogopass_bonus_points,
           cap_reached, cap_reason, config_revision
         ) VALUES (
           $1, $2, 't2', 'scope-2', $3,
           'spend', 'NaN', '100', false, false,
           0, '0', '0',
           false, null, 1
         )`,
        [oid(4), questId, userId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      client.query(
        `INSERT INTO quest_task_progress (
           id, quest_id, task_key, progress_scope_key, beneficiary_user_id,
           task_type, current_value, target_value, completed, active_award,
           award_epoch, active_awarded_points, active_gogopass_bonus_points,
           cap_reached, cap_reason, config_revision
         ) VALUES (
           $1, $2, 't3', 'scope-3', $3,
           'spend', '1', '100', false, false,
           0, '0', '0',
           true, 'unknown_reason', 1
         )`,
        [oid(5), questId, userId],
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'quest_task_progress_cap_reason_check',
    });
  });

  it('preserves transition uniqueness and UTC timestamps across timezones', async () => {
    const instant = '2026-12-01T23:59:59.789Z';
    await client.query(
      `INSERT INTO quest_conversion_transitions (
         id, transition_id, source, provider_account, provider_conversion_id,
         transition_version, to_status, event_type, occurred_at, ordering_key,
         payload_hash, "current", quarantined
       ) VALUES (
         $1, 'tr-1', 'involve', 'acct-1', 'conv-1',
         1, 'pending', 'pending', $2::timestamptz, 'ord-1',
         'hash-1', '{"datetime_conversion":"2026-12-01T23:59:59.789Z"}'::jsonb, false
       )`,
      [oid(10), instant],
    );

    for (const tz of SESSION_TIME_ZONES) {
      await client.query(`SET TIME ZONE '${tz}'`);
      const res = await client.query<{ occurred_utc: string }>(
        `SELECT to_char(occurred_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS occurred_utc
           FROM quest_conversion_transitions WHERE id = $1`,
        [oid(10)],
      );
      expect(res.rows[0].occurred_utc).toBe(instant);
    }
  });
});
