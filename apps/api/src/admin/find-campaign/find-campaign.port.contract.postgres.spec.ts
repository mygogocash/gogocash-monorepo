import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { plainRows } from 'src/offer/offer-plain-rows';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeFindCampaignPortContract } from './find-campaign.port.contract';
import { PostgresFindCampaignAdapter } from './find-campaign.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[find-campaign postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

function toHexId(value: unknown): string {
  return value instanceof Types.ObjectId ? value.toHexString() : String(value);
}

async function seedOffer(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = toHexId(row._id).toLowerCase();
  const extra: Record<string, unknown> = {};
  const nullFields: string[] = [];

  if (
    Object.prototype.hasOwnProperty.call(row, 'source') &&
    row.source === null
  ) {
    extra._pg_source_is_null = true;
  }
  if (
    Object.prototype.hasOwnProperty.call(row, 'tracking_link') &&
    typeof row.tracking_link !== 'string'
  ) {
    if (row.tracking_link === null) nullFields.push('tracking_link');
    else extra._pg_tracking_link_raw = plainRows([row.tracking_link])[0];
  }
  for (const field of [
    'brand_id',
    'offer_name_display',
    'countries',
    'countries_iso',
    'is_global',
    'partner_display_name',
    'commissions',
    'tracking_days',
    'confirm_days',
    'validation_terms',
    'payment_terms',
    'partner_description',
    'description',
    'commission_tracking',
    'max_cap',
    'currency',
    'categories',
  ]) {
    if (
      Object.prototype.hasOwnProperty.call(row, field) &&
      row[field] === null
    ) {
      nullFields.push(field);
    }
  }
  if (nullFields.length > 0) extra._pg_null_fields = nullFields;

  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, merchant_id, offer_name, partner_display_name,
       commissions, countries, tracking_days, confirm_days,
       validation_terms, payment_terms, partner_description, description,
       source, status, tracking_link, commission_tracking, max_cap,
       currency, categories, brand_id, offer_name_display,
       countries_iso, is_global, merchant_domains, app_deeplink,
       extra
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::jsonb, $7, $8, $9,
       $10, $11, $12, $13,
       $14, $15, $16, $17, $18,
       $19, $20, $21, $22,
       $23::jsonb, $24, $25::text[], $26,
       $27::jsonb
     )`,
    [
      id,
      typeof row.offer_id === 'number' ? row.offer_id : null,
      typeof row.merchant_id === 'number' ? row.merchant_id : null,
      typeof row.offer_name === 'string' ? row.offer_name : null,
      typeof row.partner_display_name === 'string'
        ? row.partner_display_name
        : null,
      Array.isArray(row.commissions)
        ? JSON.stringify(plainRows(row.commissions))
        : null,
      typeof row.countries === 'string' ? row.countries : null,
      typeof row.tracking_days === 'number' ? String(row.tracking_days) : null,
      typeof row.confirm_days === 'number' ? String(row.confirm_days) : null,
      typeof row.validation_terms === 'number'
        ? String(row.validation_terms)
        : null,
      typeof row.payment_terms === 'number' ? String(row.payment_terms) : null,
      typeof row.partner_description === 'string'
        ? row.partner_description
        : null,
      typeof row.description === 'string' ? row.description : null,
      typeof row.source === 'string' ? row.source : null,
      typeof row.status === 'string' ? row.status : null,
      typeof row.tracking_link === 'string' ? row.tracking_link : null,
      typeof row.commission_tracking === 'string'
        ? row.commission_tracking
        : null,
      typeof row.max_cap === 'number' ? String(row.max_cap) : null,
      typeof row.currency === 'string' ? row.currency : null,
      typeof row.categories === 'string' ? row.categories : null,
      row.brand_id !== undefined && row.brand_id !== null
        ? toHexId(row.brand_id).toLowerCase()
        : null,
      typeof row.offer_name_display === 'string'
        ? row.offer_name_display
        : null,
      row.countries_iso !== undefined && row.countries_iso !== null
        ? JSON.stringify(plainRows([row.countries_iso])[0])
        : null,
      typeof row.is_global === 'boolean' ? row.is_global : null,
      Array.isArray(row.merchant_domains)
        ? row.merchant_domains.map(String)
        : null,
      typeof row.app_deeplink === 'string' ? row.app_deeplink : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

async function seedBrand(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = toHexId(row._id).toLowerCase();
  const extra: Record<string, unknown> = {};
  if (typeof row._id === 'string') {
    extra._pg_id_kind = 'string';
  }
  const nullFields: string[] = [];
  for (const field of ['brand_name', 'disabled', 'switched_off']) {
    if (
      Object.prototype.hasOwnProperty.call(row, field) &&
      row[field] === null
    ) {
      nullFields.push(field);
    }
  }
  if (nullFields.length > 0) extra._pg_null_fields = nullFields;

  await pool.query(
    `INSERT INTO "${schema}".brands (
       id, brand_name, disabled, switched_off, logo, is_global, extra
     ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb)`,
    [
      id,
      typeof row.brand_name === 'string' ? row.brand_name : null,
      typeof row.disabled === 'boolean' ? row.disabled : null,
      row.switched_off !== undefined && row.switched_off !== null
        ? JSON.stringify(plainRows([row.switched_off])[0])
        : null,
      typeof row.logo === 'string' ? row.logo : null,
      typeof row.is_global === 'boolean' ? row.is_global : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

describePostgres('PostgresFindCampaignAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('findcampaign');
    brokenSchema = await server.createSchema('findcampaignbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
         SELECT ''::text AS id, 0::bigint AS offer_id, ''::text AS offer_name,
                ''::text AS partner_display_name, NULL::jsonb AS commissions,
                ''::text AS countries, 0::numeric AS tracking_days,
                0::numeric AS confirm_days, 0::numeric AS validation_terms,
                0::numeric AS payment_terms, ''::text AS partner_description,
                ''::text AS description, ''::text AS source,
                ''::text AS tracking_link, ''::text AS commission_tracking,
                0::numeric AS max_cap, ''::text AS currency, ''::text AS categories,
                ''::text AS brand_id, ''::text AS offer_name_display,
                NULL::jsonb AS countries_iso, false AS is_global,
                NULL::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".brands AS
         SELECT ''::text AS id, ''::text AS brand_name, false AS disabled,
                NULL::jsonb AS switched_off, NULL::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeFindCampaignPortContract('PostgreSQL', () => ({
    port: () => new PostgresFindCampaignAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".offers, "${schema}".brands CASCADE`,
      );
    },
    storeProgrammes: async (...rows) => {
      for (const row of rows) await seedOffer(pool, schema, row);
    },
    storeBrands: async (...rows) => {
      for (const row of rows) await seedBrand(pool, schema, row);
    },
    brokenPort: () => new PostgresFindCampaignAdapter(pool, brokenSchema),
  }));

  it('preserves UTC timestamps in brand switched_off under America/New_York TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresFindCampaignAdapter(tzPool, schema);
    await pool.query(`TRUNCATE "${schema}".offers, "${schema}".brands CASCADE`);
    const at = new Date('2026-11-01T05:00:00.000Z');
    const brandId = '640241040000000000000099';
    await seedBrand(pool, schema, {
      _id: new Types.ObjectId(brandId),
      brand_name: 'TZ Brand',
      disabled: true,
      switched_off: { at, by: 'tz-admin' },
    });
    const found = await tzAdapter.findBrand(brandId);
    if (!found) throw new Error('expected brand');
    expect(((found.switched_off as Row).at as Date).toISOString()).toBe(
      at.toISOString(),
    );
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresFindCampaignAdapter({} as PgPoolConnection, 'Bad-Schema'),
    ).toThrow(/schema/);
  });
});
