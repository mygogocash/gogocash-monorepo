import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferCouponReadPortContract,
  type OfferCouponReadContractHarness,
} from './offer-coupon-read.port.contract';
import { PostgresOfferCouponReadAdapter } from './offer-coupon-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-coupon-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const idAt = (n: number) => n.toString(16).padStart(24, '0');

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function asDecimalText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'string' && value.length > 0) return value;
  return null;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): OfferCouponReadContractHarness {
  const couponsTable = pgTable('coupons', schema);
  const offersTable = pgTable('offers', schema);
  const executor = toPgPoolExecutor(pool);

  return {
    port: () => new PostgresOfferCouponReadAdapter(pool, schema),
    brokenPort: () => new PostgresOfferCouponReadAdapter(pool, brokenSchema),
    idAt,
    reset: async () => {
      await executor.execute(
        pgSql`TRUNCATE TABLE ${couponsTable}, ${offersTable} RESTART IDENTITY`,
      );
    },
    insertOffers: async (rows: Row[]) => {
      for (const row of rows) {
        const id = String(row._id);
        // 0033_offers.sql indexes (source, offer_id) NULLS NOT DISTINCT; assign a
        // synthetic offer_id when omitted so contract fixtures without `source`
        // do not collide on (NULL, NULL).
        const offerId =
          typeof row.offer_id === 'number'
            ? row.offer_id
            : Number.parseInt(id.slice(-8), 16);
        await executor.execute(
          pgSql`
            INSERT INTO ${offersTable} (
              id, offer_id, offer_name, offer_name_display, tracking_link,
              logo_circle, brand_id, commissions, countries_iso, is_global
            ) VALUES (
              ${id},
              ${offerId},
              ${(row.offer_name as string | null | undefined) ?? null},
              ${(row.offer_name_display as string | null | undefined) ?? null},
              ${(row.tracking_link as string | null | undefined) ?? null},
              ${(row.logo_circle as string | null | undefined) ?? null},
              ${(row.brand_id as string | null | undefined) ?? null},
              ${row.commissions !== undefined ? JSON.stringify(row.commissions) : null}::jsonb,
              ${row.countries_iso !== undefined ? JSON.stringify(row.countries_iso) : null}::jsonb,
              ${typeof row.is_global === 'boolean' ? row.is_global : null}
            )
          `,
        );
      }
    },
    insertCoupons: async (rows: Row[]) => {
      for (const row of rows) {
        const offerIdPresent = Object.prototype.hasOwnProperty.call(
          row,
          'offer_id',
        );
        const archivedAtPresent = Object.prototype.hasOwnProperty.call(
          row,
          'archived_at',
        );
        await executor.execute(
          pgSql`
            INSERT INTO ${couponsTable} (
              id, name, description, code, code_enabled,
              offer_id, offer_id_present,
              start_date, end_date, start_time, end_time,
              eligibility, min_spend, min_spend_currency,
              max_cap, max_cap_enabled, max_cap_currency,
              discount, discount_type, discount_currency,
              quantity, unlimited_amount_enabled, one_time_use_enabled,
              usage_per_user, quantity_used, disabled,
              archived_at, archived_at_present,
              archived_by_admin_id, archived_by_admin_email,
              link, terms_and_conditions, created_at, updated_at
            ) VALUES (
              ${String(row._id)},
              ${(row.name as string | null | undefined) ?? null},
              ${(row.description as string | null | undefined) ?? null},
              ${(row.code as string | null | undefined) ?? null},
              ${typeof row.code_enabled === 'boolean' ? row.code_enabled : null},
              ${(row.offer_id as string | null | undefined) ?? null},
              ${offerIdPresent},
              ${(row.start_date as string | null | undefined) ?? null},
              ${(row.end_date as string | null | undefined) ?? null},
              ${(row.start_time as string | null | undefined) ?? null},
              ${(row.end_time as string | null | undefined) ?? null},
              ${(row.eligibility as string | null | undefined) ?? null},
              ${(row.min_spend as string | null | undefined) ?? null},
              ${(row.min_spend_currency as string | null | undefined) ?? null},
              ${asDecimalText(row.max_cap)}::numeric,
              ${typeof row.max_cap_enabled === 'boolean' ? row.max_cap_enabled : null},
              ${(row.max_cap_currency as string | null | undefined) ?? null},
              ${asDecimalText(row.discount)}::numeric,
              ${(row.discount_type as string | null | undefined) ?? null},
              ${(row.discount_currency as string | null | undefined) ?? null},
              ${asDecimalText(row.quantity)}::numeric,
              ${typeof row.unlimited_amount_enabled === 'boolean' ? row.unlimited_amount_enabled : null},
              ${typeof row.one_time_use_enabled === 'boolean' ? row.one_time_use_enabled : null},
              ${asDecimalText(row.usage_per_user)}::numeric,
              ${typeof row.quantity_used === 'number' ? row.quantity_used : null},
              ${typeof row.disabled === 'boolean' ? row.disabled : null},
              ${asIso(row.archived_at)}::timestamptz,
              ${archivedAtPresent},
              ${(row.archived_by_admin_id as string | null | undefined) ?? null},
              ${(row.archived_by_admin_email as string | null | undefined) ?? null},
              ${(row.link as string | null | undefined) ?? null},
              ${(row.terms_and_conditions as string | null | undefined) ?? null},
              ${asIso(row.createdAt)}::timestamptz,
              ${asIso(row.updatedAt)}::timestamptz
            )
          `,
        );
      }
    },
    isStoreDownError: (error: unknown) =>
      typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code === '22012',
  };
}

describePostgres('PostgresOfferCouponReadAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('couponread');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".offers AS
      SELECT (1 / 0)::text AS id,
             ''::text AS offer_name,
             ''::text AS offer_name_display,
             ''::text AS tracking_link,
             ''::text AS logo_circle,
             ''::text AS brand_id,
             '[]'::jsonb AS countries_iso,
             false AS is_global
      WHERE (1 / 0) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".coupons AS
      SELECT (1 / 0)::text AS id,
             ''::text AS name,
             ''::text AS description,
             ''::text AS code,
             false AS code_enabled,
             ''::text AS offer_id,
             false AS offer_id_present,
             ''::text AS offer_id_kind,
             ''::text AS start_date,
             ''::text AS end_date,
             ''::text AS start_time,
             ''::text AS end_time,
             ''::text AS eligibility,
             ''::text AS min_spend,
             ''::text AS min_spend_currency,
             0::numeric AS max_cap,
             false AS max_cap_enabled,
             ''::text AS max_cap_currency,
             0::numeric AS discount,
             ''::text AS discount_type,
             ''::text AS discount_currency,
             0::numeric AS quantity,
             false AS unlimited_amount_enabled,
             false AS one_time_use_enabled,
             0::numeric AS usage_per_user,
             0::integer AS quantity_used,
             false AS disabled,
             now() AS archived_at,
             false AS archived_at_present,
             ''::text AS archived_by_admin_id,
             ''::text AS archived_by_admin_email,
             ''::text AS link,
             ''::text AS terms_and_conditions,
             '{}'::jsonb AS extra,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeOfferCouponReadPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  describe('PostgreSQL-specific guards', () => {
    it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
      expect(
        () => new PostgresOfferCouponReadAdapter({} as Pool, 'bad"; DROP'),
      ).toThrow(/schema name/);
    });

    it('rejects malformed ObjectIds before sending queries', async () => {
      const h = harness(pool, schema, brokenSchema);
      await expect(
        h.port().findPublicCouponsOfOffer('not-an-id'),
      ).rejects.toThrow(/ObjectId/);
      await expect(
        h.port().findLiveCouponsOfOffers(['not-an-id']),
      ).rejects.toThrow(/ObjectId/);
      await expect(
        h
          .port()
          .listCoupons({ offerIds: ['not-an-id'] }, { skip: 0, limit: 10 }),
      ).rejects.toThrow(/ObjectId/);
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
      if (database) {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeOfferCouponReadPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
