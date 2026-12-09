import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import {
  CLEANUP_SELECT_COLUMNS,
  COMMAND_SELECT_COLUMNS,
  hexIdOf,
  isoOrNull,
  rowToCleanup,
  rowToCommand,
  type QuestMediaCleanupPgRow,
  type QuestMediaCommandPgRow,
} from './quest-media-postgres.mapper';
import { QuestMediaQaPostgresAdapter } from './quest-media-qa.postgres.adapter';
import { describeQuestMediaQaPortContract } from './quest-media-qa.port.contract';
import {
  insertQuestRow,
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  type QuestPgRow,
} from './quest-postgres.mapper';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-media-qa postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

async function createBrokenQaViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quest_media_cleanup AS
    SELECT t.* FROM "${schema}".quest_media_cleanup AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
    CREATE VIEW "${brokenSchema}".quest_media_write_commands AS
    SELECT t.* FROM "${schema}".quest_media_write_commands AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
    CREATE VIEW "${brokenSchema}".quests AS
    SELECT t.* FROM "${schema}".quests AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
  `);
}

async function seedCommandRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const id = row._id
    ? hexIdOf(row._id, '_id')
    : randomBytes(12).toString('hex');
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('quest_media_write_commands', schema)} (
      id, request_key, payload_hash, quest_id, expected_revision,
      expected_config_revision, economic_change, task_v2_economic_change,
      status, attempt_token, lease_expires_at, attempts,
      planned_assets, superseded_assets, committed_revision,
      replacement_cleanup_completed_at, qa_marker, qa_cleanup_nonce_hash,
      qa_cleanup_objects_deleted_at, last_error, created_at, updated_at, version
    ) VALUES (
      ${id},
      ${String(row.request_key)},
      ${String(row.payload_hash ?? 'hash-default')},
      ${hexIdOf(row.quest_id, 'quest_id')},
      ${Number(row.expected_revision ?? 0)},
      ${row.expected_config_revision === undefined || row.expected_config_revision === null ? null : Number(row.expected_config_revision)},
      ${typeof row.economic_change === 'boolean' ? row.economic_change : null},
      ${typeof row.task_v2_economic_change === 'boolean' ? row.task_v2_economic_change : null},
      ${String(row.status)},
      ${String(row.attempt_token ?? 'att-default')},
      ${isoOrNull(row.lease_expires_at)}::timestamptz,
      ${row.attempts === undefined || row.attempts === null ? 1 : Number(row.attempts)},
      ${JSON.stringify(row.planned_assets ?? [])}::jsonb,
      ${JSON.stringify(row.superseded_assets ?? [])}::jsonb,
      ${row.committed_revision === undefined || row.committed_revision === null ? null : Number(row.committed_revision)},
      ${isoOrNull(row.replacement_cleanup_completed_at)}::timestamptz,
      ${row.qa_marker === undefined || row.qa_marker === null ? null : String(row.qa_marker)},
      ${row.qa_cleanup_nonce_hash === undefined || row.qa_cleanup_nonce_hash === null ? null : String(row.qa_cleanup_nonce_hash)},
      ${isoOrNull(row.qa_cleanup_objects_deleted_at)}::timestamptz,
      ${row.last_error === undefined || row.last_error === null ? null : String(row.last_error)},
      ${isoOrNull(row.createdAt)}::timestamptz,
      ${isoOrNull(row.updatedAt)}::timestamptz,
      ${typeof row.__v === 'number' ? row.__v : null}
    )
  `);
}

async function seedCleanupRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const id = row._id
    ? hexIdOf(row._id, '_id')
    : randomBytes(12).toString('hex');
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('quest_media_cleanup', schema)} (
      id, quest_id, cleanup_key, payload_hash, replacement_revision,
      reason, asset, status, attempts, worker_token, lease_expires_at,
      last_error, deleted_at, delete_confirm_after, initial_delete_completed_at,
      created_at, updated_at, version
    ) VALUES (
      ${id},
      ${hexIdOf(row.quest_id, 'quest_id')},
      ${String(row.cleanup_key)},
      ${String(row.payload_hash ?? 'hash-default')},
      ${Number(row.replacement_revision ?? 0)},
      ${String(row.reason ?? 'replaced')},
      ${JSON.stringify(row.asset ?? {})}::jsonb,
      ${String(row.status)},
      ${row.attempts === undefined || row.attempts === null ? 0 : Number(row.attempts)},
      ${row.worker_token === undefined || row.worker_token === null ? null : String(row.worker_token)},
      ${isoOrNull(row.lease_expires_at)}::timestamptz,
      ${row.last_error === undefined || row.last_error === null ? null : String(row.last_error)},
      ${isoOrNull(row.deleted_at)}::timestamptz,
      ${isoOrNull(row.delete_confirm_after)}::timestamptz,
      ${isoOrNull(row.initial_delete_completed_at)}::timestamptz,
      ${isoOrNull(row.createdAt)}::timestamptz,
      ${isoOrNull(row.updatedAt)}::timestamptz,
      ${typeof row.__v === 'number' ? row.__v : null}
    )
  `);
}

describePostgres('QuestMediaQaPostgresAdapter on PostgreSQL', () => {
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
    await createBrokenQaViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async () => {
    const exec = toPgExecutor(pool);
    await exec.execute(
      pgSql`DELETE FROM ${pgTable('quest_media_cleanup', schema)}`,
    );
    await exec.execute(
      pgSql`DELETE FROM ${pgTable('quest_media_write_commands', schema)}`,
    );
    await exec.execute(pgSql`DELETE FROM ${pgTable('quests', schema)}`);
  };

  describeQuestMediaQaPortContract('PostgreSQL', () => ({
    port: () => new QuestMediaQaPostgresAdapter(pool, schema),
    brokenPort: () => new QuestMediaQaPostgresAdapter(pool, brokenSchema),
    refusal: (operation) =>
      operation === 'read' ? { code: '22012' } : { code: '55000' },
    reset,
    async seed(rows) {
      for (const row of rows.commands ?? []) {
        await seedCommandRow(pool, schema, row);
      }
      const exec = toPgExecutor(pool);
      for (const row of rows.quests ?? []) {
        await insertQuestRow(exec, pgTable('quests', schema), row);
      }
      for (const row of rows.tombstones ?? []) {
        await seedCleanupRow(pool, schema, row);
      }
    },
    async stored() {
      const exec = toPgExecutor(pool);
      const [commands, quests, tombstones] = await Promise.all([
        exec.query<QuestMediaCommandPgRow>(pgSql`
          SELECT ${COMMAND_SELECT_COLUMNS}
          FROM ${pgTable('quest_media_write_commands', schema)}
          ORDER BY id ASC
        `),
        exec.query<QuestPgRow>(pgSql`
          SELECT ${QUEST_SELECT_COLUMNS}
          FROM ${pgTable('quests', schema)}
          ORDER BY id ASC
        `),
        exec.query<QuestMediaCleanupPgRow>(pgSql`
          SELECT ${CLEANUP_SELECT_COLUMNS}
          FROM ${pgTable('quest_media_cleanup', schema)}
          ORDER BY id ASC
        `),
      ]);
      return {
        commands: commands.map((row) => rowToCommand(row) as unknown as Row),
        quests: quests.map((row) => rowToQuest(row)),
        tombstones: tombstones.map(
          (row) => rowToCleanup(row) as unknown as Row,
        ),
      };
    },
  }));

  describeZones('UTC parity under America/New_York', () => {
    it('reads and updates QA commands and tombstones consistently under America/New_York', async () => {
      await reset();
      const questId = new Types.ObjectId('6561b0000000000000000001');
      await seedCommandRow(pool, schema, {
        request_key: 'qa-tz',
        quest_id: questId,
        command_kind: 'create',
        payload_hash: 'hash-1',
        expected_revision: 0,
        attempt_token: 'att-1',
        status: 'committed',
        qa_marker: 'qa-1',
      });
      const cmd = await withSessionTimeZone('America/New_York', async () => {
        const tzPool = server.newPool(1);
        try {
          return await new QuestMediaQaPostgresAdapter(
            tzPool,
            schema,
          ).committedQaCommand('qa-tz', questId, 'qa-1');
        } finally {
          await tzPool.end();
        }
      });
      expect(cmd?.request_key).toBe('qa-tz');
    });
  });
});
