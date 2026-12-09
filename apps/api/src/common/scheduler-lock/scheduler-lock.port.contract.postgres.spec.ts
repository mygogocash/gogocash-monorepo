import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { WriteFenceLostError } from './scheduler-fence';
import { describeSchedulerLockPortContract } from './scheduler-lock.port.contract';
import { PostgresSchedulerLockAdapter } from './scheduler-lock.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[scheduler-lock postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLE = 'scheduler_locks';
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type StoredLockRow = {
  _id: string;
  owner_token: string;
  counter: number;
  expires_at_utc: string;
  incarnation: string | null;
  fenced_writes: number | null;
};

describePostgres('PostgresSchedulerLockAdapter on PostgreSQL 19 (0051)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('schedlock');
    brokenSchema = await server.createSchema('schedlockbroken');
    pool = server.newPool(2);
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(
      pool,
      '0051_platform_ops_and_misc_tables.sql',
      schema,
    );
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${TABLE} AS
      SELECT ''::text AS id,
             ''::text AS owner_token,
             1::integer AS counter,
             now() AS expires_at,
             NULL::text AS incarnation,
             NULL::integer AS fenced_writes
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  async function storedRow(
    lockKey: string,
  ): Promise<Record<string, unknown> | null> {
    const result = await pool.query<StoredLockRow>(
      `SELECT id AS "_id", owner_token, counter,
              to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS expires_at_utc,
              incarnation, fenced_writes
       FROM "${schema}".${TABLE}
       WHERE id = $1`,
      [lockKey],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      _id: row._id,
      owner_token: row.owner_token,
      counter: Number(row.counter),
      expires_at: new Date(row.expires_at_utc),
      ...(row.incarnation !== null ? { incarnation: row.incarnation } : {}),
      ...(row.fenced_writes !== null
        ? { fenced_writes: Number(row.fenced_writes) }
        : {}),
    };
  }

  describeSchedulerLockPortContract('PostgreSQL', () => ({
    port: () => new PostgresSchedulerLockAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: storedRow,
    expire: async (lockKey) => {
      await pool.query(
        `UPDATE "${schema}".${TABLE}
         SET expires_at = clock_timestamp() - interval '1 second'
         WHERE id = $1`,
        [lockKey],
      );
    },
    brokenPort: () => new PostgresSchedulerLockAdapter(pool, brokenSchema),
  }));

  describe('heldFence.assertInSession with DirectPgTransactionAdapter', () => {
    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    it('increments fenced_writes when held and rejects stale counter with WriteFenceLostError', async () => {
      const adapter = new PostgresSchedulerLockAdapter(pool, schema);
      const txPort = new DirectPgTransactionAdapter(pool);
      const created = await adapter.createIfAbsent({
        lockKey: 'fence-tx-key',
        ownerToken: 'owner-1',
        ttlMs: 60_000,
        callTimeoutMs: 5_000,
      });
      if (created === 'duplicate' || created === null) {
        throw new Error('expected lock to be created');
      }

      const fence = adapter.heldFence({
        lockKey: 'fence-tx-key',
        ownerToken: 'owner-1',
        counter: created.counter,
        incarnation: created.incarnation ?? '',
        callTimeoutMs: 5_000,
      });
      await txPort.run(async (tx) => {
        await fence.assertInSession(tx as never);
      });
      expect((await storedRow('fence-tx-key'))?.fenced_writes).toBe(1);

      const staleFence = adapter.heldFence({
        lockKey: 'fence-tx-key',
        ownerToken: 'owner-1',
        counter: created.counter + 1,
        incarnation: created.incarnation ?? '',
        callTimeoutMs: 5_000,
      });
      await expect(
        txPort.run(async (tx) => {
          await staleFence.assertInSession(tx as never);
        }),
      ).rejects.toBeInstanceOf(WriteFenceLostError);
      expect((await storedRow('fence-tx-key'))?.fenced_writes).toBe(1);
    });
  });

  describeZones(
    `SchedulerLockPort on PostgreSQL with server TimeZone=${ZONE}`,
    () => {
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

      it('stores release epoch in UTC regardless of server TimeZone', async () => {
        await zonePool.query(`TRUNCATE "${schema}".${TABLE}`);
        const adapter = new PostgresSchedulerLockAdapter(zonePool, schema);
        await adapter.createIfAbsent({
          lockKey: 'tz-lock',
          ownerToken: 'owner-tz',
          ttlMs: 60_000,
          callTimeoutMs: 5_000,
        });
        await adapter.release({
          lockKey: 'tz-lock',
          ownerToken: 'owner-tz',
          callTimeoutMs: 5_000,
        });
        const row = await storedRow('tz-lock');
        expect(row?.expires_at).toEqual(new Date(0));
      });
    },
  );
});
