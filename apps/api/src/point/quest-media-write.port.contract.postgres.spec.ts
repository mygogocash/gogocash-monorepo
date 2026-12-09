import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import {
  COMMAND_SELECT_COLUMNS,
  hexIdOf,
  isoOrNull,
  rowToCommand,
  type QuestMediaCommandPgRow,
} from './quest-media-postgres.mapper';
import { QuestMediaWritePostgresAdapter } from './quest-media-write.postgres.adapter';
import { describeQuestMediaWritePortContract } from './quest-media-write.port.contract';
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
  console.warn(`[quest-media-write postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

async function createBrokenWriteViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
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
  const nullKeys: string[] = [];
  if ('lease_expires_at' in row && row.lease_expires_at === null) {
    nullKeys.push('lease_expires_at');
  }
  const extra = nullKeys.length > 0 ? { __null_keys: nullKeys } : null;
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('quest_media_write_commands', schema)} (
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
      ${typeof row.__v === 'number' ? row.__v : null},
      ${extra ? JSON.stringify(extra) : null}::jsonb
    )
  `);
}

describePostgres('QuestMediaWritePostgresAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let txAdapter: PostgresTransactionAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenWriteViews(pool, schema, brokenSchema);
    txAdapter = new PostgresTransactionAdapter(pool);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async () => {
    const exec = toPgExecutor(pool);
    await exec.execute(
      pgSql`DELETE FROM ${pgTable('quest_media_write_commands', schema)}`,
    );
    await exec.execute(pgSql`DELETE FROM ${pgTable('quests', schema)}`);
  };

  describeQuestMediaWritePortContract('PostgreSQL', () => ({
    port: () => new QuestMediaWritePostgresAdapter(pool, schema),
    brokenPort: () => new QuestMediaWritePostgresAdapter(pool, brokenSchema),
    refusal: () => expect.objectContaining({ code: expect.any(String) }),
    reset,
    async seed(...rows) {
      for (const row of rows) {
        await seedCommandRow(pool, schema, row);
      }
    },
    async stored() {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<QuestMediaCommandPgRow>(pgSql`
        SELECT ${COMMAND_SELECT_COLUMNS}
        FROM ${pgTable('quest_media_write_commands', schema)}
        ORDER BY id ASC
      `);
      return rows.map((row) => rowToCommand(row) as unknown as Row);
    },
    async seedQuests(...rows) {
      const exec = toPgExecutor(pool);
      const base = Date.now();
      for (const [idx, row] of rows.entries()) {
        await insertQuestRow(exec, pgTable('quests', schema), row, {
          timestampsIfAbsent: new Date(base + idx * 10),
        });
      }
    },
    async storedQuests() {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<QuestPgRow>(pgSql`
        SELECT ${QUEST_SELECT_COLUMNS}
        FROM ${pgTable('quests', schema)}
        ORDER BY created_at ASC NULLS LAST, id ASC
      `);
      return rows.map((row) => rowToQuest(row));
    },
    transact: (fn) => txAdapter.run(fn),
  }));

  describeZones(
    'lease expiry and economic start_date fence under America/New_York',
    () => {
      it('enforces start_date > now in UTC regardless of session timezone', async () => {
        await reset();
        const questId = new Types.ObjectId('6561c0000000000000000001');
        const exec = toPgExecutor(pool);
        await insertQuestRow(exec, pgTable('quests', schema), {
          _id: questId,
          campaign_revision: 1,
          config_revision: 1,
          start_date: new Date('2099-06-01T00:00:00.000Z'),
          end_date: new Date('2099-06-30T23:59:59.000Z'),
        });

        const committed = await withSessionTimeZone(
          'America/New_York',
          async () => {
            const tzPool = server.newPool(2);
            const tzTx = new PostgresTransactionAdapter(tzPool);
            try {
              const adapter = new QuestMediaWritePostgresAdapter(
                tzPool,
                schema,
              );
              return await tzTx.run((tx) =>
                adapter.commitQuestMedia(
                  {
                    requestKey: 'req-tz',
                    attemptToken: 'att-tz',
                    questId,
                    expectedRevision: 1,
                    expectedConfigRevision: 1,
                    economicChange: true,
                    requireDraftPublication: false,
                    taskV2EconomicChange: false,
                    assets: [],
                    questPatch: { title: 'Updated in NY TZ' },
                  },
                  tx,
                ),
              );
            } finally {
              await tzPool.end();
            }
          },
        );
        expect(committed).not.toBe('stale');
      });
    },
  );
});
