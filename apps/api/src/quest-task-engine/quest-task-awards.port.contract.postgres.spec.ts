import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionPort } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeQuestTaskAwardsPortContract,
  type AwardTable,
  type QuestTaskAwardsContractHarness,
} from './quest-task-awards.port.contract';
import {
  insertAwardRow,
  pgTableNameForAwardTable,
  PostgresQuestTaskAwardsAdapter,
  readAllAwardRows,
} from './quest-task-awards.postgres.adapter';

const ZONE = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-task-awards postgres spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const ALL_TABLES: readonly AwardTable[] = [
  'users',
  'ingestions',
  'progress',
  'points',
  'contributions',
  'conversions',
  'quests',
  'memberships',
  'claims',
  'brands',
  'offers',
];

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  const stmts = ALL_TABLES.map((table) => {
    const rel = pgTableNameForAwardTable(table);
    return `
      CREATE VIEW "${brokenSchema}"."${rel}" AS
      SELECT * FROM "${schema}"."${rel}" WHERE (SELECT 1 / 0) = 1
      UNION ALL
      SELECT * FROM "${schema}"."${rel}" WHERE false;
    `;
  });
  await pool.query(stmts.join('\n'));
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection & Pick<Pool, 'connect'> {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: (async () => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return client;
      } catch (error) {
        client.release();
        throw error;
      }
    }) as Pool['connect'],
  };
}

describePostgres('PostgresQuestTaskAwardsAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let schemaPool: PgConnection & Pick<Pool, 'connect'>;
  let brokenPool: PgConnection & Pick<Pool, 'connect'>;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('questtaskawards');
    brokenSchema = await server.createSchema('questtaskawardsbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
    schemaPool = makeSchemaPool(pool, schema);
    brokenPool = makeSchemaPool(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = (
    txFactory: (conn: PgConnection & Pick<Pool, 'connect'>) => TransactionPort,
    getConn: () => PgConnection & Pick<Pool, 'connect'> = () => schemaPool,
  ): QuestTaskAwardsContractHarness => ({
    port: () => new PostgresQuestTaskAwardsAdapter(getConn(), schema),
    transactions: () => txFactory(getConn()),
    reset: async () => {
      const names = ALL_TABLES.map(
        (t) => `"${schema}"."${pgTableNameForAwardTable(t)}"`,
      ).join(', ');
      await pool.query(`TRUNCATE ${names} CASCADE`);
    },
    seed: async (table, row) => {
      await insertAwardRow(toPgExecutor(pool), schema, table, row);
    },
    stored: async (table) => {
      return readAllAwardRows(toPgExecutor(pool), schema, table);
    },
    brokenPort: () =>
      new PostgresQuestTaskAwardsAdapter(brokenPool, brokenSchema),
    refuse: async (table, run) => {
      const rel = pgTableNameForAwardTable(table);
      const fn = `"${schema}".test_refuse_${rel}_fn`;
      const trig = `test_refuse_${rel}`;
      await pool.query(`
          CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
          BEGIN
            RAISE EXCEPTION 'injected test refusal on ${rel}' USING ERRCODE = 'P0001';
          END;
          $$ LANGUAGE plpgsql;

          CREATE TRIGGER ${trig}
          BEFORE INSERT OR UPDATE ON "${schema}"."${rel}"
          FOR EACH ROW
          EXECUTE FUNCTION ${fn}();
        `);
      try {
        await run();
      } finally {
        await pool
          .query(
            `
              DROP TRIGGER IF EXISTS ${trig} ON "${schema}"."${rel}";
              DROP FUNCTION IF EXISTS ${fn}();
            `,
          )
          .catch(() => undefined);
      }
    },
  });

  describeQuestTaskAwardsPortContract(
    'PostgresQuestTaskAwardsAdapter (PostgresTransactionAdapter, PostgreSQL 19)',
    () => makeHarness((conn) => new PostgresTransactionAdapter(conn as never)),
  );

  describeQuestTaskAwardsPortContract(
    'PostgresQuestTaskAwardsAdapter (DirectPgTransactionAdapter, PostgreSQL 19)',
    () => makeHarness((conn) => new DirectPgTransactionAdapter(conn)),
  );

  describeZones(`when session TimeZone is ${ZONE}`, () => {
    describeQuestTaskAwardsPortContract(
      `PostgresQuestTaskAwardsAdapter (${ZONE})`,
      () =>
        makeHarness(
          (conn) => new PostgresTransactionAdapter(conn as never),
          () => makeSchemaPool(pool, schema, ZONE),
        ),
    );
  });

  describe('PostgreSQL compat-marker guards (#578)', () => {
    it('strips quest_task_award_lock_seq and updatedAt markers on userUpdateOne lock, honors users.stored_null_keys, and decodes offers markers', async () => {
      const harness = makeHarness(
        (conn) => new PostgresTransactionAdapter(conn as never),
      );
      await harness.reset();
      const port = harness.port();

      const USER_ID = '6466c0000000000000000301';
      const USER_LOCK_ID = '6466c0000000000000000305';
      const KEPT_ID = '6466c0000000000000000302';
      await pool.query(
        `
        INSERT INTO "${schema}".users (
          id, id_firebase, merged_into_user_id, quest_task_award_lock_seq,
          stored_null_keys, extra
        ) VALUES (
          $1, $1, $3, NULL,
          ARRAY['merged_into_user_id']::text[],
          NULL
        ), (
          $2, $2, NULL, NULL,
          ARRAY['merged_into_user_id', 'quest_task_award_lock_seq', 'updatedAt', 'updated_at']::text[],
          '{"__null_keys":["quest_task_award_lock_seq","updatedAt"]}'::jsonb
        )
        `,
        [USER_ID, USER_LOCK_ID, KEPT_ID],
      );

      await expect(
        port.refuseMerged(new Types.ObjectId(USER_ID), null),
      ).resolves.toBeUndefined();
      await expect(
        port.mergeLinkLoader(null)(new Types.ObjectId(USER_ID)),
      ).resolves.toMatchObject({ merged_into_user_id: null });

      await port.userUpdateOne(
        { _id: new Types.ObjectId(USER_LOCK_ID), merged_into_user_id: null },
        { $inc: { quest_task_award_lock_seq: 1 } },
        null,
      );
      const afterUser = await pool.query<{
        quest_task_award_lock_seq: string | null;
        stored_null_keys: string[] | null;
        extra: Record<string, unknown> | null;
      }>(
        `SELECT quest_task_award_lock_seq::text, stored_null_keys, extra FROM "${schema}".users WHERE id = $1`,
        [USER_LOCK_ID],
      );
      expect(afterUser.rows[0]?.quest_task_award_lock_seq).toBe('1');
      expect(afterUser.rows[0]?.stored_null_keys).toEqual([
        'merged_into_user_id',
      ]);
      expect(afterUser.rows[0]?.extra?.__null_keys ?? []).toEqual([]);

      const OFFER_ID = '6466c0000000000000000303';
      const QUEST_ID = '6466c0000000000000000304';
      await pool.query(
        `
        INSERT INTO "${schema}".offers (
          id, offer_id, offer_id_kind, offer_id_raw,
          offer_name, disabled, disabled_text,
          brand_id, brand_id_kind, brand_id_raw,
          stored_null_keys
        ) VALUES (
          $1, NULL, 'raw', '{"raw":"OFF-99"}'::jsonb,
          'Compat Shop', NULL, 'off',
          NULL, 'raw', '{"raw":"legacy-brand"}'::jsonb,
          ARRAY['logo']::text[]
        )
        `,
        [OFFER_ID],
      );
      await insertAwardRow(toPgExecutor(pool), schema, 'quests', {
        _id: new Types.ObjectId(QUEST_ID),
        title: 'Compat Quest',
        status: 'active',
        start_date: new Date('2026-10-01T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
        tasks: [{ task_key: 't1', offer: new Types.ObjectId(OFFER_ID) }],
      });

      const quests = (await port.customerQuests({})) as Array<{
        tasks: Array<{ offer: Record<string, unknown> }>;
      }>;
      expect(quests[0]?.tasks[0]?.offer).toMatchObject({
        offer_id: { raw: 'OFF-99' },
        disabled: 'off',
        brand_id: { raw: 'legacy-brand' },
        logo: null,
      });

      // #622: users.merged_into_user_id_raw stores & decodes raw JSONB scalars directly (no { value } wrapper),
      // failing closed on '"not-an-id"'::jsonb and falsy JSONB scalars ('""', '0', 'false').
      const RAW_STR_USER = '6466c0000000000000000311';
      const RAW_EMPTY_USER = '6466c0000000000000000312';
      const RAW_ZERO_USER = '6466c0000000000000000313';
      const RAW_FALSE_USER = '6466c0000000000000000314';
      await pool.query(
        `
        INSERT INTO "${schema}".users (
          id, id_firebase, merged_into_user_id, merged_into_user_id_raw
        ) VALUES
          ($1, $1, NULL, '"not-an-id"'::jsonb),
          ($2, $2, NULL, '""'::jsonb),
          ($3, $3, NULL, '0'::jsonb),
          ($4, $4, NULL, 'false'::jsonb)
        `,
        [RAW_STR_USER, RAW_EMPTY_USER, RAW_ZERO_USER, RAW_FALSE_USER],
      );
      await expect(
        port.refuseMerged(new Types.ObjectId(RAW_STR_USER), null),
      ).rejects.toThrow(ConflictException);
      await expect(
        port.mergeLinkLoader(null)(new Types.ObjectId(RAW_STR_USER)),
      ).resolves.toMatchObject({ merged_into_user_id: 'not-an-id' });
      for (const [idHex, expectedVal] of [
        [RAW_EMPTY_USER, ''],
        [RAW_ZERO_USER, 0],
        [RAW_FALSE_USER, false],
      ] as const) {
        await expect(
          port.refuseMerged(new Types.ObjectId(idHex), null),
        ).rejects.toThrow(ConflictException);
        await expect(
          port.mergeLinkLoader(null)(new Types.ObjectId(idHex)),
        ).resolves.toMatchObject({ merged_into_user_id: expectedVal });
      }

      const WRITTEN_RAW_USER = '6466c0000000000000000315';
      await insertAwardRow(toPgExecutor(pool), schema, 'users', {
        _id: new Types.ObjectId(WRITTEN_RAW_USER),
        id_firebase: WRITTEN_RAW_USER,
        merged_into_user_id: 'not-an-id',
      });
      const rawStored = await pool.query<{ raw: unknown }>(
        `SELECT merged_into_user_id_raw AS raw FROM "${schema}".users WHERE id = $1`,
        [WRITTEN_RAW_USER],
      );
      expect(rawStored.rows[0]?.raw).toBe('not-an-id');
      await expect(
        port.refuseMerged(new Types.ObjectId(WRITTEN_RAW_USER), null),
      ).rejects.toThrow(ConflictException);
    });
  });
});
