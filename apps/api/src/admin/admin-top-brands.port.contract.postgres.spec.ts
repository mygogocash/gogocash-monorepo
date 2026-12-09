import { Types } from 'mongoose';

import {
  asIsoOrNull,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { plainRows } from 'src/offer/offer-plain-rows';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminTopBrandsPortContract,
  type TopBrandStore,
} from './admin-top-brands.port.contract';
import { PostgresAdminTopBrandsAdapter } from './admin-top-brands.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-top-brands postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const CONFIG_KNOWN_KEYS = new Set([
  '_id',
  'market',
  'brands',
  'brandsDesktop',
  'brandsMobile',
  'createdAt',
  'updatedAt',
  '__v',
]);

const BRAND_KNOWN_KEYS = new Set([
  '_id',
  'brand_name',
  'brand_slug',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
  'createdAt',
  'updatedAt',
]);

const OFFER_KNOWN_KEYS = new Set([
  '_id',
  'offer_id',
  'offer_name',
  'brand_id',
  'disabled',
  'status',
  'countries_iso',
  'commission_store',
  'tracking_link',
  'extra_store',
  'product_type',
  'datetime_created',
  'createdAt',
  'updatedAt',
]);

async function seedConfig(pool: Pool, schema: string, row: Row): Promise<void> {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!CONFIG_KNOWN_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  const hasMarket = Object.prototype.hasOwnProperty.call(row, 'market');
  const market = hasMarket && row.market !== null ? String(row.market) : null;
  const marketIsNull = hasMarket && row.market === null ? true : null;

  await pool.query(
    `INSERT INTO "${schema}".top_brand_configs (
       id, market, market_is_null, brands, brands_desktop, brands_mobile,
       extra, version, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb,
       $7::jsonb, $8, $9::timestamptz, $10::timestamptz
     )`,
    [
      String(row._id).toLowerCase(),
      market,
      marketIsNull,
      row.brands !== undefined
        ? JSON.stringify(plainRows(row.brands as unknown[]))
        : null,
      row.brandsDesktop !== undefined
        ? JSON.stringify(plainRows(row.brandsDesktop as unknown[]))
        : null,
      row.brandsMobile !== undefined
        ? JSON.stringify(plainRows(row.brandsMobile as unknown[]))
        : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      typeof row.__v === 'number' ? row.__v : null,
      row.createdAt instanceof Date ? asIsoOrNull(row.createdAt) : null,
      row.updatedAt instanceof Date ? asIsoOrNull(row.updatedAt) : null,
    ],
  );
}

async function seedBrand(pool: Pool, schema: string, row: Row): Promise<void> {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!BRAND_KNOWN_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  let logo: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'logo')) {
    if (typeof row.logo === 'string') logo = row.logo;
    else if (row.logo !== undefined) extra.logo = row.logo;
  }

  await pool.query(
    `INSERT INTO "${schema}".brands (
       id, brand_name, brand_slug, logo, logo_asset,
       logo_circle, logo_circle_asset, banner, banner_asset,
       extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5::jsonb,
       $6, $7::jsonb, $8, $9::jsonb,
       $10::jsonb, $11::timestamptz, $12::timestamptz
     )`,
    [
      String(row._id).toLowerCase(),
      typeof row.brand_name === 'string' ? row.brand_name : null,
      typeof row.brand_slug === 'string' ? row.brand_slug : null,
      logo,
      row.logo_asset !== undefined ? JSON.stringify(row.logo_asset) : null,
      typeof row.logo_circle === 'string' ? row.logo_circle : null,
      row.logo_circle_asset !== undefined
        ? JSON.stringify(row.logo_circle_asset)
        : null,
      typeof row.banner === 'string' ? row.banner : null,
      row.banner_asset !== undefined ? JSON.stringify(row.banner_asset) : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      row.createdAt instanceof Date ? asIsoOrNull(row.createdAt) : null,
      row.updatedAt instanceof Date ? asIsoOrNull(row.updatedAt) : null,
    ],
  );
}

async function seedOffer(pool: Pool, schema: string, row: Row): Promise<void> {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!OFFER_KNOWN_KEYS.has(k) && v !== undefined) {
      extra[k] = plainRows([v])[0];
    }
  }

  let disabled: boolean | null = null;
  let disabledText: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'disabled')) {
    if (typeof row.disabled === 'boolean') disabled = row.disabled;
    else if (typeof row.disabled === 'string') disabledText = row.disabled;
  }

  let commissionStore: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'commission_store')) {
    if (typeof row.commission_store === 'number') {
      commissionStore = String(row.commission_store);
    } else if (row.commission_store !== undefined) {
      extra.commission_store = row.commission_store;
    }
  }

  let brandId: string | null = null;
  if (Object.prototype.hasOwnProperty.call(row, 'brand_id')) {
    if (row.brand_id instanceof Types.ObjectId) {
      brandId = row.brand_id.toHexString();
    } else if (row.brand_id === null) {
      extra.brand_id_is_null = true;
    } else if (
      typeof row.brand_id === 'string' &&
      /^[0-9a-f]{24}$/i.test(row.brand_id)
    ) {
      brandId = row.brand_id.toLowerCase();
    } else if (row.brand_id !== undefined) {
      extra.brand_id = row.brand_id;
    }
  }

  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, offer_name, brand_id,
       disabled, disabled_text, status, countries_iso,
       commission_store, tracking_link, extra_store, product_type,
       datetime_created, extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, $7, $8::jsonb,
       $9, $10, $11, $12::jsonb,
       $13::timestamptz, $14::jsonb, $15::timestamptz, $16::timestamptz
     )`,
    [
      String(row._id).toLowerCase(),
      row.offer_id !== undefined ? Number(row.offer_id) : null,
      typeof row.offer_name === 'string' ? row.offer_name : null,
      brandId,
      disabled,
      disabledText,
      typeof row.status === 'string' ? row.status : null,
      row.countries_iso !== undefined
        ? JSON.stringify(row.countries_iso)
        : null,
      commissionStore,
      typeof row.tracking_link === 'string' ? row.tracking_link : null,
      typeof row.extra_store === 'boolean' ? row.extra_store : null,
      row.product_type !== undefined ? JSON.stringify(row.product_type) : null,
      row.datetime_created instanceof Date
        ? asIsoOrNull(row.datetime_created)
        : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      row.createdAt instanceof Date ? asIsoOrNull(row.createdAt) : null,
      row.updatedAt instanceof Date ? asIsoOrNull(row.updatedAt) : null,
    ],
  );
}

async function readStoredConfigs(pool: Pool, schema: string): Promise<Row[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, market, market_is_null, brands, brands_desktop, brands_mobile,
            extra, version, ${utcCol('created_at')}, ${utcCol('updated_at')}
     FROM "${schema}".top_brand_configs
     ORDER BY seq ASC`,
  );
  return result.rows.map((row) => {
    const out: Row = { _id: row.id };
    if (row.market_is_null === true) out.market = null;
    else if (row.market !== null) out.market = row.market;
    if (row.brands !== null) out.brands = row.brands;
    if (row.brands_desktop !== null) out.brandsDesktop = row.brands_desktop;
    if (row.brands_mobile !== null) out.brandsMobile = row.brands_mobile;
    if (row.created_at !== null)
      out.createdAt = new Date(String(row.created_at));
    if (row.updated_at !== null)
      out.updatedAt = new Date(String(row.updated_at));
    if (row.version !== null) out.__v = Number(row.version);
    if (
      row.extra !== null &&
      typeof row.extra === 'object' &&
      !Array.isArray(row.extra)
    ) {
      Object.assign(out, row.extra);
    }
    return out;
  });
}

async function readStoredOffers(pool: Pool, schema: string): Promise<Row[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, offer_id, offer_name, brand_id, disabled, disabled_text, status,
            countries_iso, commission_store, tracking_link, extra_store,
            product_type, ${utcCol('datetime_created')}, extra,
            ${utcCol('created_at')}, ${utcCol('updated_at')}
     FROM "${schema}".offers
     ORDER BY seq ASC NULLS LAST, id ASC`,
  );
  return result.rows.map((row) => {
    const out: Row = { _id: row.id };
    if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
    if (row.offer_name !== null) out.offer_name = row.offer_name;
    if (row.brand_id !== null) out.brand_id = row.brand_id;
    if (row.disabled !== null) out.disabled = row.disabled;
    else if (row.disabled_text !== null) out.disabled = row.disabled_text;
    if (row.status !== null) out.status = row.status;
    if (row.countries_iso !== null) out.countries_iso = row.countries_iso;
    if (row.commission_store !== null)
      out.commission_store = Number(row.commission_store);
    if (row.tracking_link !== null) out.tracking_link = row.tracking_link;
    if (row.extra_store !== null) out.extra_store = row.extra_store;
    if (row.product_type !== null) out.product_type = row.product_type;
    if (row.datetime_created !== null)
      out.datetime_created = new Date(String(row.datetime_created));
    if (row.created_at !== null)
      out.createdAt = new Date(String(row.created_at));
    if (row.updated_at !== null)
      out.updatedAt = new Date(String(row.updated_at));
    if (
      row.extra !== null &&
      typeof row.extra === 'object' &&
      !Array.isArray(row.extra)
    ) {
      for (const [k, v] of Object.entries(
        row.extra as Record<string, unknown>,
      )) {
        if (k === 'brand_id_is_null' && v === true) {
          out.brand_id = null;
        } else {
          out[k] = v;
        }
      }
    }
    return out;
  });
}

async function readStoredBrands(pool: Pool, schema: string): Promise<Row[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, brand_name, brand_slug, logo, logo_asset, logo_circle,
            logo_circle_asset, banner, banner_asset, extra,
            ${utcCol('created_at')}, ${utcCol('updated_at')}
     FROM "${schema}".brands
     ORDER BY id ASC`,
  );
  return result.rows.map((row) => {
    const out: Row = { _id: row.id };
    if (row.brand_name !== null) out.brand_name = row.brand_name;
    if (row.brand_slug !== null) out.brand_slug = row.brand_slug;
    if (row.logo !== null) out.logo = row.logo;
    if (row.logo_asset !== null) out.logo_asset = row.logo_asset;
    if (row.logo_circle !== null) out.logo_circle = row.logo_circle;
    if (row.logo_circle_asset !== null)
      out.logo_circle_asset = row.logo_circle_asset;
    if (row.banner !== null) out.banner = row.banner;
    if (row.banner_asset !== null) out.banner_asset = row.banner_asset;
    if (row.created_at !== null)
      out.createdAt = new Date(String(row.created_at));
    if (row.updated_at !== null)
      out.updatedAt = new Date(String(row.updated_at));
    if (
      row.extra !== null &&
      typeof row.extra === 'object' &&
      !Array.isArray(row.extra)
    ) {
      Object.assign(out, row.extra);
    }
    return out;
  });
}

describePostgres('PostgresAdminTopBrandsAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('topbrands');
    brokenSchema = await server.createSchema('topbrandsbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".top_brand_configs AS
         SELECT ''::text AS id, ''::text AS market, false AS market_is_null,
                NULL::jsonb AS brands, NULL::jsonb AS brands_desktop,
                NULL::jsonb AS brands_mobile, NULL::jsonb AS extra,
                0::integer AS version, 0::bigint AS seq,
                now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".brands AS
         SELECT ''::text AS id, ''::text AS brand_name, ''::text AS logo,
                NULL::jsonb AS logo_asset, ''::text AS logo_circle,
                NULL::jsonb AS logo_circle_asset, ''::text AS banner,
                NULL::jsonb AS banner_asset, NULL::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
         SELECT ''::text AS id, ''::text AS offer_name, ''::text AS brand_id,
                false AS extra_store, NULL::jsonb AS extra, 0::bigint AS seq,
                now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeBrokenPort = (): PostgresAdminTopBrandsAdapter => {
    const wrapUnavailable = (cause: unknown): Error =>
      Object.assign(new Error('database unavailable'), { cause });
    const wrappedPool: PgPoolConnection = {
      query: (async (text: string, values?: readonly unknown[]) => {
        try {
          return await pool.query(text, values as unknown[]);
        } catch (error) {
          throw wrapUnavailable(error);
        }
      }) as Pool['query'],
      connect: (async () => {
        const client = await pool.connect();
        return {
          query: (async (text: string, values?: readonly unknown[]) => {
            try {
              return await client.query(text, values as unknown[]);
            } catch (error) {
              throw wrapUnavailable(error);
            }
          }) as Pool['query'],
          release: (err?: Error | boolean) => client.release(err),
        };
      }) as Pool['connect'],
    };
    return new PostgresAdminTopBrandsAdapter(wrappedPool, brokenSchema);
  };

  describeAdminTopBrandsPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminTopBrandsAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".top_brand_configs, "${schema}".offers, "${schema}".brands`,
      );
    },
    store: async (kind: TopBrandStore, ...rows: Row[]) => {
      for (const row of rows) {
        if (kind === 'configs') await seedConfig(pool, schema, row);
        else if (kind === 'offers') await seedOffer(pool, schema, row);
        else await seedBrand(pool, schema, row);
      }
    },
    stored: async (kind: TopBrandStore) => {
      if (kind === 'configs') return readStoredConfigs(pool, schema);
      if (kind === 'offers') return readStoredOffers(pool, schema);
      return readStoredBrands(pool, schema);
    },
    brokenPort: makeBrokenPort,
  }));

  it('preserves UTC timestamps under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminTopBrandsAdapter(tzPool, schema);
    await pool.query(`TRUNCATE "${schema}".top_brand_configs`);

    await tzAdapter.writeTopBrandLists(
      { by: 'market', market: 'TH' },
      [{ offerId: '6427e2000000000000000001', cashback: '5%' }],
      [],
    );
    const read = await tzAdapter.topBrandConfig({ by: 'market', market: 'TH' });
    const [storedRow] = await readStoredConfigs(pool, schema);
    if (!read) throw new Error('expected topBrandConfig row');
    expect(read.createdAt).toBeInstanceOf(Date);
    expect((read.createdAt as Date).toISOString()).toBe(
      (storedRow.createdAt as Date).toISOString(),
    );
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminTopBrandsAdapter({} as PgPoolConnection, 'Bad-Schema'),
    ).toThrow(/schema/);
  });
});
