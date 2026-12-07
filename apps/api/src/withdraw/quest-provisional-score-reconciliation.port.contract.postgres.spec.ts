import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeQuestProvisionalScoreReconciliationPortContract,
  type QuestProvisionalScoreReconciliationContractHarness,
} from './quest-provisional-score-reconciliation.port.contract';
import { PostgresQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-provisional-score-reconciliation postgres spec] skipped: ${skipReason}`,
  );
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
): QuestProvisionalScoreReconciliationContractHarness {
  return {
    port: () =>
      new PostgresQuestProvisionalScoreReconciliationAdapter(pool, schema),
    brokenPort: () =>
      new PostgresQuestProvisionalScoreReconciliationAdapter(
        pool,
        brokenSchema,
      ),
    isStoreDownError: (error) => sqlStateOf(error) !== undefined,
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".quest_provisional_score_leases RESTART IDENTITY`,
      );
    },
    async store(rows) {
      for (const row of rows) {
        const hasExpiresAt =
          'expires_at' in row && row.expires_at !== undefined;
        const hasLastCompletedAt =
          'last_completed_at' in row && row.last_completed_at !== undefined;
        await pool.query(
          `INSERT INTO "${schema}".quest_provisional_score_leases (
             id, lease_key, owner_token,
             expires_at, expires_at_stored,
             last_completed_at, last_completed_at_stored,
             reconciliation_cursor_id, reconciliation_high_water_id,
             last_reconciliation_at, backoff_until, backoff_attempts,
             last_error_code, fenced_writes, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [
            toHex(row._id) ?? new Types.ObjectId().toHexString(),
            row.lease_key ?? null,
            row.owner_token ?? null,
            row.expires_at ?? null,
            hasExpiresAt,
            row.last_completed_at ?? null,
            hasLastCompletedAt,
            toHex(row.reconciliation_cursor_id),
            toHex(row.reconciliation_high_water_id),
            row.last_reconciliation_at ?? null,
            row.backoff_until ?? null,
            row.backoff_attempts ?? null,
            row.last_error_code ?? null,
            row.fenced_writes ?? null,
            row.createdAt ?? null,
            row.updatedAt ?? null,
          ],
        );
      }
    },
    async stored() {
      const res = await pool.query<{
        id: string;
        lease_key: string | null;
        owner_token: string | null;
        expires_at: Date | null;
        expires_at_stored: boolean;
        reconciliation_cursor_id: string | null;
        reconciliation_high_water_id: string | null;
        last_reconciliation_at: Date | null;
        backoff_until: Date | null;
        backoff_attempts: number | null;
        last_error_code: string | null;
        fenced_writes: number | null;
        created_at: Date | null;
        updated_at: Date | null;
      }>(
        `SELECT id, lease_key, owner_token, expires_at, expires_at_stored,
                reconciliation_cursor_id, reconciliation_high_water_id,
                last_reconciliation_at, backoff_until, backoff_attempts,
                last_error_code, fenced_writes, created_at, updated_at
         FROM "${schema}".quest_provisional_score_leases
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(row.id),
        };
        if (row.lease_key !== null) out.lease_key = row.lease_key;
        if (row.owner_token !== null) out.owner_token = row.owner_token;
        if (row.expires_at !== null) {
          out.expires_at = row.expires_at;
        } else if (row.expires_at_stored) {
          out.expires_at = null;
        }
        if (row.reconciliation_cursor_id !== null) {
          out.reconciliation_cursor_id = new Types.ObjectId(
            row.reconciliation_cursor_id,
          );
        }
        if (row.reconciliation_high_water_id !== null) {
          out.reconciliation_high_water_id = new Types.ObjectId(
            row.reconciliation_high_water_id,
          );
        }
        if (row.last_reconciliation_at !== null) {
          out.last_reconciliation_at = row.last_reconciliation_at;
        }
        if (row.backoff_until !== null) out.backoff_until = row.backoff_until;
        if (row.backoff_attempts !== null) {
          out.backoff_attempts = Number(row.backoff_attempts);
        }
        if (row.last_error_code !== null) {
          out.last_error_code = row.last_error_code;
        }
        if (row.fenced_writes !== null) {
          out.fenced_writes = Number(row.fenced_writes);
        }
        if (row.created_at !== null) out.createdAt = row.created_at;
        if (row.updated_at !== null) out.updatedAt = row.updated_at;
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
    `CREATE OR REPLACE VIEW "${brokenSchema}".quest_provisional_score_leases AS
     SELECT * FROM "${schema}".quest_provisional_score_leases WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres(
  'PostgresQuestProvisionalScoreReconciliationAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('questreconlease');
      brokenSchema = await server.createSchema('questreconleasebroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, schema, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeQuestProvisionalScoreReconciliationPortContract(
      'PostgreSQL 19',
      () => createHarness(pool, schema, brokenSchema),
    );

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
        zonedPool = server.newPool(8);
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

      describeQuestProvisionalScoreReconciliationPortContract(
        `PostgreSQL 19 (${ZONE})`,
        () => createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
