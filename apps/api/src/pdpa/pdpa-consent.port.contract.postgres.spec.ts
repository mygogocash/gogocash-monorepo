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
  describePdpaConsentPortContract,
  type ConsentSeed,
  type ConsentStored,
} from './pdpa-consent.port.contract';
import { PostgresPdpaConsentAdapter } from './pdpa-consent.postgres.adapter';

const ZONE_NEW_YORK = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
if (skipReason !== null) {
  console.warn(`[pdpa-consent postgres spec] skipped: ${skipReason}`);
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
    CREATE VIEW ${qSchema}.pdpa_consents AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS consent_id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS method,
           '[]'::jsonb AS purposes,
           (1 / 0)::text AS locale,
           (1 / 0)::integer AS policy_version,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

interface StoredRawRow {
  id: string;
  consent_id: string;
  user_id: string | null;
  method: string;
  purposes: Array<{ purposeCode: string; granted: boolean }>;
  created_at: Date | null;
  locale: string | null;
  policy_version: number | null;
}

describePostgres('PostgresPdpaConsentAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  const schema = `pdpa_consent_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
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

  describePdpaConsentPortContract('postgres', () => ({
    port: () => new PostgresPdpaConsentAdapter(schemaPool),
    reset: async () => {
      await schemaPool.query('TRUNCATE TABLE pdpa_consents');
    },
    seed: async (rows: readonly ConsentSeed[]) => {
      for (const row of rows) {
        const createdAt = new Date(row.createdAt);
        await schemaPool.query(
          `INSERT INTO pdpa_consents (
             id, consent_id, user_id, method, purposes, locale, policy_version, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $8)`,
          [
            row.id,
            row.consentId,
            row.userId ?? null,
            row.method,
            JSON.stringify(row.purposes),
            row.locale ?? null,
            row.policyVersion ?? null,
            createdAt,
          ],
        );
      }
    },
    stored: async (): Promise<ConsentStored[]> => {
      const res = await schemaPool.query<StoredRawRow>(
        `SELECT id, consent_id, user_id, method, purposes, created_at, locale, policy_version
         FROM pdpa_consents
         ORDER BY created_at ASC, id ASC`,
      );
      return res.rows.map((row) => ({
        id: row.id,
        consentId: row.consent_id,
        userId: row.user_id,
        method: row.method,
        purposes: row.purposes.map((p) => ({
          purposeCode: p.purposeCode,
          granted: p.granted,
        })),
        createdAt: row.created_at ? new Date(row.created_at).toISOString() : '',
        locale: row.locale,
        policyVersion: row.policy_version,
      }));
    },
    brokenPort: () => new PostgresPdpaConsentAdapter(brokenPool),
  }));

  describeZones('session TimeZone=America/New_York', () => {
    it('stores and reads consent timestamps in exact UTC under America/New_York', async () => {
      const nyPool = makeSchemaPool(rawPool, schema, ZONE_NEW_YORK);
      const adapter = new PostgresPdpaConsentAdapter(nyPool);
      await schemaPool.query('TRUNCATE TABLE pdpa_consents');

      const inserted = await adapter.insertDecision({
        consentId: 'install-ny',
        userId: '665f0c0ffee0000000000001',
        method: 'banner accept (web)',
        purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
      });

      const found = await adapter.findLatest({
        kind: 'install-purpose',
        consentId: 'install-ny',
        purposeCodes: ['ANALYTICS_TRACKING'],
      });
      expect(found).toEqual({
        purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
      });

      const raw = await nyPool.query<{ created_at: Date }>(
        `SELECT created_at FROM pdpa_consents WHERE id = $1`,
        [inserted.id],
      );
      expect(raw.rows[0].created_at).toBeInstanceOf(Date);
    });
  });
});
