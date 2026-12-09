import { Types } from 'mongoose';

import { asIsoOrNull } from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { plainRows } from 'src/offer/offer-plain-rows';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  mapOfferRowToStored,
  OFFER_SELECT_SQL,
  type OfferSqlRow,
} from './admin-offer-postgres.helpers';
import {
  describeAdminOfferReviewPortContract,
  type OfferReviewStore,
} from './admin-offer-review.port.contract';
import { PostgresAdminOfferReviewAdapter } from './admin-offer-review.postgres.adapter';
import { hydratedRow } from './testing/fake-offer-review-models';
import { seedOfferRow, seedTermsRow } from './testing/offer-postgres-seed';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-offer-review postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

function toHexId(value: unknown): string {
  return value instanceof Types.ObjectId
    ? value.toHexString().toLowerCase()
    : String(value).toLowerCase();
}

async function seedFeeRow(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = toHexId(row._id);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (
      ![
        '_id',
        'system',
        'store',
        'withdraw_regions',
        'global_max_cap_mode',
        'global_max_cap_percent',
        'global_max_cap_amount',
        'global_max_cap_currency',
        'withdraw_processing_days_min',
        'withdraw_processing_days_max',
        'referral_bonus_percent',
        'createdAt',
        'updatedAt',
      ].includes(k)
    ) {
      extra[k] = plainRows([v])[0];
    }
  }
  const hasSystem = Object.prototype.hasOwnProperty.call(row, 'system');
  const systemKind = !hasSystem
    ? null
    : row.system === null
      ? 'null'
      : typeof row.system === 'number'
        ? 'number'
        : 'text';
  const hasStore = Object.prototype.hasOwnProperty.call(row, 'store');
  const storeKind = !hasStore
    ? null
    : row.store === null
      ? 'null'
      : typeof row.store === 'number'
        ? 'number'
        : 'text';

  await pool.query(
    `INSERT INTO "${schema}".fee_rates (
       id, system, system_stored, system_kind, system_raw,
       store, store_kind, store_raw,
       created_at, updated_at, extra
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz, $11::jsonb)`,
    [
      id,
      systemKind === 'number' ? String(row.system) : null,
      hasSystem ? true : null,
      systemKind,
      systemKind === 'text' ? String(row.system) : null,
      storeKind === 'number' ? String(row.store) : null,
      storeKind,
      storeKind === 'text' ? String(row.store) : null,
      asIsoOrNull(row.createdAt),
      asIsoOrNull(row.updatedAt),
      JSON.stringify(extra),
    ],
  );
}

async function seedShopRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id = toHexId(row._id);
  const hasShopId = Object.prototype.hasOwnProperty.call(row, 'shopId');
  const shopIdKind = !hasShopId
    ? null
    : typeof row.shopId === 'number'
      ? 'number'
      : 'string';

  const hasOfferId = Object.prototype.hasOwnProperty.call(row, 'offerId');
  const offerIdKind = !hasOfferId
    ? null
    : row.offerId === null
      ? 'null'
      : 'objectid';

  const hasCashback = Object.prototype.hasOwnProperty.call(row, 'cashbackRate');
  const cashbackKind = !hasCashback
    ? null
    : typeof row.cashbackRate === 'number'
      ? 'number'
      : 'string';

  const hasActive = Object.prototype.hasOwnProperty.call(row, 'active');
  const activeKind = !hasActive
    ? null
    : typeof row.active === 'boolean'
      ? 'bool'
      : 'string';

  await pool.query(
    `INSERT INTO "${schema}".involve_shops (
       id, source, shop_id, shop_id_kind, marketplace, shop_name,
       shop_link, tracking_link, country, offer_id, offer_id_kind,
       cashback_rate, cashback_rate_text, cashback_rate_kind,
       commission_rate_raw, active, active_text, active_kind,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11,
       $12, $13, $14,
       $15, $16, $17, $18,
       $19::timestamptz, $20::timestamptz
     )`,
    [
      id,
      typeof row.source === 'string' ? row.source : null,
      hasShopId && row.shopId !== null ? String(row.shopId) : null,
      shopIdKind,
      typeof row.marketplace === 'string' ? row.marketplace : null,
      typeof row.shopName === 'string' ? row.shopName : null,
      typeof row.shopLink === 'string' ? row.shopLink : null,
      typeof row.trackingLink === 'string' ? row.trackingLink : null,
      typeof row.country === 'string' ? row.country : null,
      offerIdKind === 'objectid' ? toHexId(row.offerId) : null,
      offerIdKind,
      cashbackKind === 'number' ? String(row.cashbackRate) : null,
      cashbackKind === 'string' ? String(row.cashbackRate) : null,
      cashbackKind,
      typeof row.commissionRateRaw === 'string' ? row.commissionRateRaw : null,
      activeKind === 'bool' ? Boolean(row.active) : null,
      activeKind === 'string' ? String(row.active) : null,
      activeKind,
      asIsoOrNull(row.createdAt),
      asIsoOrNull(row.updatedAt),
    ],
  );
}

describePostgres('PostgresAdminOfferReviewAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('offerreview');
    brokenSchema = await server.createSchema('offerreviewbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS SELECT * FROM "${schema}".offers WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".fee_rates AS SELECT * FROM "${schema}".fee_rates WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".involve_shops AS SELECT * FROM "${schema}".involve_shops WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".brand_terms_versions AS SELECT * FROM "${schema}".brand_terms_versions WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const resetAll = async () => {
    await pool.query(
      `TRUNCATE "${schema}".offers, "${schema}".fee_rates, "${schema}".involve_shops, "${schema}".brand_terms_versions CASCADE`,
    );
  };

  describeAdminOfferReviewPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminOfferReviewAdapter(pool, schema),
    reset: resetAll,
    store: async (kind: OfferReviewStore, ...rows) => {
      for (const row of rows) {
        if (kind === 'offers') await seedOfferRow(pool, schema, row);
        else if (kind === 'fees') await seedFeeRow(pool, schema, row);
        else if (kind === 'shops') await seedShopRow(pool, schema, row);
        else await seedTermsRow(pool, schema, row);
      }
    },
    stored: async (kind: OfferReviewStore) => {
      if (kind === 'offers') {
        const rows = await toPgPoolExecutor(pool).query<OfferSqlRow>(
          pgSql`SELECT ${OFFER_SELECT_SQL} FROM ${pgTable('offers', schema)} ORDER BY seq ASC NULLS LAST, id ASC`,
        );
        return rows.map((r) => mapOfferRowToStored(r));
      }
      throw new Error(`stored(${kind}) unexpected`);
    },
    asRead: (kind, row) =>
      plainRows([hydratedRow(kind, row)])[0] as Record<string, unknown>,
    brokenPort: () => new PostgresAdminOfferReviewAdapter(pool, brokenSchema),
  }));

  it('preserves UTC timestamps under America/New_York TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminOfferReviewAdapter(tzPool, schema);
    await resetAll();
    const reviewedAt = new Date('2026-11-15T05:11:00.000Z');
    const offerId = '6442a1000000000000000099';
    await seedOfferRow(pool, schema, {
      _id: new Types.ObjectId(offerId),
      offer_id: 7099,
      merchant_id: 7099,
      offer_name: 'TZ Offer',
      status: 'pending_review',
    });
    const approved = await tzAdapter.approveOffer(offerId, {
      reviewed_by: 'tz-admin',
      reviewed_at: reviewedAt,
    });
    if (!approved) throw new Error('expected approved offer');
    expect((approved.reviewed_at as Date).toISOString()).toBe(
      reviewedAt.toISOString(),
    );
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminOfferReviewAdapter(
          {} as PgPoolConnection,
          'Bad-Schema',
        ),
    ).toThrow(/schema/);
  });
});
