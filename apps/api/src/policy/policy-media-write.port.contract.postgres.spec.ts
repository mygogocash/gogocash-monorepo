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

import { describePolicyMediaWritePortContract } from './policy-media-write.port.contract';
import { PostgresPolicyMediaWriteAdapter } from './policy-media-write.postgres.adapter';
import {
  decodeWriteCommandRow,
  jsonParam,
  toIdHex,
  toIsoUtc,
  WRITE_COMMAND_SELECT,
  type Row,
} from './policy-postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[policy-media-write postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function applyMediaWriteSchema(
  pool: Pool,
  schema: string,
): Promise<void> {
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

async function createBrokenWriteView(
  pool: Pool,
  schema: string,
): Promise<void> {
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

describePostgres('PostgresPolicyMediaWriteAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('mediawriteport');
    brokenSchema = await server.createSchema('mediawritebroken');
    await applyMediaWriteSchema(pool, schema);
    await createBrokenWriteView(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describePolicyMediaWritePortContract('PostgreSQL', () => ({
    port: () => new PostgresPolicyMediaWriteAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    brokenPort: () => new PostgresPolicyMediaWriteAdapter(pool, brokenSchema),
    reset: async () => {
      await toPgExecutor(pool).query(
        pgSql`TRUNCATE TABLE ${pgTable('policy_media_write_commands', schema)}`,
      );
    },
    newId: () => new Types.ObjectId().toHexString(),
    sameId: (left: unknown, right: unknown) => toIdHex(left) === toIdHex(right),
    storeCommands: async (rows: Row[]) => {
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
            ${toIdHex(row.owner_id)},
            ${String(row.operation ?? 'brand-create')},
            ${String(row.status)},
            ${String(row.attempt_token)},
            ${row.compensation_token !== undefined ? String(row.compensation_token) : null},
            ${row.lease_expires_at instanceof Date ? toIsoUtc(row.lease_expires_at) : null}::timestamptz,
            ${Number(row.attempts ?? 1)},
            ${
              row.planned_assets === undefined
                ? 'null'
                : JSON.stringify(row.planned_assets)
            }::jsonb,
            ${jsonParam(row.response)}::jsonb,
            ${row.last_error !== undefined ? String(row.last_error) : null}
          )
        `);
      }
    },
    commandRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${WRITE_COMMAND_SELECT}
        FROM ${pgTable('policy_media_write_commands', schema)}
        ORDER BY id
      `);
      return rows.map((row) => decodeWriteCommandRow(row));
    },
  }));

  it('journals, confirms, and commits inside PostgresTransactionAdapter', async () => {
    await toPgExecutor(pool).query(
      pgSql`TRUNCATE TABLE ${pgTable('policy_media_write_commands', schema)}`,
    );
    const adapter = new PostgresPolicyMediaWriteAdapter(pool, schema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const ownerId = new Types.ObjectId().toHexString();
    const lease = new Date('2026-11-18T06:00:00.000Z');
    const asset = {
      provider: 'r2' as const,
      ownership: 'command-owned' as const,
      owner_key: 'pg-tx-write',
      owner_attempt_token: 'att-1',
      url: 'https://media.example/brands/tx.png',
      bucket: 'media',
      object_key: 'brands/pg-tx-write/tx.png',
      sha256: 'a'.repeat(64),
      original_name: 'tx.png',
    };

    await txAdapter.run((tx) =>
      adapter.journalUploading(
        {
          request_key: 'pg-tx-write',
          payload_hash: 'e'.repeat(64),
          owner_type: 'brand',
          owner_id: ownerId,
          operation: 'brand-create',
          attempt_token: 'att-1',
          lease_expires_at: lease,
          planned_assets: [{ role: 'logo', folder: 'brands', asset }],
        },
        tx,
      ),
    );
    await txAdapter.run(async (tx) => {
      await adapter.confirmUpload(
        'pg-tx-write',
        'e'.repeat(64),
        'att-1',
        { role: 'logo', object_key: asset.object_key },
        lease,
        tx,
      );
      await adapter.markCommitting(
        'pg-tx-write',
        'e'.repeat(64),
        'att-1',
        lease,
        tx,
      );
      await adapter.markCommitted(
        'pg-tx-write',
        'e'.repeat(64),
        'att-1',
        ownerId,
        tx,
      );
    });
    const stored = await adapter.commandFor('pg-tx-write');
    expect(stored?.status).toBe('committed');
    expect(stored?.response).toEqual({ owner_id: ownerId });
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

    it('preserves exact UTC lease timestamps under SET TIME ZONE', async () => {
      const adapter = new PostgresPolicyMediaWriteAdapter(zonePool, schema);
      const txAdapter = new PostgresTransactionAdapter(zonePool);
      const ownerId = new Types.ObjectId().toHexString();
      const lease1 = new Date('2026-06-15T12:00:00.123Z');
      const lease2 = new Date('2026-06-15T12:10:00.789Z');

      await txAdapter.run((tx) =>
        adapter.journalUploading(
          {
            request_key: 'zone-write',
            payload_hash: 'f'.repeat(64),
            owner_type: 'offer',
            owner_id: ownerId,
            operation: 'offer-update',
            attempt_token: 'att-zone',
            lease_expires_at: lease1,
            planned_assets: [],
          },
          tx,
        ),
      );
      const initial = await adapter.commandFor('zone-write');
      expect(initial?.lease_expires_at?.toISOString()).toBe(
        lease1.toISOString(),
      );

      await txAdapter.run((tx) =>
        adapter.markCommitting(
          'zone-write',
          'f'.repeat(64),
          'att-zone',
          lease2,
          tx,
        ),
      );
      const renewed = await adapter.commandFor('zone-write');
      expect(renewed?.lease_expires_at?.toISOString()).toBe(
        lease2.toISOString(),
      );
    });
  });
});
