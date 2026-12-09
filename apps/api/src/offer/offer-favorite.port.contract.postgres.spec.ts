import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgRaw,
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
  describeOfferFavoritePortContract,
  type OfferFavoriteContractHarness,
} from './offer-favorite.port.contract';
import { PostgresOfferFavoriteAdapter } from './offer-favorite.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-favorite postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const HEX_24 = /^[0-9a-f]{24}$/i;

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
    CREATE VIEW ${qSchema}.favorite_offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS offer_id,
           (1 / 0)::text AS user_id,
           (1 / 0)::bigint AS seq,
           true AS offer_id_present,
           'objectid'::text AS offer_id_kind,
           'null'::jsonb AS offer_id_raw,
           'objectid'::text AS user_id_kind,
           'null'::jsonb AS user_id_raw,
           NULL::timestamptz AS created_at,
           NULL::text AS created_at_kind,
           NULL::jsonb AS created_at_raw,
           NULL::timestamptz AS updated_at,
           NULL::text[] AS stored_null_keys,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;
  `);
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): OfferFavoriteContractHarness {
  const favoritesTable = pgTable('favorite_offers', schema);
  const offersTable = pgTable('offers', schema);
  const executor = toPgPoolExecutor(pool);

  return {
    port: () => new PostgresOfferFavoriteAdapter(pool, schema),
    brokenPort: () => new PostgresOfferFavoriteAdapter(pool, brokenSchema),
    idAt,
    reset: async () => {
      await executor.execute(
        pgSql`TRUNCATE TABLE ${favoritesTable}, ${offersTable} RESTART IDENTITY`,
      );
    },
    insertFavorites: async (rows) => {
      for (const row of rows) {
        const hasOfferId = Object.prototype.hasOwnProperty.call(
          row,
          'offer_id',
        );
        const rawOfferId = row.offer_id;
        const offerIdPresent = hasOfferId;
        const offerId =
          typeof rawOfferId === 'string' && HEX_24.test(rawOfferId)
            ? rawOfferId.toLowerCase()
            : null;
        const offerIdKind = !hasOfferId
          ? null
          : rawOfferId === null
            ? 'null'
            : offerId !== null
              ? 'objectid'
              : 'raw';
        const offerIdRaw =
          offerIdKind === 'raw' ? JSON.stringify(rawOfferId) : null;

        const rawUserId = row.user_id;
        const userId =
          typeof rawUserId === 'string' && HEX_24.test(rawUserId)
            ? rawUserId.toLowerCase()
            : null;
        const userIdKind =
          rawUserId === undefined
            ? null
            : rawUserId === null
              ? 'null'
              : userId !== null
                ? 'objectid'
                : 'raw';
        const userIdRaw =
          userIdKind === 'raw' ? JSON.stringify(rawUserId) : null;

        const createdAt =
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
        const updatedAt =
          row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null;

        const extra: Record<string, unknown> = {};
        const known = new Set([
          '_id',
          'user_id',
          'offer_id',
          'createdAt',
          'updatedAt',
        ]);
        for (const [k, v] of Object.entries(row)) {
          if (!known.has(k)) extra[k] = v;
        }

        await executor.execute(pgSql`
          INSERT INTO ${favoritesTable} (
            id, user_id, user_id_kind, user_id_raw,
            offer_id, offer_id_present, offer_id_kind, offer_id_raw,
            created_at, updated_at, extra
          ) VALUES (
            ${String(row._id).toLowerCase()},
            ${userId},
            ${userIdKind},
            ${userIdRaw}::jsonb,
            ${offerId},
            ${offerIdPresent},
            ${offerIdKind},
            ${offerIdRaw}::jsonb,
            ${createdAt}::timestamptz,
            ${updatedAt}::timestamptz,
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    },
    storedFavorites: async () => {
      const rows = await executor.query<{
        id: string;
        user_id: string | null;
        user_id_raw: unknown;
        offer_id: string | null;
        offer_id_present: boolean | null;
        offer_id_kind: string | null;
        offer_id_raw: unknown;
        created_at: string | null;
        updated_at: string | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT id, user_id, user_id_raw,
               offer_id, offer_id_present, offer_id_kind, offer_id_raw,
               ${pgRaw(`to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at`)},
               ${pgRaw(`to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at`)},
               extra
        FROM ${favoritesTable}
        ORDER BY id ASC
      `);
      return rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.user_id !== null) out.user_id = row.user_id;
        else if (row.user_id_raw !== null) out.user_id = row.user_id_raw;
        if (row.offer_id_present !== false) {
          if (row.offer_id !== null) out.offer_id = row.offer_id;
          else if (row.offer_id_kind === 'null') out.offer_id = null;
          else if (row.offer_id_raw !== null) out.offer_id = row.offer_id_raw;
        }
        if (row.extra) {
          for (const [k, v] of Object.entries(row.extra)) out[k] = v;
        }
        if (row.created_at !== null) out.createdAt = new Date(row.created_at);
        if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
        return out;
      });
    },
    insertOffers: async (rows) => {
      for (const row of rows) {
        const nullKeys = Object.entries(row)
          .filter(([, v]) => v === null)
          .map(([k]) => k);
        const countriesText =
          typeof row.countries === 'string' ? row.countries : null;
        const countriesRaw =
          row.countries !== undefined &&
          row.countries !== null &&
          typeof row.countries !== 'string'
            ? JSON.stringify(row.countries)
            : null;
        const countriesKind =
          countriesRaw !== null
            ? 'raw'
            : countriesText !== null
              ? 'string'
              : null;

        await executor.execute(pgSql`
          INSERT INTO ${offersTable} (
            id, brand_id, offer_name, offer_id, merchant_id,
            logo_desktop, logo, logo_mobile, logo_circle, banner,
            commission_store, product_type, offer_name_display,
            offer_display_tags, categories, countries, countries_kind, countries_raw,
            is_global, status, disabled, source, tracking_link, preview_url,
            commissions, competitor_rates, custom_terms, partner_availability,
            cashback_allowed, countries_iso, extra_store, stored_null_keys
          ) VALUES (
            ${String(row._id).toLowerCase()},
            ${typeof row.brand_id === 'string' ? row.brand_id.toLowerCase() : null},
            ${(row.offer_name as string | null | undefined) ?? null},
            ${typeof row.offer_id === 'number' ? row.offer_id : null}::bigint,
            ${typeof row.merchant_id === 'number' ? row.merchant_id : null}::bigint,
            ${(row.logo_desktop as string | null | undefined) ?? null},
            ${(row.logo as string | null | undefined) ?? null},
            ${(row.logo_mobile as string | null | undefined) ?? null},
            ${(row.logo_circle as string | null | undefined) ?? null},
            ${(row.banner as string | null | undefined) ?? null},
            ${row.commission_store !== undefined && row.commission_store !== null ? String(row.commission_store) : null}::numeric,
            ${row.product_type !== undefined && row.product_type !== null ? JSON.stringify(row.product_type) : null}::jsonb,
            ${(row.offer_name_display as string | null | undefined) ?? null},
            ${row.offer_display_tags !== undefined && row.offer_display_tags !== null ? JSON.stringify(row.offer_display_tags) : null}::jsonb,
            ${(row.categories as string | null | undefined) ?? null},
            ${countriesText},
            ${countriesKind},
            ${countriesRaw}::jsonb,
            ${typeof row.is_global === 'boolean' ? row.is_global : null},
            ${(row.status as string | null | undefined) ?? null},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${(row.source as string | null | undefined) ?? null},
            ${(row.tracking_link as string | null | undefined) ?? null},
            ${(row.preview_url as string | null | undefined) ?? null},
            ${row.commissions !== undefined && row.commissions !== null ? JSON.stringify(row.commissions) : null}::jsonb,
            ${row.competitor_rates !== undefined && row.competitor_rates !== null ? JSON.stringify(row.competitor_rates) : null}::jsonb,
            ${(row.custom_terms as string | null | undefined) ?? null},
            ${(row.partner_availability as string | null | undefined) ?? null},
            ${typeof row.cashback_allowed === 'boolean' ? row.cashback_allowed : null},
            ${row.countries_iso !== undefined && row.countries_iso !== null ? JSON.stringify(row.countries_iso) : null}::jsonb,
            ${typeof row.extra_store === 'boolean' ? row.extra_store : null},
            ${nullKeys.length > 0 ? nullKeys : null}
          )
        `);
      }
    },
    isStoreDownError: (error) => {
      if (!(error instanceof Error)) return false;
      const code = (error as { code?: unknown }).code;
      return (
        code === '22012' ||
        code === '55000' ||
        code === '42P01' ||
        error.message.startsWith('a statement on the test database failed:')
      );
    },
  };
}

describePostgres(
  'PostgresOfferFavoriteAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `offer_favorite_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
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

    describeOfferFavoritePortContract('postgres', () =>
      harness(pool, schema, brokenSchema),
    );

    describeZones(`in TimeZone=${ZONE}`, () => {
      let tzPool: PgConnection;
      beforeAll(() => {
        tzPool = makeSchemaPool(pool, schema, ZONE);
      });

      it('stores addFavoriteOffer timestamps in UTC without session TimeZone drift', async () => {
        await pool.query(
          `TRUNCATE TABLE "${schema}".favorite_offers RESTART IDENTITY`,
        );
        const adapter = new PostgresOfferFavoriteAdapter(tzPool, schema);
        const before = Date.now();
        const created = await adapter.addFavoriteOffer(idAt(1), idAt(11));
        const after = Date.now();

        expect(created.createdAt).toBeInstanceOf(Date);
        expect(created.createdAt!.getTime()).toBeGreaterThanOrEqual(
          before - 1_000,
        );
        expect(created.createdAt!.getTime()).toBeLessThanOrEqual(after + 1_000);

        const listed = await adapter.findFavoritesWithOffers(idAt(1), {
          skip: 0,
          limit: 10,
        });
        expect(listed).toHaveLength(1);
        expect(listed[0].createdAt).toEqual(created.createdAt);
        expect(listed[0].updatedAt).toEqual(created.updatedAt);
      });
    });
  },
);
