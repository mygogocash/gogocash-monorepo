import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeFlashSalePortContract,
  type FlashSaleContractHarness,
} from './flash-sale.port.contract';
import { PostgresFlashSaleAdapter } from './flash-sale.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[flash-sale postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): FlashSaleContractHarness {
  return {
    port: () => new PostgresFlashSaleAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".flash_sale_campaigns,
                  "${schema}".flash_sale_market_locks,
                  "${schema}".coupons,
                  "${schema}".offers,
                  "${schema}".brands RESTART IDENTITY`,
      );
    },
    seedCampaign: async (doc) => {
      const hasAppearance = Object.prototype.hasOwnProperty.call(
        doc,
        'appearance',
      );
      await pool.query(
        `INSERT INTO "${schema}".flash_sale_campaigns (
           id, market, title, subtitle, starts_at, ends_at, enabled,
           items, appearance, created_by, updated_by, created_at, updated_at, version
         ) VALUES (
           $1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7,
           $8::jsonb, $9::jsonb, $10, $11, $12::timestamptz, $13::timestamptz, $14
         )`,
        [
          String(doc._id).toLowerCase(),
          doc.market ?? null,
          doc.title,
          doc.subtitle ?? null,
          doc.starts_at instanceof Date
            ? doc.starts_at.toISOString()
            : (doc.starts_at ?? null),
          doc.ends_at instanceof Date ? doc.ends_at.toISOString() : doc.ends_at,
          doc.enabled,
          doc.items === undefined ? null : JSON.stringify(doc.items),
          hasAppearance ? JSON.stringify(doc.appearance) : null,
          doc.created_by,
          doc.updated_by,
          doc.createdAt instanceof Date
            ? doc.createdAt.toISOString()
            : (doc.createdAt ?? null),
          doc.updatedAt instanceof Date
            ? doc.updatedAt.toISOString()
            : (doc.updatedAt ?? null),
          typeof doc.__v === 'number' ? doc.__v : null,
        ],
      );
    },
    seedCoupon: async (doc) => {
      const hasOfferId = Object.prototype.hasOwnProperty.call(doc, 'offer_id');
      const hasArchivedAt = Object.prototype.hasOwnProperty.call(
        doc,
        'archived_at',
      );
      await pool.query(
        `INSERT INTO "${schema}".coupons (
           id, name, code, offer_id, offer_id_present,
           discount, discount_type, discount_currency,
           start_date, end_date, start_time, end_time,
           quantity, quantity_used, unlimited_amount_enabled, disabled,
           archived_at, archived_at_present
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6::numeric, $7, $8,
           $9, $10, $11, $12,
           $13::numeric, $14, $15, $16,
           $17::timestamptz, $18
         )`,
        [
          String(doc._id).toLowerCase(),
          doc.name ?? null,
          doc.code ?? null,
          typeof doc.offer_id === 'string' ? doc.offer_id.toLowerCase() : null,
          hasOfferId,
          doc.discount !== undefined && doc.discount !== null
            ? String(doc.discount)
            : null,
          doc.discount_type ?? null,
          doc.discount_currency ?? null,
          doc.start_date ?? null,
          doc.end_date ?? null,
          doc.start_time ?? null,
          doc.end_time ?? null,
          doc.quantity !== undefined && doc.quantity !== null
            ? String(doc.quantity)
            : null,
          typeof doc.quantity_used === 'number' ? doc.quantity_used : null,
          typeof doc.unlimited_amount_enabled === 'boolean'
            ? doc.unlimited_amount_enabled
            : null,
          typeof doc.disabled === 'boolean' ? doc.disabled : null,
          doc.archived_at instanceof Date
            ? doc.archived_at.toISOString()
            : (doc.archived_at ?? null),
          hasArchivedAt,
        ],
      );
    },
    seedOffer: async (doc) => {
      // 0033_offers.sql types offer_id and merchant_id as bigint; a non-number
      // legacy string in the shared contract ('11') cannot be stored as text
      // and maps to SQL NULL, which the positive-bigint gate still drops.
      const offerId = typeof doc.offer_id === 'number' ? doc.offer_id : null;
      const merchantId =
        typeof doc.merchant_id === 'number' ? doc.merchant_id : null;
      await pool.query(
        `INSERT INTO "${schema}".offers (
           id, brand_id, source, offer_id, merchant_id,
           disabled, status, partner_availability, cashback_allowed,
           is_global, countries_iso, offer_name, offer_name_display,
           commission_store, product_type
         ) VALUES (
           $1, $2, $3, $4::bigint, $5::bigint,
           $6, $7, $8, $9,
           $10, $11::jsonb, $12, $13,
           $14::numeric, $15::jsonb
         )`,
        [
          String(doc._id).toLowerCase(),
          typeof doc.brand_id === 'string' ? doc.brand_id.toLowerCase() : null,
          doc.source ?? null,
          offerId,
          merchantId,
          typeof doc.disabled === 'boolean' ? doc.disabled : null,
          doc.status ?? null,
          doc.partner_availability ?? null,
          typeof doc.cashback_allowed === 'boolean'
            ? doc.cashback_allowed
            : null,
          typeof doc.is_global === 'boolean' ? doc.is_global : null,
          doc.countries_iso !== undefined
            ? JSON.stringify(doc.countries_iso)
            : null,
          doc.offer_name ?? null,
          doc.offer_name_display ?? null,
          doc.commission_store !== undefined && doc.commission_store !== null
            ? String(doc.commission_store)
            : null,
          doc.product_type !== undefined
            ? JSON.stringify(doc.product_type)
            : null,
        ],
      );
    },
    seedBrand: async (doc) => {
      await pool.query(
        `INSERT INTO "${schema}".brands (id, brand_name, disabled)
         VALUES ($1, $2, $3)`,
        [
          String(doc._id).toLowerCase(),
          doc.brand_name ?? null,
          typeof doc.disabled === 'boolean' ? doc.disabled : null,
        ],
      );
    },
    campaigns: async () => {
      const result = await pool.query<{
        id: string;
        market: string | null;
        title: string;
        subtitle: string | null;
        starts_at: string | null;
        ends_at: string;
        enabled: boolean;
        items: unknown;
        appearance: unknown;
        appearance_stored: boolean;
        created_by: string;
        updated_by: string;
      }>(
        `SELECT id, market, title, subtitle,
                to_char(starts_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS starts_at,
                to_char(ends_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ends_at,
                enabled, items, appearance,
                appearance IS NOT NULL AS appearance_stored,
                created_by, updated_by
         FROM "${schema}".flash_sale_campaigns
         ORDER BY seq, id`,
      );
      return result.rows.map((row) => {
        const out: Record<string, unknown> = {
          _id: row.id,
          title: row.title,
          subtitle: row.subtitle,
          ends_at: new Date(row.ends_at),
          enabled: row.enabled,
          created_by: row.created_by,
          updated_by: row.updated_by,
        };
        if (row.market !== null) out.market = row.market;
        if (row.starts_at !== null) out.starts_at = new Date(row.starts_at);
        if (row.items !== null) out.items = row.items;
        if (row.appearance_stored) out.appearance = row.appearance;
        return out;
      });
    },
    locks: async () => {
      const result = await pool.query<{ id: string; rev: number }>(
        `SELECT id, rev FROM "${schema}".flash_sale_market_locks ORDER BY id`,
      );
      return result.rows.map((row) => ({ _id: row.id, rev: row.rev }));
    },
    broken: () => new PostgresFlashSaleAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresFlashSaleAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('flashsale');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".flash_sale_campaigns AS
       SELECT (1 / 0)::text AS id,
              0::bigint AS seq,
              (1 / 0)::text AS market,
              (1 / 0)::text AS title,
              (1 / 0)::text AS subtitle,
              now() AS starts_at,
              now() AS ends_at,
              false AS enabled,
              '[]'::jsonb AS items,
              NULL::jsonb AS appearance,
              ''::text AS created_by,
              ''::text AS updated_by,
              now() AS created_at,
              now() AS updated_at,
              0::integer AS version`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".flash_sale_market_locks AS
       SELECT (1 / 0)::text AS id, 0::double precision AS rev`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".coupons AS
       SELECT (1 / 0)::text AS id, ''::text AS name, ''::text AS offer_id,
              0::numeric AS discount, ''::text AS discount_type,
              ''::text AS discount_currency, ''::text AS start_date,
              ''::text AS end_date, ''::text AS start_time, ''::text AS end_time,
              0::numeric AS quantity, 0::integer AS quantity_used,
              false AS unlimited_amount_enabled, false AS disabled,
              false AS archived_at_present`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
       SELECT (1 / 0)::text AS id, ''::text AS brand_id, ''::text AS source,
              0::bigint AS offer_id, 0::bigint AS merchant_id,
              ''::text AS offer_name, ''::text AS offer_name_display,
              0::numeric AS commission_store, '[]'::jsonb AS product_type,
              ''::text AS logo, ''::text AS logo_desktop, ''::text AS logo_mobile,
              ''::text AS logo_circle, '{}'::jsonb AS logo_asset,
              ''::text AS banner, ''::text AS banner_mobile, '{}'::jsonb AS banner_asset,
              false AS disabled, 'approved'::text AS status,
              'available'::text AS partner_availability, true AS cashback_allowed,
              false AS is_global, '[]'::jsonb AS countries_iso`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".brands AS
       SELECT (1 / 0)::text AS id, ''::text AS brand_name, ''::text AS logo,
              '{}'::jsonb AS logo_asset, ''::text AS logo_circle,
              '{}'::jsonb AS logo_circle_asset, ''::text AS banner,
              '{}'::jsonb AS banner_asset, false AS disabled`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeFlashSalePortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(() => new PostgresFlashSaleAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  describe('PostgreSQL-specific checks', () => {
    const h = () => harness(pool, schema, brokenSchema);

    beforeEach(async () => {
      await h().reset();
    });

    it('keeps explicit JSON null appearance distinct from SQL NULL missing appearance', async () => {
      const txAdapter = new DirectPgTransactionAdapter(pool);
      const port = h().port();
      const baseDoc = {
        market: 'TH',
        title: 'Appearance check',
        subtitle: null,
        starts_at: new Date('2026-11-15T04:00:00.000Z'),
        ends_at: new Date('2026-11-15T07:00:00.000Z'),
        enabled: true,
        items: [
          { kind: 'offer', ref_id: '64b0000000000000000000aa', position: 0 },
        ],
        created_by: 'admin-1',
        updated_by: 'admin-1',
      };
      const withoutAppearance = await txAdapter.run((tx) =>
        port.insertCampaign(baseDoc, tx),
      );
      expect(
        Object.prototype.hasOwnProperty.call(withoutAppearance, 'appearance'),
      ).toBe(false);

      const withNullAppearance = await txAdapter.run((tx) =>
        port.insertCampaign(
          {
            ...baseDoc,
            market: 'VN',
            appearance: null,
          },
          tx,
        ),
      );
      expect(
        Object.prototype.hasOwnProperty.call(withNullAppearance, 'appearance'),
      ).toBe(true);
      expect(withNullAppearance.appearance).toBeNull();
    });

    it('drops offers with NULL or zero offer_id and refuses non-numeric offer_id at DDL', async () => {
      await h().seedOffer({
        _id: '64b000000000000000000001',
        source: 'involve',
        offer_id: 1,
        merchant_id: 22,
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        is_global: false,
        countries_iso: ['TH'],
        offer_name: 'Valid',
      });
      await h().seedOffer({
        _id: '64b000000000000000000002',
        source: 'involve',
        offer_id: null,
        merchant_id: 22,
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        is_global: false,
        countries_iso: ['TH'],
        offer_name: 'Null offer_id',
      });
      await h().seedOffer({
        _id: '64b000000000000000000003',
        source: 'involve',
        offer_id: 0,
        merchant_id: 22,
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        is_global: false,
        countries_iso: ['TH'],
        offer_name: 'Zero offer_id',
      });

      const found = await h()
        .port()
        .findPublicOffers(
          [
            '64b000000000000000000001',
            '64b000000000000000000002',
            '64b000000000000000000003',
          ],
          'TH',
        );
      expect(found.map((r) => r._id)).toEqual(['64b000000000000000000001']);

      const err = await pool
        .query(
          `INSERT INTO "${schema}".offers (id, offer_id) VALUES ($1, $2)`,
          ['64b000000000000000000004', 'not-a-number'],
        )
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(sqlStateOf(err)).toBe('22P02');
    });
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

    describeFlashSalePortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
