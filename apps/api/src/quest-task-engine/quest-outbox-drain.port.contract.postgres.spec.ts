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

import {
  describeQuestOutboxDrainPortContract,
  type QuestOutboxDrainHarness,
} from './quest-outbox-drain.port.contract';
import { PostgresQuestOutboxDrainAdapter } from './quest-outbox-drain.postgres.adapter';
import {
  toObjectId,
  utcDateBind,
  utcDateOrNullBind,
} from './quest-task-engine.postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-outbox-drain postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quest_outbox AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source_type,
           (1 / 0)::text AS source_event_id,
           (1 / 0)::text AS aggregate_id,
           (1 / 0)::text AS event_type,
           1::int AS transition_version,
           now() AS occurred_at,
           '{}'::jsonb AS payload,
           (1 / 0)::text AS status,
           0::int AS attempts,
           (1 / 0)::text AS lease_token,
           now() AS lease_expires_at,
           now() AS available_at,
           now() AS completed_at,
           (1 / 0)::text AS last_error,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_event_ingestions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source_type,
           (1 / 0)::text AS source_event_id,
           (1 / 0)::text AS status,
           '{}'::jsonb AS outcome,
           (1 / 0)::text AS error_code,
           now() AS completed_at,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".points AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           0::double precision AS conversion_id,
           0::double precision AS point,
           (1 / 0)::text AS type,
           (1 / 0)::text AS action,
           (1 / 0)::text AS idempotency_key,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

function isPgStoreFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

describePostgres('PostgresQuestOutboxDrainAdapter on PostgreSQL 19', () => {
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

  const harness = (
    getPool: () => Pool = () => pool,
    useDirect = false,
  ): QuestOutboxDrainHarness => ({
    port: () => new PostgresQuestOutboxDrainAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresQuestOutboxDrainAdapter(getPool(), brokenSchema),
    isStoreFailure: isPgStoreFailure,
    reset: async () => {
      await getPool().query(`
          DROP TRIGGER IF EXISTS test_refuse_ingestion_insert
            ON "${schema}".quest_event_ingestions;
          DROP FUNCTION IF EXISTS "${schema}".test_refuse_ingestion_insert_fn();
          TRUNCATE
            "${schema}".quest_outbox,
            "${schema}".quest_event_ingestions,
            "${schema}".points
          CASCADE;
        `);
    },
    run: async <T>(work: (tx: TransactionToken) => Promise<T>): Promise<T> => {
      const adapter = useDirect
        ? new DirectPgTransactionAdapter(getPool())
        : new PostgresTransactionAdapter(getPool());
      return adapter.run(work);
    },
    insertOutbox: async (rows: Row[], tx?: TransactionToken) => {
      const exec = tx ? postgresExecutorOf(tx) : toPgExecutor(getPool());
      const table = pgTable('quest_outbox', schema);
      for (const row of rows) {
        await exec.execute(pgSql`
            INSERT INTO ${table} (
              id,
              source_type,
              source_event_id,
              aggregate_id,
              event_type,
              transition_version,
              occurred_at,
              payload,
              status,
              attempts,
              lease_token,
              lease_expires_at,
              available_at,
              completed_at,
              last_error,
              created_at,
              updated_at
            ) VALUES (
              ${hexId(row._id)},
              ${String(row.source_type)},
              ${String(row.source_event_id)},
              ${String(row.aggregate_id)},
              ${String(row.event_type)},
              ${Number(row.transition_version)},
              ${utcDateBind(row.occurred_at as Date)},
              ${JSON.stringify(row.payload ?? {})}::jsonb,
              ${String(row.status)},
              ${Number(row.attempts ?? 0)},
              ${(row.lease_token as string | undefined) ?? null},
              ${utcDateOrNullBind(row.lease_expires_at as Date | undefined)},
              ${utcDateOrNullBind(row.available_at as Date | undefined)},
              ${utcDateOrNullBind(row.completed_at as Date | undefined)},
              ${(row.last_error as string | undefined) ?? null},
              ${utcDateOrNullBind(row.createdAt as Date | undefined)},
              ${utcDateOrNullBind(row.updatedAt as Date | undefined)}
            )
          `);
      }
    },
    setLeaseToken: async (
      id: Types.ObjectId,
      token: string,
      tx: TransactionToken,
    ) => {
      const exec = postgresExecutorOf(tx);
      const table = pgTable('quest_outbox', schema);
      await exec.execute(pgSql`
          UPDATE ${table}
          SET lease_token = ${token}
          WHERE id = ${id.toHexString().toLowerCase()}
        `);
    },
    insertIngestions: async (rows: Row[], tx?: TransactionToken) => {
      const exec = tx ? postgresExecutorOf(tx) : toPgExecutor(getPool());
      const table = pgTable('quest_event_ingestions', schema);
      for (const row of rows) {
        await exec.execute(pgSql`
            INSERT INTO ${table} (
              id,
              source_type,
              source_event_id,
              status,
              outcome,
              error_code,
              completed_at,
              created_at,
              updated_at
            ) VALUES (
              ${hexId(row._id)},
              ${String(row.source_type)},
              ${String(row.source_event_id)},
              ${String(row.status)},
              ${row.outcome ? JSON.stringify(row.outcome) : null}::jsonb,
              ${(row.error_code as string | undefined) ?? null},
              ${utcDateOrNullBind(row.completed_at as Date | undefined)},
              ${utcDateOrNullBind(row.createdAt as Date | undefined)},
              ${utcDateOrNullBind(row.updatedAt as Date | undefined)}
            )
          `);
      }
    },
    insertPoints: async (rows: Row[]) => {
      const exec = toPgExecutor(getPool());
      const table = pgTable('points', schema);
      for (const row of rows) {
        const isOid = row.user_id instanceof Types.ObjectId;
        await exec.execute(pgSql`
            INSERT INTO ${table} (
              id,
              user_id,
              user_id_kind,
              conversion_id,
              point,
              type,
              action,
              idempotency_key
            ) VALUES (
              ${hexId(row._id)},
              ${isOid ? (row.user_id as Types.ObjectId).toHexString().toLowerCase() : String(row.user_id)},
              ${isOid ? 'objectid' : 'string'},
              ${row.conversion_id === undefined ? null : Number(row.conversion_id)},
              ${Number(row.point)},
              ${String(row.type)},
              ${String(row.action)},
              ${(row.idempotency_key as string | undefined) ?? null}
            )
          `);
      }
    },
    storedOutbox: async () => {
      const result = await getPool().query<{
        id: string;
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at_iso: string;
        payload: Record<string, unknown>;
        status: string;
        attempts: number;
        lease_token: string | null;
        lease_expires_at_iso: string | null;
        available_at_iso: string | null;
        completed_at_iso: string | null;
        last_error: string | null;
        created_at_iso: string | null;
      }>(`
          SELECT
            id,
            source_type,
            source_event_id,
            aggregate_id,
            event_type,
            transition_version,
            to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at_iso,
            payload,
            status,
            attempts,
            lease_token,
            to_char(lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS lease_expires_at_iso,
            to_char(available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS available_at_iso,
            to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS completed_at_iso,
            last_error,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso
          FROM "${schema}".quest_outbox
          ORDER BY id ASC
        `);
      return result.rows.map((row) => ({
        _id: toObjectId(row.id),
        source_type: row.source_type,
        source_event_id: row.source_event_id,
        aggregate_id: row.aggregate_id,
        event_type: row.event_type,
        transition_version: row.transition_version,
        occurred_at: new Date(row.occurred_at_iso),
        payload: row.payload,
        status: row.status,
        attempts: row.attempts,
        ...(row.lease_token !== null ? { lease_token: row.lease_token } : {}),
        ...(row.lease_expires_at_iso
          ? { lease_expires_at: new Date(row.lease_expires_at_iso) }
          : {}),
        ...(row.available_at_iso
          ? { available_at: new Date(row.available_at_iso) }
          : {}),
        ...(row.completed_at_iso
          ? { completed_at: new Date(row.completed_at_iso) }
          : {}),
        ...(row.last_error !== null ? { last_error: row.last_error } : {}),
        ...(row.created_at_iso
          ? { createdAt: new Date(row.created_at_iso) }
          : {}),
      }));
    },
    storedIngestions: async () => {
      const result = await getPool().query<{
        id: string;
        source_type: string;
        source_event_id: string;
        status: string;
        outcome: Record<string, unknown> | null;
        error_code: string | null;
        completed_at_iso: string | null;
        created_at_iso: string | null;
      }>(`
          SELECT
            id,
            source_type,
            source_event_id,
            status,
            outcome,
            error_code,
            to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS completed_at_iso,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso
          FROM "${schema}".quest_event_ingestions
          ORDER BY id ASC
        `);
      return result.rows.map((row) => ({
        _id: toObjectId(row.id),
        source_type: row.source_type,
        source_event_id: row.source_event_id,
        status: row.status,
        ...(row.outcome !== null ? { outcome: row.outcome } : {}),
        ...(row.error_code !== null ? { error_code: row.error_code } : {}),
        ...(row.completed_at_iso
          ? { completed_at: new Date(row.completed_at_iso) }
          : {}),
        ...(row.created_at_iso
          ? { createdAt: new Date(row.created_at_iso) }
          : {}),
      }));
    },
    storedIngestionsWithStamps: async () => {
      const result = await getPool().query<{
        id: string;
        source_type: string;
        source_event_id: string;
        status: string;
        outcome: Record<string, unknown> | null;
        error_code: string | null;
        completed_at_iso: string | null;
        created_at_iso: string | null;
        updated_at_iso: string | null;
      }>(`
          SELECT
            id,
            source_type,
            source_event_id,
            status,
            outcome,
            error_code,
            to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS completed_at_iso,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso
          FROM "${schema}".quest_event_ingestions
          ORDER BY id ASC
        `);
      return result.rows.map((row) => ({
        _id: toObjectId(row.id),
        source_type: row.source_type,
        source_event_id: row.source_event_id,
        status: row.status,
        ...(row.outcome !== null ? { outcome: row.outcome } : {}),
        ...(row.error_code !== null ? { error_code: row.error_code } : {}),
        ...(row.completed_at_iso
          ? { completed_at: new Date(row.completed_at_iso) }
          : {}),
        ...(row.created_at_iso
          ? { createdAt: new Date(row.created_at_iso) }
          : {}),
        ...(row.updated_at_iso
          ? { updatedAt: new Date(row.updated_at_iso) }
          : {}),
      }));
    },
    storedPoints: async () => {
      const result = await getPool().query<{
        id: string;
        user_id: string;
        user_id_kind: string;
        conversion_id: number | null;
        point: number;
        type: string;
        action: string;
        idempotency_key: string | null;
      }>(`
          SELECT id, user_id, user_id_kind, conversion_id, point, type, action, idempotency_key
          FROM "${schema}".points
          ORDER BY id ASC
        `);
      return result.rows.map((row) => ({
        _id: toObjectId(row.id),
        user_id:
          row.user_id_kind === 'objectid'
            ? toObjectId(row.user_id)
            : row.user_id,
        ...(row.conversion_id === null
          ? {}
          : { conversion_id: Number(row.conversion_id) }),
        point: Number(row.point),
        type: row.type,
        action: row.action,
        ...(row.idempotency_key !== null
          ? { idempotency_key: row.idempotency_key }
          : {}),
      }));
    },
    refuseNextIngestionUpsert: async (kind) => {
      const sqlState = kind === 'duplicate' ? '23505' : '57014';
      await getPool().query(`
          CREATE OR REPLACE FUNCTION "${schema}".test_refuse_ingestion_insert_fn()
          RETURNS trigger AS $$
          BEGIN
            RAISE EXCEPTION 'injected test refusal' USING ERRCODE = '${sqlState}';
          END;
          $$ LANGUAGE plpgsql;

          CREATE TRIGGER test_refuse_ingestion_insert
          BEFORE INSERT ON "${schema}".quest_event_ingestions
          FOR EACH ROW
          EXECUTE FUNCTION "${schema}".test_refuse_ingestion_insert_fn();
        `);
    },
    capabilities: {
      supportsExplicitNullAvailableAt: false,
      supportsBsonTypedSourceKey: false,
      usesNativeUpdatedAt: true,
      isOtherRefusalError: isPgStoreFailure,
    },
  });

  describeQuestOutboxDrainPortContract(
    'PostgresQuestOutboxDrainAdapter (PostgresTransactionAdapter)',
    () => harness(() => pool, false),
  );

  describeQuestOutboxDrainPortContract(
    'PostgresQuestOutboxDrainAdapter (DirectPgTransactionAdapter)',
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

    describeQuestOutboxDrainPortContract(
      `PostgresQuestOutboxDrainAdapter (${ZONE})`,
      () => harness(() => zonePool, false),
    );
  });
});
