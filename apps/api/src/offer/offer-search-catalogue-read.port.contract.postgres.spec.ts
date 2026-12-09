import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferSearchCatalogueReadPortContract,
  type OfferSearchCatalogueReadContractHarness,
} from './offer-search-catalogue-read.port.contract';
import { PostgresOfferSearchCatalogueReadAdapter } from './offer-search-catalogue-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[offer-search-catalogue-read postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const BOOST_TREATMENTS = new Set(['pinned', 'boost', 'blocked']);

function idAt(n: number): string {
  return n.toString(16).padStart(24, '0');
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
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
    CREATE VIEW ${qSchema}.search_blacklists AS
    SELECT (1 / 0)::text AS id,
           NULL::text AS term,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           '{}'::json AS doc
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.search_boost_rules AS
    SELECT (1 / 0)::text AS id,
           ''::text AS offer_id,
           NULL::text AS treatment,
           NULL::text AS treatment_text,
           NULL::text[] AS keywords,
           NULL::jsonb AS keywords_raw,
           NULL::numeric AS weight,
           NULL::numeric AS boost_weight,
           NULL::text AS reason,
           true AS is_active,
           NULL::jsonb AS is_active_raw,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           NULL::text[] AS stored_null_keys,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.featured_search_terms AS
    SELECT (1 / 0)::text AS id,
           NULL::text AS term,
           0::double precision AS sort_order,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           '{}'::json AS doc
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.brands AS
    SELECT (1 / 0)::text AS id,
           NULL::text AS brand_name,
           NULL::jsonb AS main_links,
           NULL::jsonb AS program_orders,
           false AS disabled,
           NULL::text[] AS stored_null_keys
    WHERE (1 / 0) = 0;
  `);
}

function jsonDoc(doc: Record<string, unknown>): string {
  return JSON.stringify(doc, (_key, val) =>
    val instanceof Date ? val.toISOString() : val,
  );
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): OfferSearchCatalogueReadContractHarness {
  const blacklistTable = pgTable('search_blacklists', schema);
  const boostTable = pgTable('search_boost_rules', schema);
  const featuredTable = pgTable('featured_search_terms', schema);
  const brandsTable = pgTable('brands', schema);
  const executor = toPgPoolExecutor(pool);

  return {
    port: () => new PostgresOfferSearchCatalogueReadAdapter(pool, schema),
    brokenPort: () =>
      new PostgresOfferSearchCatalogueReadAdapter(pool, brokenSchema),
    idAt,
    reset: async () => {
      await executor.execute(
        pgSql`TRUNCATE TABLE ${blacklistTable}, ${boostTable}, ${featuredTable}, ${brandsTable} RESTART IDENTITY`,
      );
    },
    insertBlacklist: async (docs) => {
      for (const doc of docs) {
        const createdAt =
          doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null;
        const updatedAt =
          doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null;
        await executor.execute(pgSql`
          INSERT INTO ${blacklistTable} (id, term, created_at, updated_at, doc)
          VALUES (
            ${String(doc._id).toLowerCase()},
            ${typeof doc.term === 'string' ? doc.term : null},
            ${createdAt}::timestamptz,
            ${updatedAt}::timestamptz,
            ${jsonDoc(doc)}::json
          )
        `);
      }
    },
    insertBoostRules: async (docs) => {
      for (const doc of docs) {
        const nullKeys = Object.entries(doc)
          .filter(([, v]) => v === null)
          .map(([k]) => k);
        const treatment =
          typeof doc.treatment === 'string' &&
          BOOST_TREATMENTS.has(doc.treatment)
            ? doc.treatment
            : null;
        const treatmentText =
          typeof doc.treatment === 'string' &&
          !BOOST_TREATMENTS.has(doc.treatment)
            ? doc.treatment
            : null;
        const keywords =
          Array.isArray(doc.keywords) &&
          doc.keywords.every((item) => typeof item === 'string')
            ? (doc.keywords as string[])
            : null;
        const keywordsRaw =
          doc.keywords !== undefined &&
          doc.keywords !== null &&
          keywords === null
            ? JSON.stringify(doc.keywords)
            : null;
        const isActive =
          typeof doc.is_active === 'boolean' ? doc.is_active : null;
        const isActiveRaw =
          doc.is_active !== undefined &&
          doc.is_active !== null &&
          isActive === null
            ? JSON.stringify(doc.is_active)
            : null;
        const createdAt =
          doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null;
        const updatedAt =
          doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null;

        await executor.execute(pgSql`
          INSERT INTO ${boostTable} (
            id, offer_id, treatment, treatment_text,
            keywords, keywords_raw, weight, boost_weight, reason,
            is_active, is_active_raw, created_at, updated_at, stored_null_keys
          ) VALUES (
            ${String(doc._id).toLowerCase()},
            ${String(doc.offer_id)},
            ${treatment},
            ${treatmentText},
            ${keywords},
            ${keywordsRaw}::jsonb,
            ${typeof doc.weight === 'number' ? String(doc.weight) : null}::numeric,
            ${typeof doc.boost_weight === 'number' ? String(doc.boost_weight) : null}::numeric,
            ${typeof doc.reason === 'string' ? doc.reason : null},
            ${isActive},
            ${isActiveRaw}::jsonb,
            ${createdAt}::timestamptz,
            ${updatedAt}::timestamptz,
            ${nullKeys.length > 0 ? nullKeys : null}
          )
        `);
      }
    },
    insertFeaturedTerms: async (docs) => {
      for (const doc of docs) {
        const createdAt =
          doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null;
        const updatedAt =
          doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null;
        await executor.execute(pgSql`
          INSERT INTO ${featuredTable} (
            id, term, sort_order, created_at, updated_at, doc
          ) VALUES (
            ${String(doc._id).toLowerCase()},
            ${typeof doc.term === 'string' ? doc.term : null},
            ${typeof doc.sort_order === 'number' ? doc.sort_order : null}::double precision,
            ${createdAt}::timestamptz,
            ${updatedAt}::timestamptz,
            ${jsonDoc(doc)}::json
          )
        `);
      }
    },
    insertBrands: async (docs) => {
      for (const doc of docs) {
        const nullKeys = Object.entries(doc)
          .filter(([, v]) => v === null)
          .map(([k]) => k);
        await executor.execute(pgSql`
          INSERT INTO ${brandsTable} (
            id, brand_name, brand_slug, main_links, program_orders,
            logo, disabled, stored_null_keys
          ) VALUES (
            ${String(doc._id).toLowerCase()},
            ${typeof doc.brand_name === 'string' ? doc.brand_name : null},
            ${typeof doc.brand_slug === 'string' ? doc.brand_slug : null},
            ${doc.main_links !== undefined && doc.main_links !== null ? JSON.stringify(doc.main_links) : null}::jsonb,
            ${doc.program_orders !== undefined && doc.program_orders !== null ? JSON.stringify(doc.program_orders) : null}::jsonb,
            ${typeof doc.logo === 'string' ? doc.logo : null},
            ${typeof doc.disabled === 'boolean' ? doc.disabled : null},
            ${nullKeys.length > 0 ? nullKeys : null}
          )
        `);
      }
    },
  };
}

describePostgres(
  'PostgresOfferSearchCatalogueReadAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `offer_search_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      await createBrokenView(pool, brokenSchema);
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeOfferSearchCatalogueReadPortContract('postgres', () =>
      harness(pool, schema, brokenSchema),
    );

    describeZones(`in TimeZone=${ZONE}`, () => {
      let tzPool: PgConnection;
      beforeAll(() => {
        tzPool = makeSchemaPool(pool, schema, ZONE);
      });

      it('preserves UTC Date values on boost rules and featured terms regardless of session TimeZone', async () => {
        const h = harness(pool, schema, brokenSchema);
        await h.reset();
        const stamp = new Date('2026-06-15T12:34:56.789Z');
        await h.insertBoostRules([
          {
            _id: idAt(1),
            offer_id: 'offer-tz',
            treatment: 'boost',
            keywords: ['tz'],
            boost_weight: 2,
            is_active: true,
            createdAt: stamp,
            updatedAt: stamp,
          },
        ]);
        await h.insertFeaturedTerms([
          {
            _id: idAt(2),
            term: 'tz-term',
            sort_order: 1,
            is_active: true,
            createdAt: stamp,
            updatedAt: stamp,
          },
        ]);

        const adapter = new PostgresOfferSearchCatalogueReadAdapter(
          tzPool,
          schema,
        );
        const rules = await adapter.findSearchRankingRules();
        expect(rules.boosts[0].createdAt).toEqual(stamp);
        expect(rules.boosts[0].updatedAt).toEqual(stamp);
        expect(rules.featured[0].createdAt).toEqual(stamp);
        expect(rules.featured[0].updatedAt).toEqual(stamp);
      });
    });
  },
);
