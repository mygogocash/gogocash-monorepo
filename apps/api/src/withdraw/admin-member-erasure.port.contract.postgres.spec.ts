import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { accountDeletionRequestUpdate } from 'src/user/account-deletion-schedule';

import {
  describeAdminMemberErasurePortContract,
  type AdminMemberErasureHarness,
} from './admin-member-erasure.port.contract';
import { PostgresAdminMemberErasureAdapter } from './admin-member-erasure.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-member-erasure postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function toHex(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): AdminMemberErasureHarness {
  return {
    port: () => new PostgresAdminMemberErasureAdapter(pool, schema),
    brokenPort: () => new PostgresAdminMemberErasureAdapter(pool, brokenSchema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    brokenTransactions: () => new DirectPgTransactionAdapter(pool),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".users RESTART IDENTITY CASCADE`,
      );
    },
    async seed(rows) {
      for (const row of rows) {
        const mergedIds = Array.isArray(row.merged_account_ids)
          ? row.merged_account_ids.map((id) => toHex(id)!)
          : null;
        await pool.query(
          `INSERT INTO "${schema}".users (
             id, id_firebase, email, market,
             deletion_requested_at, deletion_scheduled_for, anonymized_at,
             merged_into_user_id, merged_account_ids, deletion_follows_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10)`,
          [
            toHex(row._id),
            row.id_firebase,
            row.email ?? null,
            row.market ?? null,
            row.deletion_requested_at ?? null,
            row.deletion_scheduled_for ?? null,
            row.anonymized_at ?? null,
            toHex(row.merged_into_user_id),
            mergedIds,
            toHex(row.deletion_follows_user_id),
          ],
        );
      }
    },
    async stored() {
      const res = await pool.query<{
        id: string;
        market: string | null;
        deletion_requested_at: Date | null;
        deletion_scheduled_for: Date | null;
        anonymized_at: Date | null;
        merged_into_user_id: string | null;
        merged_account_ids: string[] | null;
        deletion_follows_user_id: string | null;
      }>(
        `SELECT id, market, deletion_requested_at, deletion_scheduled_for,
                anonymized_at, merged_into_user_id, merged_account_ids,
                deletion_follows_user_id
         FROM "${schema}".users
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(row.id),
          deletion_requested_at: row.deletion_requested_at,
          deletion_scheduled_for: row.deletion_scheduled_for,
          anonymized_at: row.anonymized_at,
        };
        if (row.market !== null) out.market = row.market;
        if (row.merged_into_user_id !== null) {
          out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
        }
        if (row.merged_account_ids !== null) {
          out.merged_account_ids = row.merged_account_ids.map(
            (id) => new Types.ObjectId(id),
          );
        }
        if (row.deletion_follows_user_id !== null) {
          out.deletion_follows_user_id = new Types.ObjectId(
            row.deletion_follows_user_id,
          );
        }
        return out;
      });
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  await pool.query(
    `CREATE OR REPLACE VIEW "${brokenSchema}".users AS
     SELECT * FROM "${schema}".users WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres('PostgresAdminMemberErasureAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('adminerasure');
    brokenSchema = await server.createSchema('adminerasurebroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminMemberErasurePortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema),
  );

  it('commits and poisons DuplicateKeyError cleanly through PostgresTransactionAdapter as well', async () => {
    const h = createHarness(pool, schema, brokenSchema);
    await h.reset();
    const id = new Types.ObjectId();
    await h.seed([
      {
        _id: id,
        id_firebase: `fb-pgtx-${id.toHexString().slice(-6)}`,
        market: 'TH',
      },
    ]);
    const pgTx = new PostgresTransactionAdapter(pool);
    const port = h.port();
    const now = new Date('2026-11-16T08:00:00.000Z');
    const stamped = await pgTx.run((tx) =>
      port.stampDeletionRequest(tx, id, accountDeletionRequestUpdate(now)),
    );
    expect(stamped).toBe(true);
    const saved = await port.findMemberErasureState(id);
    expect(saved?.deletion_requested_at).toEqual(now);

    // Triggering a 23505 unique violation inside a transaction poisons the token.
    const triggerSchema = await server.createSchema('adminerasuredup');
    await applyAllMigrations(pool, triggerSchema);
    await pool.query(
      `CREATE UNIQUE INDEX uniq_test_follower_erasure ON "${triggerSchema}".users (deletion_follows_user_id) WHERE deletion_follows_user_id IS NOT NULL`,
    );
    const keeper = new Types.ObjectId();
    const firstFollower = new Types.ObjectId();
    const secondFollower = new Types.ObjectId();
    await pool.query(
      `INSERT INTO "${triggerSchema}".users (id, id_firebase, deletion_follows_user_id) VALUES ($1, 'fb-1', $2)`,
      [firstFollower.toHexString(), keeper.toHexString()],
    );
    await pool.query(
      `INSERT INTO "${triggerSchema}".users (id, id_firebase) VALUES ($1, 'fb-2')`,
      [secondFollower.toHexString()],
    );
    const dupPort = new PostgresAdminMemberErasureAdapter(pool, triggerSchema);
    const directTx = new DirectPgTransactionAdapter(pool);
    await expect(
      directTx.run(async (tx) => {
        try {
          await dupPort.stampFollowerDeletions(
            tx,
            keeper,
            [secondFollower.toHexString()],
            accountDeletionRequestUpdate(now),
          );
        } catch (err) {
          expect(err).toBeInstanceOf(DuplicateKeyError);
          expect(sqlStateOf((err as { cause?: unknown }).cause)).toBe('23505');
          await dupPort.clearDeletionFollows(tx, secondFollower, keeper);
        }
      }),
    ).rejects.toBeInstanceOf(DuplicateKeyError);
  });

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(2);
      const { rows } = await zonedPool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeAdminMemberErasurePortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
