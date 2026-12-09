import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeLeasePortContract,
  type LeaseRow,
} from '../lease.port.contract';
import type { TransactionToken } from '../transaction.port';
import { PostgresLeaseAdapter } from './lease.postgres.adapter';
import { applyAllMigrations } from './money-core.testing';
import {
  PostgresTransactionAdapter,
  postgresClientOf,
} from './transaction.postgres.adapter';

const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[lease postgres spec] skipped: ${skipReason}`);
}

const FORBIDDEN_CREATE_KEY = '__forbidden_create_key__';
const UNINDEXED_TABLE = 'quest_provisional_score_leases_unindexed';
const FAILING_VIEW = 'quest_provisional_score_leases_failing';
const CREATE_REJECTED_TABLE = 'quest_provisional_score_leases_create_rejected';
const MARKERS_TABLE = 'lease_contract_markers';

function newObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

describePostgres('PostgresLeaseAdapter on PostgreSQL (#6557 Q3)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('lease');
    pool = server.newPool(8);
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE TABLE "${schema}"."${UNINDEXED_TABLE}" (
         LIKE "${schema}".quest_provisional_score_leases
       )`,
    );
    await pool.query(
      `CREATE VIEW "${schema}"."${FAILING_VIEW}" AS
       SELECT (1 / 0)::text AS lease_key, 'x'::text AS owner_token`,
    );
    await pool.query(
      `CREATE TABLE "${schema}"."${CREATE_REJECTED_TABLE}" (
         LIKE "${schema}".quest_provisional_score_leases INCLUDING INDEXES,
         CONSTRAINT reject_forbidden_key CHECK (lease_key <> '${FORBIDDEN_CREATE_KEY}')
       )`,
    );
    await pool.query(
      `CREATE TABLE "${schema}"."${MARKERS_TABLE}" (id text PRIMARY KEY)`,
    );
  });

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await server?.stop();
  });

  const q = (tbl: string) => `"${schema}"."${tbl}"`;

  describeLeasePortContract('PostgreSQL', () => {
    const port = new PostgresLeaseAdapter(
      pool,
      schema,
      'quest_provisional_score_leases',
    );
    const transactions = new PostgresTransactionAdapter(pool, {
      timeoutMs: 30_000,
    });
    return {
      port: () => port,
      peerPort: () =>
        new PostgresLeaseAdapter(
          pool,
          schema,
          'quest_provisional_score_leases',
        ),
      transactions: () => transactions,
      reset: async () => {
        await pool.query(`DELETE FROM ${q('quest_provisional_score_leases')}`);
        await pool.query(`DELETE FROM ${q(MARKERS_TABLE)}`);
      },
      stored: async (key: string): Promise<LeaseRow | null> => {
        const res = await pool.query<{
          lease_key: string;
          owner_token: string;
          expires_at: Date | null;
          fenced_writes: number | null;
        }>(
          `SELECT lease_key, owner_token, expires_at, fenced_writes
           FROM ${q('quest_provisional_score_leases')}
           WHERE lease_key = $1`,
          [key],
        );
        const row = res.rows[0];
        if (!row) return null;
        return {
          lease_key: row.lease_key,
          owner_token: row.owner_token,
          expires_at: row.expires_at ?? undefined,
          fenced_writes:
            row.fenced_writes === null ? undefined : Number(row.fenced_writes),
        };
      },
      expire: async (key: string) => {
        await pool.query(
          `UPDATE ${q('quest_provisional_score_leases')}
           SET expires_at = to_timestamp(0), expires_at_stored = true
           WHERE lease_key = $1`,
          [key],
        );
      },
      seedWithoutExpiry: async (key: string, ownerToken: string) => {
        await pool.query(
          `INSERT INTO ${q('quest_provisional_score_leases')} (
             id, lease_key, owner_token, expires_at, expires_at_stored, last_completed_at_stored
           ) VALUES ($1, $2, $3, NULL, false, false)`,
          [newObjectIdHex(), key, ownerToken],
        );
      },
      writeMarker: async (tx: TransactionToken, id: string) => {
        await postgresClientOf(tx).$executeRawUnsafe(
          `INSERT INTO ${q(MARKERS_TABLE)} (id) VALUES ($1)`,
          id,
        );
      },
      markerCommitted: async (id: string) => {
        const res = await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM ${q(MARKERS_TABLE)} WHERE id = $1`,
          [id],
        );
        return Number(res.rows[0].cnt) === 1;
      },
      brokenPort: () => new PostgresLeaseAdapter(pool, schema, FAILING_VIEW),
      brokenCreatePort: () => ({
        port: new PostgresLeaseAdapter(pool, schema, CREATE_REJECTED_TABLE),
        key: FORBIDDEN_CREATE_KEY,
      }),
      unindexedPort: () =>
        new PostgresLeaseAdapter(pool, schema, UNINDEXED_TABLE),
    };
  });
});
