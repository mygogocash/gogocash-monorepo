import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describePolicyMediaCleanupPortContract } from './policy-media-cleanup.port.contract';
import { PostgresPolicyMediaCleanupAdapter } from './policy-media-cleanup.postgres.adapter';
import {
  decodeJsonValue,
  decodeLifecycleCommandRow,
  decodeWriteCommandRow,
  fromUtcIso,
  jsonParam,
  LIFECYCLE_COMMAND_SELECT,
  toIdHex,
  toIsoUtc,
  utcCol,
  WRITE_COMMAND_SELECT,
  type Row,
} from './policy-postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[policy-media-cleanup postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const CLEANUP_SELECT = pgSql`id, category_id, owner_type, owner_id, request_key, payload_hash, attempt_token, reason, asset, status, attempts, reconciliation_required, worker_token, ${utcCol('lease_expires_at')}, last_error, ${utcCol('deleted_at')}`;

function decodeCleanupStoredRow(row: Row): Row {
  const out: Row = {
    _id: String(row.id),
    request_key: String(row.request_key),
    payload_hash: String(row.payload_hash),
    attempt_token: String(row.attempt_token),
    reason: row.reason,
    asset: decodeJsonValue(row.asset),
    status: row.status,
    attempts: Number(row.attempts),
  };
  if (row.category_id !== null && row.category_id !== undefined) {
    out.category_id = String(row.category_id);
  }
  if (row.owner_type !== null && row.owner_type !== undefined) {
    out.owner_type = row.owner_type;
  }
  if (row.owner_id !== null && row.owner_id !== undefined) {
    out.owner_id = String(row.owner_id);
  }
  if (
    row.reconciliation_required !== null &&
    row.reconciliation_required !== undefined
  ) {
    out.reconciliation_required = Boolean(row.reconciliation_required);
  }
  if (row.worker_token !== null && row.worker_token !== undefined) {
    out.worker_token = row.worker_token;
  }
  const leaseAt = fromUtcIso(row.lease_expires_at);
  if (leaseAt !== undefined) out.lease_expires_at = leaseAt;
  if (row.last_error !== null && row.last_error !== undefined) {
    out.last_error = row.last_error;
  }
  const deletedAt = fromUtcIso(row.deleted_at);
  if (deletedAt !== undefined) out.deleted_at = deletedAt;
  return out;
}

async function applyCleanupSchema(pool: Pool, schema: string): Promise<void> {
  for (const file of [
    '0005_core_users.sql',
    '0024_categories.sql',
    '0032_brands.sql',
    '0033_offers.sql',
    '0046_policy_tables.sql',
  ]) {
    await applyMigrationFile(pool, file, schema);
  }
}

async function createBrokenCleanupViews(
  pool: Pool,
  schema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${schema}".policy_media_cleanup AS
    SELECT id, request_key, payload_hash, attempt_token, reason, asset, status,
           attempts, reconciliation_required, worker_token, lease_expires_at,
           last_error, deleted_at, category_id, owner_type, owner_id
    FROM (
      SELECT ''::text AS id, ''::text AS request_key, ''::text AS payload_hash,
             ''::text AS attempt_token, 'precommit-failure'::text AS reason,
             '{}'::jsonb AS asset, 'pending'::text AS status, 0 AS attempts,
             false AS reconciliation_required, NULL::text AS worker_token,
             NULL::timestamptz AS lease_expires_at, NULL::text AS last_error,
             NULL::timestamptz AS deleted_at, NULL::text AS category_id,
             NULL::text AS owner_type, NULL::text AS owner_id
    ) t WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${schema}".policy_lifecycle_commands AS
    SELECT id, request_key, payload_hash, category_id, operation, status,
           attempt_token, compensation_token, compensation_claimed_at,
           lease_expires_at, attempts, upload_state, planned_asset,
           response, last_error, created_at, updated_at
    FROM (
      SELECT ''::text AS id, ''::text AS request_key, ''::text AS payload_hash,
             ''::text AS category_id, NULL::text AS operation, 'processing'::text AS status,
             ''::text AS attempt_token, NULL::text AS compensation_token,
             NULL::timestamptz AS compensation_claimed_at, NULL::timestamptz AS lease_expires_at,
             0 AS attempts, NULL::text AS upload_state, NULL::jsonb AS planned_asset,
             NULL::jsonb AS response, NULL::text AS last_error,
             NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
    ) t WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${schema}".policy_media_write_commands AS
    SELECT id, request_key, payload_hash, owner_type, owner_id, operation, status,
           attempt_token, compensation_token, lease_expires_at, attempts,
           planned_assets, response, last_error
    FROM (
      SELECT ''::text AS id, ''::text AS request_key, ''::text AS payload_hash,
             'brand'::text AS owner_type, ''::text AS owner_id, 'brand-create'::text AS operation,
             'uploading'::text AS status, ''::text AS attempt_token, NULL::text AS compensation_token,
             NULL::timestamptz AS lease_expires_at, 1 AS attempts,
             '[]'::jsonb AS planned_assets, NULL::jsonb AS response, NULL::text AS last_error
    ) t WHERE (1 / 0) = 0
  `);
}

describePostgres('PostgresPolicyMediaCleanupAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('cleanupport');
    brokenSchema = await server.createSchema('cleanupbroken');
    await applyCleanupSchema(pool, schema);
    await createBrokenCleanupViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describePolicyMediaCleanupPortContract('PostgreSQL', () => ({
    port: () => new PostgresPolicyMediaCleanupAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    brokenPort: () => new PostgresPolicyMediaCleanupAdapter(pool, brokenSchema),
    reset: async () => {
      await toPgExecutor(pool).query(pgSql`
        TRUNCATE TABLE
          ${pgTable('policy_media_cleanup', schema)},
          ${pgTable('policy_lifecycle_commands', schema)},
          ${pgTable('policy_media_write_commands', schema)}
      `);
    },
    newId: () => new Types.ObjectId().toHexString(),
    sameId: (left: unknown, right: unknown) => toIdHex(left) === toIdHex(right),
    storeCleanups: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        await exec.query(pgSql`
          INSERT INTO ${pgTable('policy_media_cleanup', schema)} (
            id, category_id, owner_type, owner_id, request_key, payload_hash,
            attempt_token, reason, asset, status, attempts,
            reconciliation_required, worker_token, lease_expires_at,
            last_error, deleted_at
          ) VALUES (
            ${id},
            ${row.category_id !== undefined ? toIdHex(row.category_id) : null},
            ${row.owner_type !== undefined ? String(row.owner_type) : null},
            ${row.owner_id !== undefined ? toIdHex(row.owner_id) : null},
            ${String(row.request_key)},
            ${String(row.payload_hash)},
            ${String(row.attempt_token)},
            ${String(row.reason)},
            ${JSON.stringify(row.asset ?? {})}::jsonb,
            ${String(row.status ?? 'pending')},
            ${Number(row.attempts ?? 0)},
            ${Boolean(row.reconciliation_required ?? false)},
            ${row.worker_token !== undefined ? String(row.worker_token) : null},
            ${row.lease_expires_at instanceof Date ? toIsoUtc(row.lease_expires_at) : null}::timestamptz,
            ${row.last_error !== undefined ? String(row.last_error) : null},
            ${row.deleted_at instanceof Date ? toIsoUtc(row.deleted_at) : null}::timestamptz
          )
        `);
      }
    },
    storeLifecycleCommands: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        await exec.query(pgSql`
          INSERT INTO ${pgTable('policy_lifecycle_commands', schema)} (
            id, request_key, payload_hash, category_id, operation, status,
            attempt_token, compensation_token, compensation_claimed_at,
            lease_expires_at, attempts, upload_state, planned_asset,
            response, last_error
          ) VALUES (
            ${id},
            ${String(row.request_key)},
            ${String(row.payload_hash)},
            ${row.category_id !== undefined ? toIdHex(row.category_id) : new Types.ObjectId().toHexString()},
            ${row.operation !== undefined ? String(row.operation) : null},
            ${String(row.status)},
            ${String(row.attempt_token)},
            ${row.compensation_token !== undefined ? String(row.compensation_token) : null},
            ${row.compensation_claimed_at instanceof Date ? toIsoUtc(row.compensation_claimed_at) : null}::timestamptz,
            ${row.lease_expires_at instanceof Date ? toIsoUtc(row.lease_expires_at) : null}::timestamptz,
            ${Number(row.attempts ?? 1)},
            ${row.upload_state !== undefined ? String(row.upload_state) : null},
            ${jsonParam(row.planned_asset)}::jsonb,
            ${jsonParam(row.response)}::jsonb,
            ${row.last_error !== undefined ? String(row.last_error) : null}
          )
        `);
      }
    },
    storeMediaWriteCommands: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        await exec.query(pgSql`
          INSERT INTO ${pgTable('policy_media_write_commands', schema)} (
            id, request_key, payload_hash, owner_type, owner_id, operation,
            status, attempt_token, compensation_token, lease_expires_at,
            attempts, planned_assets, response, last_error
          ) VALUES (
            ${id},
            ${String(row.request_key)},
            ${String(row.payload_hash)},
            ${String(row.owner_type ?? 'brand')},
            ${row.owner_id !== undefined ? toIdHex(row.owner_id) : new Types.ObjectId().toHexString()},
            ${String(row.operation ?? 'brand-create')},
            ${String(row.status)},
            ${String(row.attempt_token)},
            ${row.compensation_token !== undefined ? String(row.compensation_token) : null},
            ${row.lease_expires_at instanceof Date ? toIsoUtc(row.lease_expires_at) : null}::timestamptz,
            ${Number(row.attempts ?? 1)},
            ${JSON.stringify(row.planned_assets ?? [])}::jsonb,
            ${jsonParam(row.response)}::jsonb,
            ${row.last_error !== undefined ? String(row.last_error) : null}
          )
        `);
      }
    },
    cleanupRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${CLEANUP_SELECT}
        FROM ${pgTable('policy_media_cleanup', schema)}
        ORDER BY id
      `);
      return rows.map(decodeCleanupStoredRow);
    },
    lifecycleCommandRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${LIFECYCLE_COMMAND_SELECT}
        FROM ${pgTable('policy_lifecycle_commands', schema)}
        ORDER BY id
      `);
      return rows.map(decodeLifecycleCommandRow);
    },
    mediaWriteCommandRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${WRITE_COMMAND_SELECT}
        FROM ${pgTable('policy_media_write_commands', schema)}
        ORDER BY id
      `);
      return rows.map(decodeWriteCommandRow);
    },
  }));

  it('journals and completes cleanup inside PostgresTransactionAdapter', async () => {
    await toPgExecutor(pool).query(
      pgSql`TRUNCATE TABLE ${pgTable('policy_media_cleanup', schema)}`,
    );
    const adapter = new PostgresPolicyMediaCleanupAdapter(pool, schema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const ownerId = new Types.ObjectId().toHexString();

    const journaled = await txAdapter.run((tx) =>
      adapter.journalOnce(
        {
          owner_type: 'category',
          owner_id: ownerId,
          request_key: 'pg-cleanup-tx',
          payload_hash: 'a'.repeat(64),
          attempt_token: 'att-1',
          reason: 'precommit-failure',
          asset: {
            provider: 'r2',
            ownership: 'command-owned',
            owner_key: 'pg-cleanup-tx',
            owner_attempt_token: 'att-1',
            url: 'https://media.example/categories/x.png',
            bucket: 'media',
            object_key: 'categories/pg-cleanup-tx/att-1/x.png',
            sha256: 'b'.repeat(64),
            original_name: 'x.png',
          },
          reconciliation_required: false,
        },
        tx,
      ),
    );
    expect(journaled?.status).toBe('pending');
    expect(await adapter.pendingForRequest('pg-cleanup-tx')).toHaveLength(1);
  });

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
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
      zonePool = server.newPool(2);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    it('preserves exact UTC deleted_at on completeDeleted under SET TIME ZONE', async () => {
      const adapter = new PostgresPolicyMediaCleanupAdapter(zonePool, schema);
      const txAdapter = new PostgresTransactionAdapter(zonePool);
      const ownerId = new Types.ObjectId().toHexString();
      const asset = {
        provider: 'r2' as const,
        ownership: 'command-owned' as const,
        owner_key: 'zone-cleanup',
        owner_attempt_token: 'att-1',
        url: 'https://media.example/categories/zone.png',
        bucket: 'media',
        object_key: 'categories/zone-cleanup/att-1/z.png',
        sha256: 'c'.repeat(64),
        original_name: 'z.png',
      };
      const row = await adapter.journalOnce(
        {
          owner_type: 'category',
          owner_id: ownerId,
          request_key: 'zone-cleanup',
          payload_hash: 'd'.repeat(64),
          attempt_token: 'att-1',
          reason: 'precommit-failure',
          asset,
          reconciliation_required: false,
        },
        null,
      );
      const fence = {
        _id: row!._id,
        request_key: row!.request_key,
        payload_hash: row!.payload_hash,
        attempt_token: row!.attempt_token,
        reason: row!.reason,
        asset,
      };
      const deletedAt = new Date('2026-06-15T12:34:56.789Z');

      await txAdapter.run(async (tx) => {
        expect(await adapter.claimWorker(fence, 'worker-z', tx)).toBe(true);
        expect(
          await adapter.completeDeleted(fence, 'worker-z', deletedAt, tx),
        ).toBe(true);
      });

      const stored = await toPgExecutor(zonePool).queryOne<Row>(
        pgSql`SELECT ${CLEANUP_SELECT} FROM ${pgTable('policy_media_cleanup', schema)} WHERE id = ${toIdHex(row!._id)}`,
      );
      expect(decodeCleanupStoredRow(stored!).deleted_at).toEqual(deletedAt);
    });
  });
});
