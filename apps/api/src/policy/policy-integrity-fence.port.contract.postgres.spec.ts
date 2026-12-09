import { Types } from 'mongoose';
import { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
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
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describePolicyIntegrityFencePortContract } from './policy-integrity-fence.port.contract';
import { PostgresPolicyIntegrityFenceAdapter } from './policy-integrity-fence.postgres.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from './policy-integrity-fence.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[policy-integrity-fence postgres spec] skipped: ${skipReason}`);
}

async function applyFenceSchema(pool: Pool, schema: string): Promise<void> {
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

async function createBrokenFenceView(
  pool: Pool,
  schema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${schema}".policy_integrity_states AS
    SELECT id, key, migration_version, status, write_epoch
    FROM (
      SELECT ''::text AS id, ''::text AS key, 1 AS migration_version, 'ready'::text AS status, 0 AS write_epoch
    ) t
    WHERE (1 / 0) = 0
  `);
}

describePostgres('PostgresPolicyIntegrityFenceAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let downPool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('fenceport');
    brokenSchema = await server.createSchema('fencebroken');
    await applyFenceSchema(pool, schema);
    await createBrokenFenceView(pool, brokenSchema);
    downPool = new Pool({
      host: '127.0.0.1',
      port: 1,
      connectionTimeoutMillis: 200,
    });
  });

  afterAll(async () => {
    await downPool?.end().catch(() => undefined);
    await server?.stop();
  });

  describePolicyIntegrityFencePortContract('PostgreSQL', () => ({
    port: () => new PostgresPolicyIntegrityFenceAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: async () => {
      await toPgExecutor(pool).query(
        pgSql`TRUNCATE TABLE ${pgTable('policy_integrity_states', schema)}`,
      );
    },
    seedReady: async () => {
      await toPgExecutor(pool).query(pgSql`
        INSERT INTO ${pgTable('policy_integrity_states', schema)} (
          id, key, migration_version, status, write_epoch
        ) VALUES (
          ${new Types.ObjectId().toHexString()},
          ${CATEGORY_INTEGRITY_STATE_KEY},
          ${CATEGORY_INTEGRITY_MIGRATION_VERSION},
          'ready',
          0
        )
        ON CONFLICT (key) DO UPDATE SET
          migration_version = EXCLUDED.migration_version,
          status = EXCLUDED.status,
          write_epoch = EXCLUDED.write_epoch
      `);
    },
    seedStale: async () => {
      await toPgExecutor(pool).query(pgSql`
        INSERT INTO ${pgTable('policy_integrity_states', schema)} (
          id, key, migration_version, status, write_epoch
        ) VALUES (
          ${new Types.ObjectId().toHexString()},
          ${CATEGORY_INTEGRITY_STATE_KEY},
          ${CATEGORY_INTEGRITY_MIGRATION_VERSION},
          'applying',
          0
        )
        ON CONFLICT (key) DO UPDATE SET
          migration_version = EXCLUDED.migration_version,
          status = EXCLUDED.status,
          write_epoch = EXCLUDED.write_epoch
      `);
    },
    epoch: async () => {
      const row = await toPgExecutor(pool).queryOne<{ write_epoch: number }>(
        pgSql`SELECT write_epoch
                FROM ${pgTable('policy_integrity_states', schema)}
               WHERE key = ${CATEGORY_INTEGRITY_STATE_KEY}`,
      );
      return row ? Number(row.write_epoch) : null;
    },
    failInside: async (tx) => {
      await postgresExecutorOf(tx).query(pgSql`SELECT 1 / 0`);
    },
    brokenPort: () =>
      new PostgresPolicyIntegrityFenceAdapter(pool, brokenSchema),
    downPort: () => new PostgresPolicyIntegrityFenceAdapter(downPool, schema),
    downReasonPattern: /^PostgreSQL transaction capability check failed \(/,
  }));

  it('increments write_epoch inside PostgresTransactionAdapter', async () => {
    await toPgExecutor(pool).query(
      pgSql`TRUNCATE TABLE ${pgTable('policy_integrity_states', schema)}`,
    );
    await toPgExecutor(pool).query(pgSql`
      INSERT INTO ${pgTable('policy_integrity_states', schema)} (
        id, key, migration_version, status, write_epoch
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${CATEGORY_INTEGRITY_STATE_KEY},
        ${CATEGORY_INTEGRITY_MIGRATION_VERSION},
        'ready',
        0
      )
    `);

    const adapter = new PostgresPolicyIntegrityFenceAdapter(pool, schema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const outcome = await txAdapter.run((tx) =>
      adapter.incrementWriteEpoch(tx),
    );
    expect(outcome).toBe('incremented');
    const row = await toPgExecutor(pool).queryOne<{ write_epoch: number }>(
      pgSql`SELECT write_epoch FROM ${pgTable('policy_integrity_states', schema)} WHERE key = ${CATEGORY_INTEGRITY_STATE_KEY}`,
    );
    expect(Number(row?.write_epoch)).toBe(1);
  });
});
