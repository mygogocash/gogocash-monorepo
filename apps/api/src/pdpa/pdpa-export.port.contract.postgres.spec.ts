import { randomBytes } from 'node:crypto';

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
  describePdpaExportPortContract,
  type ExportClaimStored,
  type ExportRequestSeed,
  type ExportRequestStored,
} from './pdpa-export.port.contract';
import { PostgresPdpaExportAdapter } from './pdpa-export.postgres.adapter';

const ZONE_NEW_YORK = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
if (skipReason !== null) {
  console.warn(`[pdpa-export postgres spec] skipped: ${skipReason}`);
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

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.data_export_claims AS
    SELECT (1 / 0)::text AS id,
           now() AS claimed_at,
           (1 / 0)::text AS token
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.data_export_requests AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           now() AS requested_at,
           (1 / 0)::text AS delivery,
           (1 / 0)::text AS status,
           (1 / 0)::bigint AS size_bytes,
           false AS may_have_been_delivered,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

interface RawRequestRow {
  id: string;
  user_id: string;
  requested_at: Date;
  status: string;
  delivery: string | null;
  size_bytes: string | number | null;
  may_have_been_delivered: boolean | null;
}

describePostgres('PostgresPdpaExportAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  const schema = `pdpa_export_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
  const brokenSchema = `${schema}_broken`;
  let pg: TestPostgres;
  let rawPool: Pool;
  let schemaPool: ReturnType<typeof makeSchemaPool>;
  let brokenPool: ReturnType<typeof makeSchemaPool>;

  beforeAll(async () => {
    pg = await startTestPostgres();
    try {
      rawPool = pg.newPool(4);
      await rawPool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      schemaPool = makeSchemaPool(rawPool, schema);
      await applyAllMigrations(rawPool, schema);
      await createBrokenViews(rawPool, brokenSchema);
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

  describePdpaExportPortContract('postgres', () => ({
    port: () => new PostgresPdpaExportAdapter(schemaPool),
    reset: async () => {
      await schemaPool.query(
        'TRUNCATE TABLE data_export_claims, data_export_requests',
      );
    },
    seedRequest: async (rows: readonly ExportRequestSeed[]) => {
      for (const row of rows) {
        const at = new Date(row.requestedAt);
        await schemaPool.query(
          `INSERT INTO data_export_requests (
             id, user_id, requested_at, delivery, status, size_bytes, may_have_been_delivered, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $3, $3)`,
          [
            row.id,
            row.userId,
            at,
            row.delivery ?? null,
            row.status,
            row.sizeBytes ?? null,
            row.mayHaveBeenDelivered ?? null,
          ],
        );
      }
    },
    seedClaim: async (row) => {
      await schemaPool.query(
        `INSERT INTO data_export_claims (id, claimed_at, token)
         VALUES ($1, $2, $3)`,
        [row.memberId, new Date(row.claimedAt), row.token],
      );
    },
    requests: async (): Promise<ExportRequestStored[]> => {
      const res = await schemaPool.query<RawRequestRow>(
        `SELECT id, user_id, requested_at, status, delivery, size_bytes, may_have_been_delivered
         FROM data_export_requests
         ORDER BY requested_at ASC, id ASC`,
      );
      return res.rows.map((row) => ({
        id: row.id,
        userId: row.user_id,
        requestedAt: new Date(row.requested_at).toISOString(),
        status: row.status,
        delivery: row.delivery,
        sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
        mayHaveBeenDelivered: row.may_have_been_delivered,
      }));
    },
    claims: async (): Promise<ExportClaimStored[]> => {
      const res = await schemaPool.query<{
        id: string;
        claimed_at: Date;
        token: string;
      }>(
        `SELECT id, claimed_at, token
         FROM data_export_claims
         ORDER BY id ASC`,
      );
      return res.rows.map((row) => ({
        memberId: row.id,
        claimedAt: new Date(row.claimed_at).toISOString(),
        token: row.token,
      }));
    },
    brokenPort: () => new PostgresPdpaExportAdapter(brokenPool),
  }));

  describe('concurrent claimSlot race', () => {
    it('allows exactly one concurrent claim to win when eight claim at once', async () => {
      await schemaPool.query('TRUNCATE TABLE data_export_claims');
      const port = new PostgresPdpaExportAdapter(schemaPool);
      const now = new Date('2026-11-15T05:00:00.000Z');
      const staleBefore = new Date('2026-11-15T04:45:00.000Z');
      const outcomes = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          port.claimSlot({
            memberId: '665f0c0ffee0000000000001',
            now,
            staleBefore,
            token: `token-${idx}`,
          }),
        ),
      );
      expect(outcomes.filter((o) => o === 'claimed')).toHaveLength(1);
      expect(outcomes.filter((o) => o === 'held')).toHaveLength(7);
    });
  });

  describeZones('session TimeZone=America/New_York', () => {
    it('evaluates claim staleness and export windows in exact UTC under America/New_York', async () => {
      const nyPool = makeSchemaPool(rawPool, schema, ZONE_NEW_YORK);
      const adapter = new PostgresPdpaExportAdapter(nyPool);
      await schemaPool.query(
        'TRUNCATE TABLE data_export_claims, data_export_requests',
      );

      const memberId = '665f0c0ffee0000000000001';
      await expect(
        adapter.claimSlot({
          memberId,
          now: new Date('2026-11-15T05:00:00.000Z'),
          staleBefore: new Date('2026-11-15T04:45:00.000Z'),
          token: 'ny-tok-1',
        }),
      ).resolves.toBe('claimed');

      await expect(
        adapter.claimSlot({
          memberId,
          now: new Date('2026-11-15T05:01:00.000Z'),
          staleBefore: new Date('2026-11-15T05:00:00.000Z'),
          token: 'ny-tok-2',
        }),
      ).resolves.toBe('held');

      await adapter.insertRequest({
        status: 'sent',
        userId: memberId,
        requestedAt: new Date('2026-11-15T05:00:00.000Z'),
        sizeBytes: 128,
        delivery: 'link',
      });

      const found = await adapter.findLatestCounted(
        memberId,
        new Date('2026-11-15T05:00:00.000Z'),
      );
      expect(found).toEqual({ status: 'sent' });
    });
  });
});
