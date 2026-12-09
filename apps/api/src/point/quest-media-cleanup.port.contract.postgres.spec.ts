import { randomBytes } from 'node:crypto';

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

import { QuestMediaCleanupPostgresAdapter } from './quest-media-cleanup.postgres.adapter';
import { describeQuestMediaCleanupPortContract } from './quest-media-cleanup.port.contract';
import {
  CLEANUP_SELECT_COLUMNS,
  hexIdOf,
  isoOrNull,
  rowToCleanup,
  type QuestMediaCleanupPgRow,
} from './quest-media-postgres.mapper';
import { insertQuestRow } from './quest-postgres.mapper';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-media-cleanup postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

async function createBrokenCleanupViews(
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

async function seedCleanupRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const cleanup = pgTable('quest_media_cleanup', schema);
  const id = row._id
    ? hexIdOf(row._id, '_id')
    : randomBytes(12).toString('hex');
  const questId = row.quest_id
    ? hexIdOf(row.quest_id, 'quest_id')
    : randomBytes(12).toString('hex');
  const known = new Set([
    '_id',
    'cleanup_key',
    'payload_hash',
    'quest_id',
    'replacement_revision',
    'asset',
    'reason',
    'status',
    'lease_expires_at',
    'worker_token',
    'delete_confirm_after',
    'initial_delete_completed_at',
    'deleted_at',
    'attempts',
    'last_error',
    'createdAt',
    'updatedAt',
    '__v',
  ]);
  const extra: Row = {};
  const nullKeys: string[] = [];
  for (const [k, v] of Object.entries(row)) {
    if (!known.has(k)) extra[k] = v;
  }
  for (const field of [
    'worker_token',
    'lease_expires_at',
    'last_error',
    'deleted_at',
    'delete_confirm_after',
    'initial_delete_completed_at',
  ]) {
    if (field in row && row[field] === null) nullKeys.push(field);
  }
  if (nullKeys.length > 0) extra.__null_keys = nullKeys;

  await exec.execute(pgSql`
    INSERT INTO ${cleanup} (
      id, quest_id, cleanup_key, payload_hash, replacement_revision,
      reason, asset, status, attempts, worker_token, lease_expires_at,
      last_error, deleted_at, delete_confirm_after, initial_delete_completed_at,
      created_at, updated_at, version, extra
    ) VALUES (
      ${id},
      ${questId},
      ${String(row.cleanup_key)},
      ${String(row.payload_hash ?? 'hash-default')},
      ${Number(row.replacement_revision)},
      ${String(row.reason)},
      ${JSON.stringify(row.asset ?? {})}::jsonb,
      ${String(row.status ?? 'uploading')},
      ${row.attempts === undefined || row.attempts === null ? 0 : Number(row.attempts)},
      ${row.worker_token === undefined || row.worker_token === null ? null : String(row.worker_token)},
      ${isoOrNull(row.lease_expires_at)}::timestamptz,
      ${row.last_error === undefined || row.last_error === null ? null : String(row.last_error)},
      ${isoOrNull(row.deleted_at)}::timestamptz,
      ${isoOrNull(row.delete_confirm_after)}::timestamptz,
      ${isoOrNull(row.initial_delete_completed_at)}::timestamptz,
      ${isoOrNull(row.createdAt)}::timestamptz,
      ${isoOrNull(row.updatedAt)}::timestamptz,
      ${typeof row.__v === 'number' ? row.__v : null},
      ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
    )
  `);
}

async function seedCommandRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const commands = pgTable('quest_media_write_commands', schema);
  const id = row._id
    ? hexIdOf(row._id, '_id')
    : randomBytes(12).toString('hex');
  const questId = row.quest_id
    ? hexIdOf(row.quest_id, 'quest_id')
    : randomBytes(12).toString('hex');
  const known = new Set([
    '_id',
    'request_key',
    'payload_hash',
    'quest_id',
    'expected_revision',
    'expected_config_revision',
    'economic_change',
    'task_v2_economic_change',
    'status',
    'attempt_token',
    'lease_expires_at',
    'attempts',
    'planned_assets',
    'superseded_assets',
    'committed_revision',
    'replacement_cleanup_completed_at',
    'qa_marker',
    'qa_cleanup_nonce_hash',
    'qa_cleanup_objects_deleted_at',
    'last_error',
    'createdAt',
    'updatedAt',
    '__v',
  ]);
  const extra: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (!known.has(k)) extra[k] = v;
  }
  await exec.execute(pgSql`
    INSERT INTO ${commands} (
      id, request_key, payload_hash, quest_id, expected_revision,
      expected_config_revision, economic_change, task_v2_economic_change,
      status, attempt_token, lease_expires_at, attempts,
      planned_assets, superseded_assets, committed_revision,
      replacement_cleanup_completed_at, qa_marker, qa_cleanup_nonce_hash,
      qa_cleanup_objects_deleted_at, last_error, created_at, updated_at, version, extra
    ) VALUES (
      ${id},
      ${String(row.request_key)},
      ${String(row.payload_hash ?? 'hash-default')},
      ${questId},
      ${Number(row.expected_revision ?? 0)},
      ${row.expected_config_revision === undefined || row.expected_config_revision === null ? null : Number(row.expected_config_revision)},
      ${typeof row.economic_change === 'boolean' ? row.economic_change : null},
      ${typeof row.task_v2_economic_change === 'boolean' ? row.task_v2_economic_change : null},
      ${String(row.status ?? 'uploading')},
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
      ${typeof row.__v === 'number' ? row.__v : null},
      ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
    )
  `);
}

describePostgres('QuestMediaCleanupPostgresAdapter on PostgreSQL', () => {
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
    await createBrokenCleanupViews(pool, schema, brokenSchema);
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

  describeQuestMediaCleanupPortContract('PostgreSQL', () => ({
    port: () => new QuestMediaCleanupPostgresAdapter(pool, schema),
    brokenPort: () => new QuestMediaCleanupPostgresAdapter(pool, brokenSchema),
    reset,
    async seed(rows) {
      for (const row of rows.tombstones ?? []) {
        await seedCleanupRow(pool, schema, row);
      }
      for (const row of rows.commands ?? []) {
        await seedCommandRow(pool, schema, row);
      }
      const exec = toPgExecutor(pool);
      for (const row of rows.quests ?? []) {
        await insertQuestRow(exec, pgTable('quests', schema), row);
      }
    },
    async storedTombstones() {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<QuestMediaCleanupPgRow>(pgSql`
        SELECT ${CLEANUP_SELECT_COLUMNS}
        FROM ${pgTable('quest_media_cleanup', schema)}
        ORDER BY id ASC
      `);
      return rows.map((row) => rowToCleanup(row) as unknown as Row);
    },
  }));

  describeZones('lease boundary parity under America/New_York', () => {
    it('claims and returns due tombstones using UTC instants', async () => {
      await reset();
      const now = new Date('2026-10-15T12:00:00.000Z');
      await seedCleanupRow(pool, schema, {
        cleanup_key: 'tz-check',
        quest_id: '6561a0000000000000000001',
        replacement_revision: 1,
        asset: {
          kind: 'banner',
          object_key: 'k1',
          url: 'https://cdn.example/1.png',
        },
        reason: 'replaced-after-commit',
        status: 'pending',
        lease_expires_at: new Date(now.getTime() - 1000),
        attempts: 0,
      });

      const due = await withSessionTimeZone('America/New_York', async () => {
        const tzPool = server.newPool(1);
        try {
          return await new QuestMediaCleanupPostgresAdapter(
            tzPool,
            schema,
          ).dueTombstones(10);
        } finally {
          await tzPool.end();
        }
      });
      expect(due).toHaveLength(1);
      expect(due[0].cleanup_key).toBe('tz-check');
    });
  });
});
