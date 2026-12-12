import { Types } from 'mongoose';

import { asIsoOrNull } from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { plainRows } from 'src/offer/offer-plain-rows';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeAdminDeepLinkListPortContract } from './admin-deep-link-list.port.contract';
import { PostgresAdminDeepLinkListAdapter } from './admin-deep-link-list.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-deep-link-list postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

function toHexId(val: unknown): string {
  return val instanceof Types.ObjectId ? val.toHexString() : String(val);
}

async function seedMember(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = toHexId(row._id).toLowerCase();
  const hasMarket = Object.prototype.hasOwnProperty.call(row, 'market');
  const market = hasMarket && row.market !== null ? String(row.market) : null;
  await pool.query(
    `INSERT INTO "${schema}".users (id, id_firebase, email, market)
     VALUES ($1, $2, $3, $4)`,
    [
      id,
      typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`,
      typeof row.email === 'string' ? row.email : null,
      market,
    ],
  );
}

async function seedOffer(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = toHexId(row._id).toLowerCase();
  const extra: Record<string, unknown> = {};
  if (
    Object.prototype.hasOwnProperty.call(row, 'source') &&
    row.source === null
  ) {
    extra._pg_source_is_null = true;
  }
  if (Object.prototype.hasOwnProperty.call(row, 'extra')) {
    extra._pg_extra_field = plainRows([row.extra])[0];
  }
  const terms =
    row.terms !== undefined
      ? JSON.stringify(plainRows(row.terms as unknown[]))
      : null;

  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, offer_name, source, brand_id, terms, extra
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [
      id,
      row.offer_id !== undefined ? Number(row.offer_id) : null,
      typeof row.offer_name === 'string' ? row.offer_name : null,
      typeof row.source === 'string' ? row.source : null,
      row.brand_id !== undefined ? toHexId(row.brand_id).toLowerCase() : null,
      terms,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

async function seedLink(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = toHexId(row._id).toLowerCase();
  const hasUserId = Object.prototype.hasOwnProperty.call(row, 'user_id');
  let userId: string | null = null;
  let userIdKind: string | null = null;
  if (hasUserId) {
    if (row.user_id instanceof Types.ObjectId) {
      userId = row.user_id.toHexString();
      userIdKind = 'objectid';
    } else if (typeof row.user_id === 'string') {
      userId = row.user_id;
      userIdKind = 'string';
    } else if (row.user_id === null) {
      userIdKind = 'null';
    }
  }

  const hasOfferId = Object.prototype.hasOwnProperty.call(row, 'offer_id');
  const offerId =
    hasOfferId && typeof row.offer_id === 'number' ? row.offer_id : null;
  const offerIdKind =
    hasOfferId && typeof row.offer_id === 'number' ? 'number' : null;

  await pool.query(
    `INSERT INTO "${schema}".deeplinks (
       id, user_id, user_id_kind, offer_id, offer_id_kind,
       merchant_id, source, source_kind, deeplink,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9,
       $10::timestamptz, $11::timestamptz
     )`,
    [
      id,
      userId,
      userIdKind,
      offerId,
      offerIdKind,
      row.merchant_id !== undefined ? Number(row.merchant_id) : null,
      typeof row.source === 'string' ? row.source : null,
      typeof row.source === 'string'
        ? 'string'
        : row.source === null
          ? 'null'
          : null,
      typeof row.deeplink === 'string' ? row.deeplink : null,
      asIsoOrNull(row.createdAt),
      asIsoOrNull(row.updatedAt),
    ],
  );
}

describePostgres('PostgresAdminDeepLinkListAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('deeplinks');
    brokenSchema = await server.createSchema('deeplinksbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(`DROP INDEX IF EXISTS "${schema}".source_1_offer_id_1`);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".deeplinks AS
         SELECT ''::text AS id, ''::text AS user_id, ''::text AS user_id_kind,
                0::bigint AS offer_id, ''::text AS offer_id_kind,
                0::bigint AS merchant_id,
                ''::text AS source, ''::text AS source_kind, ''::text AS deeplink,
                ''::text AS destination_url, ''::text AS destination_hash,
                NULL::timestamptz[] AS click_date, NULL::jsonb AS extra,
                0::bigint AS seq,
                now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
         SELECT ''::text AS id, 0::bigint AS offer_id, 0::bigint AS merchant_id,
                ''::text AS offer_name, ''::text AS description, ''::text AS preview_url,
                ARRAY[]::text[] AS merchant_domains, ''::text AS shop_now_url,
                false AS allows_deep_linking, 0 AS is_require_approval,
                ''::text AS currency, ''::text AS cap_currency, ''::text AS logo,
                NULL::jsonb AS logo_asset, ''::text AS lookup_value,
                0::numeric AS validation_terms, 0::numeric AS payment_terms,
                ''::text AS tracking_period_mode, ''::text AS tracking_mode,
                ''::text AS confirm_mode, 0::numeric AS tracking_days,
                0::numeric AS confirm_days, ''::text AS flow_type,
                ''::text AS tracking_subtitle, ''::text AS confirm_subtitle,
                false AS marketplace_store_offer, ''::text AS categories,
                ''::text AS categories_normalized, ''::text AS countries,
                NULL::jsonb AS countries_iso, NULL::jsonb AS commissions,
                NULL::jsonb AS special_commissions, ''::text AS tracking_link,
                0::bigint AS provider_offer_id, 0::bigint AS provider_merchant_id,
                ''::text AS source, ''::text AS status, ''::text AS brand_id,
                false AS disabled, 0::numeric AS commission_store, 0::numeric AS max_cap,
                false AS is_global, false AS is_platform, NULL::jsonb AS terms,
                NULL::jsonb AS extra, 0::bigint AS seq,
                now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".users AS
         SELECT ''::text AS id, ''::text AS email, ''::text AS market
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminDeepLinkListPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminDeepLinkListAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".deeplinks, "${schema}".offers, "${schema}".users CASCADE`,
      );
    },
    insert: async ({ members = [], offers = [], links = [] }) => {
      for (const m of members) await seedMember(pool, schema, m);
      for (const o of offers) await seedOffer(pool, schema, o);
      for (const l of links) await seedLink(pool, schema, l);
    },
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () => new PostgresAdminDeepLinkListAdapter(pool, brokenSchema),
    isStoreDownError: (error) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
  }));

  it('preserves UTC timestamps under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminDeepLinkListAdapter(tzPool, schema);
    await pool.query(
      `TRUNCATE "${schema}".deeplinks, "${schema}".offers, "${schema}".users CASCADE`,
    );
    const createdAt = new Date('2026-11-01T05:00:00.000Z');
    await seedMember(pool, schema, {
      _id: '000000000000000000000001',
      email: 'tz@example.invalid',
      market: 'TH',
    });
    await seedOffer(pool, schema, {
      _id: '000000000000000000000002',
      offer_id: 5001,
      source: 'involve',
      offer_name: 'TZ Offer',
    });
    await seedLink(pool, schema, {
      _id: '000000000000000000000003',
      user_id: new Types.ObjectId('000000000000000000000001'),
      offer_id: 5001,
      source: 'involve',
      merchant_id: 9001,
      deeplink: 'https://example.invalid/tz',
      createdAt,
      updatedAt: createdAt,
    });
    const [row] = await tzAdapter.listDeepLinks('all');
    expect((row.createdAt as Date).toISOString()).toBe(createdAt.toISOString());
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminDeepLinkListAdapter(
          {} as PgPoolConnection,
          'Bad-Schema',
        ),
    ).toThrow(/schema/);
  });
});
