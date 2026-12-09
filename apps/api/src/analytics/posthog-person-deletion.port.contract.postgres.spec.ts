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
  describePosthogPersonDeletionPortContract,
  type PosthogPersonDeletionSeed,
} from './posthog-person-deletion.port.contract';
import { PostgresPosthogPersonDeletionAdapter } from './posthog-person-deletion.postgres.adapter';

const ZONE_NEW_YORK = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
if (skipReason !== null) {
  console.warn(
    `[posthog-person-deletion postgres spec] skipped: ${skipReason}`,
  );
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
    CREATE VIEW ${qSchema}.posthog_person_deletions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS distinct_id,
           (1 / 0)::text AS user_id_hash,
           (1 / 0)::text AS status,
           (1 / 0)::integer AS attempts,
           now() AS available_at,
           (1 / 0)::text AS lease_token,
           now() AS lease_expires_at,
           now() AS completed_at,
           (1 / 0)::text AS last_error,
           (1 / 0)::text AS vendor_job_id,
           '{}'::text[] AS vendor_person_uuids,
           now() AS vendor_person_requested_at,
           (1 / 0)::integer AS vendor_requests_sent,
           (1 / 0)::integer AS vendor_answers_read,
           '{}'::jsonb AS vendor_receipt,
           (1 / 0)::integer AS error_count,
           now() AS verified_at,
           (1 / 0)::text AS verification,
           now() AS requested_at,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

interface RawDeletionRow {
  id: string;
  distinct_id: string;
  user_id_hash: string | null;
  status: string;
  attempts: number;
  available_at: Date;
  lease_token: string | null;
  lease_expires_at: Date | null;
  completed_at: Date | null;
  last_error: string | null;
  vendor_job_id: string | null;
  vendor_person_uuids: string[] | null;
  vendor_person_requested_at: Date | null;
  vendor_requests_sent: number | null;
  vendor_answers_read: number | null;
  vendor_receipt: Record<string, unknown> | null;
  error_count: number;
  verified_at: Date | null;
  verification: string | null;
  requested_at: Date;
  created_at: Date | null;
  updated_at: Date | null;
}

function toPlainStoredRow(row: RawDeletionRow): Record<string, unknown> {
  const plain: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    distinct_id: row.distinct_id,
    status: row.status,
    attempts: row.attempts,
    available_at: new Date(row.available_at),
    error_count: row.error_count,
    requested_at: new Date(row.requested_at),
  };
  if (row.user_id_hash !== null) plain.user_id_hash = row.user_id_hash;
  if (row.lease_token !== null) plain.lease_token = row.lease_token;
  if (row.lease_expires_at !== null) {
    plain.lease_expires_at = new Date(row.lease_expires_at);
  }
  if (row.completed_at !== null) {
    plain.completed_at = new Date(row.completed_at);
  }
  if (row.last_error !== null) plain.last_error = row.last_error;
  if (row.vendor_job_id !== null) plain.vendor_job_id = row.vendor_job_id;
  if (row.vendor_person_uuids !== null) {
    plain.vendor_person_uuids = [...row.vendor_person_uuids];
  }
  if (row.vendor_person_requested_at !== null) {
    plain.vendor_person_requested_at = new Date(row.vendor_person_requested_at);
  }
  if (row.vendor_requests_sent !== null) {
    plain.vendor_requests_sent = row.vendor_requests_sent;
  }
  if (row.vendor_answers_read !== null) {
    plain.vendor_answers_read = row.vendor_answers_read;
  }
  if (row.vendor_receipt !== null) plain.vendor_receipt = row.vendor_receipt;
  if (row.verified_at !== null) plain.verified_at = new Date(row.verified_at);
  if (row.verification !== null) plain.verification = row.verification;
  if (row.created_at !== null) plain.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) plain.updatedAt = new Date(row.updated_at);
  return plain;
}

describePostgres(
  'PostgresPosthogPersonDeletionAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    const schema = `ph_del_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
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

    describePosthogPersonDeletionPortContract('postgres', () => ({
      supportsNonConformantRows: false,
      supportsNullVerificationDistinction: false,
      port: () => new PostgresPosthogPersonDeletionAdapter(schemaPool),
      reset: async () => {
        await schemaPool.query('TRUNCATE TABLE posthog_person_deletions');
      },
      seed: async (rows: PosthogPersonDeletionSeed[]) => {
        const ids: Types.ObjectId[] = [];
        for (const [index, entry] of rows.entries()) {
          const oid = entry._id ?? new Types.ObjectId();
          const hexId = oid.toHexString();
          const distinctId =
            entry.distinct_id ??
            `contract-member-${index}-${randomBytes(6).toString('hex')}`;
          const requestedAt = entry.requested_at ?? new Date();
          await schemaPool.query(
            `INSERT INTO posthog_person_deletions (
               id, distinct_id, user_id_hash, status, attempts, available_at,
               lease_token, lease_expires_at, completed_at, last_error,
               vendor_job_id, vendor_person_uuids, vendor_person_requested_at,
               vendor_requests_sent, vendor_answers_read, vendor_receipt,
               error_count, verified_at, verification, requested_at,
               created_at, updated_at
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8, $9, $10,
               $11, $12, $13,
               $14, $15, $16::jsonb,
               $17, $18, $19, $20,
               $20, $20
             )`,
            [
              hexId,
              distinctId,
              entry.user_id_hash ?? null,
              entry.status,
              entry.attempts ?? 0,
              entry.available_at ?? requestedAt,
              entry.lease_token ?? null,
              entry.lease_expires_at ?? null,
              entry.completed_at ?? null,
              entry.last_error ?? null,
              entry.vendor_job_id ?? null,
              entry.vendor_person_uuids ?? null,
              entry.vendor_person_requested_at ?? null,
              entry.vendor_requests_sent ?? null,
              entry.vendor_answers_read ?? null,
              entry.vendor_receipt
                ? JSON.stringify(entry.vendor_receipt)
                : null,
              entry.error_count ?? 0,
              entry.verified_at ?? null,
              entry.verification ?? null,
              requestedAt,
            ],
          );
          ids.push(oid);
        }
        return ids;
      },
      stored: async () => {
        const res = await schemaPool.query<RawDeletionRow>(
          `SELECT * FROM posthog_person_deletions ORDER BY requested_at ASC, id ASC`,
        );
        return res.rows.map(toPlainStoredRow);
      },
      brokenPort: () => new PostgresPosthogPersonDeletionAdapter(brokenPool),
    }));

    describeZones('session TimeZone=America/New_York', () => {
      it('evaluates claim windows and overdue summary counts in exact UTC under America/New_York', async () => {
        const nyPool = makeSchemaPool(rawPool, schema, ZONE_NEW_YORK);
        const adapter = new PostgresPosthogPersonDeletionAdapter(nyPool);
        await schemaPool.query('TRUNCATE TABLE posthog_person_deletions');

        const now = new Date('2026-11-16T12:00:00.000Z');
        const oldAt = new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000);
        await adapter.enqueue({ distinctId: 'ny-old', now: oldAt });

        const summary = await adapter.summarize(now);
        expect(summary.waiting.count).toBe(1);
        expect(summary.waiting.olderThan14Days).toBe(1);
        expect(summary.waiting.oldestRequestedAt).toEqual(oldAt);

        const claimed = await adapter.claimNext({
          leaseToken: 'ny-tok',
          now,
          leaseExpiresAt: new Date(now.getTime() + 60_000),
        });
        expect(claimed?.distinct_id).toBe('ny-old');
        await expect(
          adapter.markDone(claimed!._id, 'ny-tok', {
            at: now,
            verification: 'provider_completed',
          }),
        ).resolves.toBe('applied');
      });
    });
  },
);
