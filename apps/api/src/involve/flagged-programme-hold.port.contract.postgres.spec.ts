import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeFlaggedProgrammeHoldContract,
  type BrandTermsVersionSeed,
  type FlaggedProgrammeHoldContractHarness,
} from './flagged-programme-hold.port.contract';
import { PostgresFlaggedProgrammeHoldAdapter } from './flagged-programme-hold.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[flagged-programme-hold postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."brand_terms_versions" AS
    SELECT
      NULL::text AS id,
      NULL::text AS scope,
      NULL::text AS offer_source,
      NULL::numeric AS offer_id,
      NULL::timestamptz AS effective_from,
      NULL::jsonb AS before
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): FlaggedProgrammeHoldContractHarness {
  return {
    port: () => new PostgresFlaggedProgrammeHoldAdapter(pool, schema),
    brokenPort: () =>
      new PostgresFlaggedProgrammeHoldAdapter(pool, brokenSchema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".brand_terms_versions CASCADE`);
    },
    seedVersions: async (rows: readonly BrandTermsVersionSeed[]) => {
      for (const row of rows) {
        const effKind =
          row.effective_from instanceof Date
            ? 'date'
            : typeof row.effective_from === 'string'
              ? 'string'
              : typeof row.effective_from === 'number'
                ? 'number'
                : 'null';
        const effDate =
          row.effective_from instanceof Date
            ? row.effective_from.toISOString()
            : null;
        const effRaw =
          row.effective_from instanceof Date || row.effective_from === null
            ? null
            : JSON.stringify(row.effective_from);

        const offerIdKind =
          typeof row.offer_id === 'number'
            ? 'number'
            : typeof row.offer_id === 'string'
              ? 'string'
              : row.offer_id === null
                ? 'null'
                : null;
        const offerIdNum =
          typeof row.offer_id === 'number' ? row.offer_id : null;
        const offerIdText =
          typeof row.offer_id === 'string' ? row.offer_id : null;

        await pool.query(
          `INSERT INTO "${schema}".brand_terms_versions (
            id, scope, offer_source, offer_id, offer_id_kind, offer_id_text,
            effective_from, effective_from_kind, effective_from_raw, before, after
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7::timestamptz, $8, $9::jsonb, $10::jsonb, $11::jsonb
          )`,
          [
            row.id,
            row.scope,
            row.offer_source ?? null,
            offerIdNum,
            offerIdKind,
            offerIdText,
            effDate,
            effKind,
            effRaw,
            row.before ? JSON.stringify(row.before) : null,
            row.after ? JSON.stringify(row.after) : null,
          ],
        );
      }
    },
  };
}

describePostgres(
  'PostgresFlaggedProgrammeHoldAdapter contract on PostgreSQL (Wave 3E)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('flaggedhold');
      brokenSchema = await server.createSchema('flaggedholdbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema identifier', () => {
      expect(
        () =>
          new PostgresFlaggedProgrammeHoldAdapter({} as Pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    describeFlaggedProgrammeHoldContract('PostgreSQL', () =>
      createHarness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeFlaggedProgrammeHoldContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
