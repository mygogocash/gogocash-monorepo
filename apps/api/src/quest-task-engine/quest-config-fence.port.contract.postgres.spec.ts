import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { QUEST_TASK_V2_CANONICAL_FENCE_ID as FENCE_ID } from './quest-task-index.contract';
import {
  describeQuestConfigFencePortContract,
  FENCE_TEST_QUEST,
  type FenceFixtures,
  fenceFixtures,
  storedFreeze,
} from './quest-config-fence.port.contract';
import { PostgresQuestConfigFenceAdapter } from './quest-config-fence.postgres.adapter';
import {
  utcDateBind,
  utcDateOrNullBind,
} from './quest-task-engine.postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-config-fence postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const DUMMY_USER_ID = '68bf99fed9667685c16376aa';
const DUMMY_QUEST_ID = '68bf99fed9667685c16376bb';

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quest_source_config_fence AS
    SELECT (1 / 0)::text AS id, (1 / 0)::text AS fence_key, 0::int AS revision, now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quests AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS reward_model,
           (1 / 0)::text AS publication_status,
           now() AS start_date,
           now() AS end_date,
           0::int AS config_revision,
           now() AS task_v2_state_frozen_at,
           0::int AS task_v2_state_frozen_revision,
           (1 / 0)::text AS task_v2_state_frozen_reason,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_task_progress AS
    SELECT (1 / 0)::text AS id, (1 / 0)::text AS quest_id
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".points AS
    SELECT (1 / 0)::text AS id, (1 / 0)::text AS idempotency_key
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_account_transitions AS
    SELECT (1 / 0)::text AS id, now() AS occurred_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_conversion_transitions AS
    SELECT (1 / 0)::text AS id, '{}'::jsonb AS "current", false AS quarantined
    WHERE (1 / 0) = 0;
  `);
}

async function seedFenceRows(
  executor: ReturnType<typeof toPgExecutor>,
  schema: string,
  rows: Partial<FenceFixtures>,
): Promise<void> {
  const fencesTable = pgTable('quest_source_config_fence', schema);
  const questsTable = pgTable('quests', schema);
  const progressTable = pgTable('quest_task_progress', schema);
  const pointsTable = pgTable('points', schema);
  const accountTransitionsTable = pgTable('quest_account_transitions', schema);
  const conversionTransitionsTable = pgTable(
    'quest_conversion_transitions',
    schema,
  );

  for (const fence of rows.fences ?? []) {
    await executor.execute(pgSql`
      INSERT INTO ${fencesTable} (id, fence_key, revision)
      VALUES (${fence._id}, ${fence.fence_key}, ${fence.revision})
    `);
  }
  for (const quest of rows.quests ?? []) {
    await executor.execute(pgSql`
      INSERT INTO ${questsTable} (
        id,
        reward_model,
        publication_status,
        start_date,
        end_date,
        config_revision,
        task_v2_state_frozen_at,
        task_v2_state_frozen_revision,
        task_v2_state_frozen_reason
      ) VALUES (
        ${quest._id},
        ${quest.reward_model},
        ${quest.publication_status ?? null},
        ${utcDateBind(quest.start_date)},
        ${utcDateBind(quest.end_date)},
        ${quest.config_revision ?? null},
        ${utcDateOrNullBind(quest.task_v2_state_frozen_at)},
        ${quest.task_v2_state_frozen_revision ?? null},
        ${quest.task_v2_state_frozen_reason ?? null}
      )
    `);
  }
  for (const progress of rows.progress ?? []) {
    const id = new Types.ObjectId().toHexString();
    await executor.execute(pgSql`
      INSERT INTO ${progressTable} (
        id,
        quest_id,
        task_key,
        progress_scope_key,
        beneficiary_user_id,
        task_type,
        current_value,
        target_value,
        completed,
        active_award,
        award_epoch,
        active_awarded_points,
        active_gogopass_bonus_points,
        cap_reached,
        config_revision
      ) VALUES (
        ${id},
        ${progress.quest_id},
        ${`task-${id}`},
        ${`scope-${id}`},
        ${DUMMY_USER_ID},
        'purchase_count',
        0,
        1,
        false,
        false,
        0,
        0,
        0,
        false,
        1
      )
    `);
  }
  for (const point of rows.points ?? []) {
    const id = new Types.ObjectId().toHexString();
    await executor.execute(pgSql`
      INSERT INTO ${pointsTable} (
        id,
        user_id,
        user_id_kind,
        point,
        type,
        action,
        idempotency_key
      ) VALUES (${id}, ${DUMMY_USER_ID}, 'objectid', 10, 'add', 'quest_task_v2', ${point.idempotency_key})
    `);
  }
  for (const account of rows.accounts ?? []) {
    const id = new Types.ObjectId().toHexString();
    await executor.execute(pgSql`
      INSERT INTO ${accountTransitionsTable} (
        id,
        transition_id,
        user_id,
        version,
        registration_source,
        occurred_at,
        payload_hash
      ) VALUES (${id}, ${`account:${id}:created:v1`}, ${id}, 1, 'firebase_google', ${utcDateBind(account.occurred_at)}, 'hash')
    `);
  }
  for (const conversion of rows.conversions ?? []) {
    const id = new Types.ObjectId().toHexString();
    await executor.execute(pgSql`
      INSERT INTO ${conversionTransitionsTable} (
        id,
        transition_id,
        source,
        provider_account,
        provider_conversion_id,
        transition_version,
        to_status,
        event_type,
        occurred_at,
        ordering_key,
        payload_hash,
        "current",
        quarantined
      ) VALUES (
        ${id},
        ${`conv:${id}:v1`},
        'involve',
        'acct',
        ${id},
        1,
        'pending',
        'pending',
        ${utcDateBind(conversion.current.datetime_conversion)},
        ${`000001:${id}`},
        'hash',
        ${JSON.stringify({
          datetime_conversion:
            conversion.current.datetime_conversion.toISOString(),
        })}::jsonb,
        ${conversion.quarantined ?? false}
      )
    `);
  }
}

describePostgres('PostgresQuestConfigFenceAdapter on PostgreSQL 19', () => {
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
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (getPool: () => Pool = () => pool, useDirect = false) => ({
    port: () => new PostgresQuestConfigFenceAdapter(getPool(), schema),
    reset: async (overrides: Partial<FenceFixtures> = {}) => {
      await getPool().query(`
          TRUNCATE
            "${schema}".quest_source_config_fence,
            "${schema}".quests,
            "${schema}".quest_task_progress,
            "${schema}".points,
            "${schema}".quest_account_transitions,
            "${schema}".quest_conversion_transitions
          CASCADE
        `);
      await seedFenceRows(toPgExecutor(getPool()), schema, {
        ...fenceFixtures(),
        ...overrides,
      });
    },
    run: async <T>(work: (tx: TransactionToken) => Promise<T>): Promise<T> => {
      const adapter = useDirect
        ? new DirectPgTransactionAdapter(getPool())
        : new PostgresTransactionAdapter(getPool());
      return adapter.run(work);
    },
    insert: async (rows: Partial<FenceFixtures>, tx: TransactionToken) => {
      await seedFenceRows(postgresExecutorOf(tx), schema, rows);
    },
    storedFences: async () => {
      const result = await getPool().query<{
        id: string;
        fence_key: string;
        revision: number;
      }>(
        `SELECT id, fence_key, revision FROM "${schema}".quest_source_config_fence ORDER BY id ASC`,
      );
      return result.rows.map((row) => ({
        _id: row.id,
        fence_key: row.fence_key,
        revision: row.revision,
      }));
    },
    storedFreeze: async (id: string) => {
      const result = await getPool().query<{
        frozen_at_iso: string | null;
        frozen_revision: number | null;
        frozen_reason: string | null;
      }>(
        `
          SELECT
            to_char(task_v2_state_frozen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS frozen_at_iso,
            task_v2_state_frozen_revision AS frozen_revision,
            task_v2_state_frozen_reason AS frozen_reason
          FROM "${schema}".quests
          WHERE id = $1
          LIMIT 1
          `,
        [id],
      );
      const row = result.rows[0];
      if (!row) return null;
      return storedFreeze({
        task_v2_state_frozen_at: row.frozen_at_iso
          ? new Date(row.frozen_at_iso)
          : undefined,
        task_v2_state_frozen_revision: row.frozen_revision ?? undefined,
        task_v2_state_frozen_reason: row.frozen_reason ?? undefined,
      });
    },
    capabilities: { omitFrozenAtNull: true },
  });

  describeQuestConfigFencePortContract(
    'PostgresQuestConfigFenceAdapter (PostgresTransactionAdapter)',
    () => harness(() => pool, false),
  );

  describeQuestConfigFencePortContract(
    'PostgresQuestConfigFenceAdapter (DirectPgTransactionAdapter)',
    () => harness(() => pool, true),
  );

  describeZones(`with database TimeZone=${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeQuestConfigFencePortContract(
      `PostgresQuestConfigFenceAdapter (${ZONE})`,
      () => harness(() => zonePool, false),
    );
  });

  it('rejects every operation on broken schema views without returning false or empty', async () => {
    const broken = new PostgresQuestConfigFenceAdapter(pool, brokenSchema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const now = new Date('2026-08-15T00:00:00.000Z');
    const questOid = new Types.ObjectId(FENCE_TEST_QUEST);
    const calls: Array<(tx: TransactionToken) => Promise<unknown>> = [
      (tx) => broken.readSourceFence(tx),
      (tx) => broken.advanceSourceFence(4, tx),
      (tx) => broken.findFreezeCandidates(now, tx),
      (tx) => broken.freezeQuest(questOid, 4, now, now, tx),
      (tx) => broken.readConfigWindow(new Types.ObjectId(DUMMY_QUEST_ID), tx),
      (tx) => broken.hasProgress(questOid, tx),
      (tx) => broken.hasAward(FENCE_ID, tx),
      (tx) => broken.hasAccountSource(now, now, tx),
      (tx) => broken.hasConversionSource(now, now, tx),
    ];
    for (const call of calls) {
      await expect(txAdapter.run(call)).rejects.toThrow();
    }
  });
});
