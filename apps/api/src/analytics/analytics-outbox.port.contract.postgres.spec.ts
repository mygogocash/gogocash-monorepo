import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAnalyticsOutboxPortContract,
  type AnalyticsOutboxSeed,
} from './analytics-outbox.port.contract';
import { PostgresAnalyticsOutboxAdapter } from './analytics-outbox.postgres.adapter';

const ZONE_NEW_YORK = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
if (skipReason !== null) {
  console.warn(`[analytics-outbox postgres spec] skipped: ${skipReason}`);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): { query: Pool['query'] } & PgConnection {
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
  };
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.analytics_outbox AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source_type,
           (1 / 0)::text AS source_event_id,
           (1 / 0)::text AS event_name,
           (1 / 0)::text AS distinct_id,
           '{}'::jsonb AS payload,
           now() AS occurred_at,
           (1 / 0)::text AS status,
           (1 / 0)::integer AS attempts,
           (1 / 0)::text AS lease_token,
           now() AS lease_expires_at,
           now() AS available_at,
           now() AS completed_at,
           (1 / 0)::text AS last_error,
           now() AS delivered_at,
           (1 / 0)::text AS error_class,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

interface RawOutboxRow {
  id: string;
  source_type: string;
  source_event_id: string;
  event_name: string;
  distinct_id: string;
  payload: Record<string, unknown>;
  occurred_at: Date;
  status: string;
  attempts: number;
  lease_token: string | null;
  lease_expires_at: Date | null;
  available_at: Date;
  completed_at: Date | null;
  last_error: string | null;
  delivered_at: Date | null;
  error_class: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

function toPlainStoredRow(row: RawOutboxRow): Record<string, unknown> {
  const plain: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    source_type: row.source_type,
    source_event_id: row.source_event_id,
    event_name: row.event_name,
    distinct_id: row.distinct_id,
    payload: row.payload,
    occurred_at: new Date(row.occurred_at),
    status: row.status,
    attempts: row.attempts,
    available_at: new Date(row.available_at),
  };
  if (row.lease_token !== null) plain.lease_token = row.lease_token;
  if (row.lease_expires_at !== null) {
    plain.lease_expires_at = new Date(row.lease_expires_at);
  }
  if (row.completed_at !== null) {
    plain.completed_at = new Date(row.completed_at);
  }
  if (row.last_error !== null) plain.last_error = row.last_error;
  if (row.delivered_at !== null) {
    plain.delivered_at = new Date(row.delivered_at);
  }
  if (row.error_class !== null) plain.error_class = row.error_class;
  if (row.created_at !== null) plain.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) plain.updatedAt = new Date(row.updated_at);
  return plain;
}

describePostgres('PostgresAnalyticsOutboxAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  const schema = `analytics_outbox_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
  const brokenSchema = `${schema}_broken`;
  let pg: TestPostgres;
  let rawPool: Pool;
  let schemaPool: ReturnType<typeof makeSchemaPool>;
  let brokenPool: ReturnType<typeof makeSchemaPool>;

  beforeAll(async () => {
    pg = await startTestPostgres();
    try {
      rawPool = pg.newPool(6);
      await rawPool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      schemaPool = makeSchemaPool(rawPool, schema);
      await applyAllMigrations(rawPool, schema);
      await createBrokenView(rawPool, brokenSchema);
      brokenPool = makeSchemaPool(rawPool, brokenSchema);
    } catch (error) {
      await rawPool?.end().catch(() => undefined);
      await pg.stop().catch(() => undefined);
      throw error;
    }
  });

  afterAll(async () => {
    await rawPool?.end().catch(() => undefined);
    await pg?.stop().catch(() => undefined);
  });

  describeAnalyticsOutboxPortContract('postgres', () => ({
    supportsNonConformantRows: false,
    port: () => new PostgresAnalyticsOutboxAdapter(schemaPool),
    reset: async () => {
      await schemaPool.query('TRUNCATE TABLE analytics_outbox');
    },
    seed: async (rows: AnalyticsOutboxSeed[]) => {
      const ids: Types.ObjectId[] = [];
      for (const [index, entry] of rows.entries()) {
        const oid = new Types.ObjectId();
        const hexId = oid.toHexString();
        const sourceEventId = `contract-${index}-${randomBytes(6).toString('hex')}`;
        await schemaPool.query(
          `INSERT INTO analytics_outbox (
             id, source_type, source_event_id, event_name, distinct_id,
             payload, occurred_at, status, attempts, lease_token,
             lease_expires_at, available_at, last_error, error_class,
             delivered_at, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6::jsonb, $7, $8, $9, $10,
             $11, $12, $13, $14,
             $15, $16, $16
           )`,
          [
            hexId,
            'analytics_money_event',
            sourceEventId,
            entry.event_name ?? 'contract_event',
            entry.distinct_id ?? 'contract-member',
            JSON.stringify(entry.payload ?? {}),
            entry.occurred_at ?? entry.createdAt,
            entry.status,
            entry.attempts ?? 0,
            entry.lease_token ?? null,
            entry.lease_expires_at ?? null,
            entry.available_at ?? entry.createdAt,
            entry.last_error ?? null,
            entry.error_class ?? null,
            entry.delivered_at ?? null,
            entry.createdAt,
          ],
        );
        ids.push(oid);
      }
      return ids;
    },
    stored: async () => {
      const res = await schemaPool.query<RawOutboxRow>(
        `SELECT * FROM analytics_outbox ORDER BY created_at ASC, id ASC`,
      );
      return res.rows.map(toPlainStoredRow);
    },
    brokenPort: () => new PostgresAnalyticsOutboxAdapter(brokenPool),
  }));

  describeZones('session TimeZone=America/New_York', () => {
    it('evaluates claim eligibility and retention cutoffs in exact UTC under America/New_York', async () => {
      const nyPool = makeSchemaPool(rawPool, schema, ZONE_NEW_YORK);
      const adapter = new PostgresAnalyticsOutboxAdapter(nyPool);
      await schemaPool.query('TRUNCATE TABLE analytics_outbox');

      const t0 = new Date('2026-11-16T12:00:00.000Z');
      const enqueued = await adapter.enqueue({
        sourceType: 'ny_test',
        sourceEventId: 'ny-1',
        eventName: 'ny_event',
        distinctId: 'member-ny',
        payload: { k: 1 },
        occurredAt: t0,
        availableAt: t0,
      });

      const claimed = await adapter.claimNext({
        leaseToken: 'ny-lease',
        now: t0,
        leaseExpiresAt: new Date(t0.getTime() + 30_000),
      });
      expect(claimed?._id.toHexString()).toBe(enqueued._id.toHexString());
      await expect(
        adapter.markCompleted(claimed!._id, 'ny-lease', t0),
      ).resolves.toBe('applied');
      await expect(adapter.deleteDeliveredUpTo(t0)).resolves.toBe(1);
    });
  });
});
