import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresInvolveXtraAdapter } from './involve-xtra.postgres.adapter';
import {
  describeInvolveXtraPortContract,
  type InvolveXtraContractHarness,
} from './involve-xtra.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-xtra postgres spec] skipped: ${skipReason}`);
}

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const ZONE = 'America/New_York';

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

function hexId(value: unknown): string {
  if (typeof value === 'string') return value.toLowerCase();
  if (
    value !== null &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString(): string }).toHexString().toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

async function seedShopRow(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = hexId(doc._id);
  const shopId =
    doc.shopId === undefined || doc.shopId === null
      ? { value: null, kind: null }
      : typeof doc.shopId === 'number'
        ? { value: String(doc.shopId), kind: 'number' }
        : { value: String(doc.shopId), kind: 'string' };
  const offerId =
    doc.offerId === undefined
      ? { value: null, kind: null }
      : doc.offerId === null
        ? { value: null, kind: 'null' }
        : { value: hexId(doc.offerId), kind: 'objectid' };
  const cashbackRate =
    doc.cashbackRate === undefined || doc.cashbackRate === null
      ? { numeric: null, text: null, kind: null }
      : typeof doc.cashbackRate === 'number'
        ? { numeric: String(doc.cashbackRate), text: null, kind: 'number' }
        : { numeric: null, text: String(doc.cashbackRate), kind: 'string' };
  const periodEnd =
    doc.periodEnd === undefined
      ? { value: null, kind: null }
      : doc.periodEnd === null
        ? { value: null, kind: 'null' }
        : { value: (doc.periodEnd as Date).toISOString(), kind: 'instant' };
  const categoryKey =
    doc.categoryKey === undefined
      ? { value: null, kind: null }
      : doc.categoryKey === null
        ? { value: null, kind: 'null' }
        : { value: String(doc.categoryKey), kind: 'string' };
  const syncedAt =
    doc.syncedAt === undefined
      ? { value: null, kind: null }
      : doc.syncedAt === null
        ? { value: null, kind: 'null' }
        : { value: (doc.syncedAt as Date).toISOString(), kind: 'instant' };
  const active =
    doc.active === undefined || doc.active === null
      ? { bool: null, text: null, kind: null }
      : typeof doc.active === 'boolean'
        ? { bool: doc.active, text: null, kind: 'bool' }
        : { bool: null, text: String(doc.active), kind: 'string' };

  await pool.query(
    `INSERT INTO "${schema}".involve_shops (
       id, source, shop_id, shop_id_kind, marketplace, shop_name, shop_type,
       shop_link, shop_image, shop_banner, parent_offer_name,
       offer_id, offer_id_kind, country,
       cashback_rate, cashback_rate_text, cashback_rate_kind,
       commission_rate_raw, period_start, period_end, period_end_kind,
       tracking_link, category_key, category_key_kind, source_hash,
       synced_at, synced_at_kind, active, active_text, active_kind,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7,
       $8, $9, $10::text[], $11,
       $12, $13, $14,
       $15::numeric, $16, $17,
       $18, $19::timestamptz, $20::timestamptz, $21,
       $22, $23, $24, $25,
       $26::timestamptz, $27, $28, $29, $30,
       $31::timestamptz, $32::timestamptz
     )`,
    [
      id,
      doc.source ?? null,
      shopId.value,
      shopId.kind,
      doc.marketplace ?? null,
      doc.shopName ?? null,
      doc.shopType ?? null,
      doc.shopLink ?? null,
      doc.shopImage ?? null,
      doc.shopBanner ?? null,
      doc.parentOfferName ?? null,
      offerId.value,
      offerId.kind,
      doc.country ?? null,
      cashbackRate.numeric,
      cashbackRate.text,
      cashbackRate.kind,
      doc.commissionRateRaw ?? null,
      doc.periodStart instanceof Date ? doc.periodStart.toISOString() : null,
      periodEnd.value,
      periodEnd.kind,
      doc.trackingLink ?? null,
      categoryKey.value,
      categoryKey.kind,
      doc.sourceHash ?? null,
      syncedAt.value,
      syncedAt.kind,
      active.bool,
      active.text,
      active.kind,
      doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
      doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null,
    ],
  );
}

async function seedCampaignRow(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = hexId(doc._id);
  const dateStart =
    doc.dateStart === undefined
      ? { value: null, kind: null }
      : doc.dateStart === null
        ? { value: null, kind: 'null' }
        : { value: (doc.dateStart as Date).toISOString(), kind: 'instant' };
  const dateEnd =
    doc.dateEnd === undefined
      ? { value: null, kind: null }
      : doc.dateEnd === null
        ? { value: null, kind: 'null' }
        : { value: (doc.dateEnd as Date).toISOString(), kind: 'instant' };
  const categoryKey =
    doc.categoryKey === undefined
      ? { value: null, kind: null }
      : doc.categoryKey === null
        ? { value: null, kind: 'null' }
        : { value: String(doc.categoryKey), kind: 'string' };
  const offerId =
    doc.offerId === undefined
      ? { value: null, kind: null }
      : doc.offerId === null
        ? { value: null, kind: 'null' }
        : { value: hexId(doc.offerId), kind: 'objectid' };

  await pool.query(
    `INSERT INTO "${schema}".involve_campaigns (
       id, source, campaign_banner_id, offer_id_numeric, merchant_id,
       offer_name, campaign_name, description, voucher_code,
       date_start, date_start_kind, date_end, date_end_kind,
       banner_image_url, tracking_link, category_key, category_key_kind,
       with_banner, offer_id, offer_id_kind, country, source_hash,
       synced_at, active, created_at, updated_at
     ) VALUES (
       $1, $2, $3::bigint, $4::bigint, $5::bigint,
       $6, $7, $8, $9,
       $10::timestamptz, $11, $12::timestamptz, $13,
       $14, $15, $16, $17,
       $18, $19, $20, $21, $22,
       $23::timestamptz, $24, $25::timestamptz, $26::timestamptz
     )`,
    [
      id,
      doc.source ?? null,
      doc.campaignBannerId ?? null,
      doc.offerIdNumeric ?? null,
      doc.merchantId ?? null,
      doc.offerName ?? null,
      doc.campaignName ?? null,
      doc.description ?? null,
      doc.voucherCode ?? null,
      dateStart.value,
      dateStart.kind,
      dateEnd.value,
      dateEnd.kind,
      doc.bannerImageUrl ?? null,
      doc.trackingLink ?? null,
      categoryKey.value,
      categoryKey.kind,
      doc.withBanner ?? null,
      offerId.value,
      offerId.kind,
      doc.country ?? null,
      doc.sourceHash ?? null,
      doc.syncedAt instanceof Date ? doc.syncedAt.toISOString() : null,
      doc.active ?? null,
      doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
      doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null,
    ],
  );
}

let nextSeedOfferId = 900_000;

async function seedOfferRow(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const offerId =
    typeof doc.offer_id === 'number' ? doc.offer_id : (nextSeedOfferId += 1);
  await pool.query(
    `INSERT INTO "${schema}".offers (id, source, offer_id, offer_name, offer_name_display, countries)
     VALUES ($1, $2, $3::bigint, $4, $5, $6)`,
    [
      hexId(doc._id),
      doc.source ?? 'involve',
      offerId,
      doc.offer_name ?? null,
      doc.offer_name_display ?? null,
      doc.countries ?? null,
    ],
  );
}

async function seedFeeRow(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = hexId(doc._id);
  const hasSystem = Object.prototype.hasOwnProperty.call(doc, 'system');
  let system: string | null = null;
  let systemStored: boolean | null = null;
  let systemKind: string | null = null;
  let systemRaw: string | null = null;
  if (hasSystem && doc.system !== undefined) {
    systemStored = true;
    if (doc.system === null) {
      systemKind = 'null';
    } else if (typeof doc.system === 'number') {
      system = String(doc.system);
      systemKind = 'number';
    } else {
      systemRaw = String(doc.system);
      systemKind = 'text';
    }
  }
  const hasStore = Object.prototype.hasOwnProperty.call(doc, 'store');
  const store =
    hasStore && typeof doc.store === 'number' ? String(doc.store) : null;
  const storeKind = hasStore && typeof doc.store === 'number' ? 'number' : null;

  await pool.query(
    `INSERT INTO "${schema}".fee_rates (
       id, system, system_stored, system_kind, system_raw, store, store_kind
     ) VALUES ($1, $2::numeric, $3, $4, $5, $6::numeric, $7)`,
    [id, system, systemStored, systemKind, systemRaw, store, storeKind],
  );
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): InvolveXtraContractHarness {
  const adapter = () => new PostgresInvolveXtraAdapter(pool, schema);
  return {
    port: adapter,
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".involve_shops, "${schema}".involve_campaigns, "${schema}".offers, "${schema}".fee_rates RESTART IDENTITY`,
      );
    },
    seedShop: (doc) => seedShopRow(pool, schema, doc),
    seedCampaign: (doc) => seedCampaignRow(pool, schema, doc),
    seedOffer: (doc) => seedOfferRow(pool, schema, doc),
    seedFee: (doc) => seedFeeRow(pool, schema, doc),
    shops: () => adapter().findShopsUnpaged({}, ''),
    campaigns: async () => {
      const res = await pool.query<{
        id: string;
        source: string | null;
        campaign_banner_id: string | null;
        campaign_name: string | null;
        country: string | null;
        active: boolean | null;
        synced_at: string | null;
        date_end: string | null;
        date_end_kind: string | null;
      }>(
        `SELECT id, source, campaign_banner_id::text AS campaign_banner_id,
                campaign_name, country, active,
                to_char(synced_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS synced_at,
                to_char(date_end AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS date_end,
                date_end_kind
         FROM "${schema}".involve_campaigns
         ORDER BY id ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.source !== null) out.source = row.source;
        if (row.campaign_banner_id !== null) {
          out.campaignBannerId = Number(row.campaign_banner_id);
        }
        if (row.campaign_name !== null) out.campaignName = row.campaign_name;
        if (row.country !== null) out.country = row.country;
        if (row.active !== null) out.active = row.active;
        if (row.synced_at !== null) out.syncedAt = new Date(row.synced_at);
        if (row.date_end_kind === 'null') out.dateEnd = null;
        else if (row.date_end_kind === 'instant' && row.date_end !== null) {
          out.dateEnd = new Date(row.date_end);
        }
        return out;
      });
    },
    offers: async () => {
      const res = await pool.query<{ id: string; offer_name: string | null }>(
        `SELECT id, offer_name FROM "${schema}".offers ORDER BY id ASC`,
      );
      return res.rows.map((row) => ({
        _id: row.id,
        ...(row.offer_name !== null ? { offer_name: row.offer_name } : {}),
      }));
    },
    broken: () => new PostgresInvolveXtraAdapter(pool, brokenSchema),
    absentFeePort: () =>
      new PostgresInvolveXtraAdapter(pool, schema, { hasFeeRates: false }),
  };
}

async function createBrokenViews(pool: Pool, brokenSchema: string) {
  await pool.query(
    `CREATE VIEW "${brokenSchema}".fee_rates AS
     SELECT 1::bigint AS row_id,
            'x'::text AS id,
            1::numeric AS system,
            'number'::text AS system_kind,
            NULL::text AS system_raw
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".offers AS
     SELECT 'x'::text AS id,
            'x'::text AS offer_name,
            'x'::text AS offer_name_display,
            'x'::text AS countries
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".involve_shops AS
     SELECT 'x'::text AS id,
            'x'::text AS source,
            'x'::text AS shop_id,
            'string'::text AS shop_id_kind,
            'x'::text AS marketplace,
            'x'::text AS shop_name,
            'mall'::text AS shop_type,
            'x'::text AS shop_link,
            'x'::text AS shop_image,
            ARRAY['x']::text[] AS shop_banner,
            'x'::text AS parent_offer_name,
            'x'::text AS offer_id,
            'objectid'::text AS offer_id_kind,
            'x'::text AS country,
            1::numeric AS cashback_rate,
            NULL::text AS cashback_rate_text,
            'number'::text AS cashback_rate_kind,
            'x'::text AS commission_rate_raw,
            now() AS period_start,
            now() AS period_end,
            'instant'::text AS period_end_kind,
            'x'::text AS tracking_link,
            'x'::text AS category_key,
            'string'::text AS category_key_kind,
            'x'::text AS source_hash,
            now() AS synced_at,
            'instant'::text AS synced_at_kind,
            true AS active,
            NULL::text AS active_text,
            'bool'::text AS active_kind,
            now() AS created_at,
            now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".involve_campaigns AS
     SELECT 'x'::text AS id,
            'x'::text AS source,
            1::bigint AS campaign_banner_id,
            1::bigint AS offer_id_numeric,
            1::bigint AS merchant_id,
            'x'::text AS offer_name,
            'x'::text AS campaign_name,
            'x'::text AS description,
            'x'::text AS voucher_code,
            now() AS date_start,
            'instant'::text AS date_start_kind,
            now() AS date_end,
            'instant'::text AS date_end_kind,
            'x'::text AS banner_image_url,
            'x'::text AS tracking_link,
            'x'::text AS category_key,
            'string'::text AS category_key_kind,
            true AS with_banner,
            'x'::text AS offer_id,
            'objectid'::text AS offer_id_kind,
            'x'::text AS country,
            'x'::text AS source_hash,
            now() AS synced_at,
            true AS active,
            now() AS created_at,
            now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
}

describePostgres('PostgresInvolveXtraAdapter on PostgreSQL (#6398)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeInvolveXtraPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(() => new PostgresInvolveXtraAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeInvolveXtraPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
