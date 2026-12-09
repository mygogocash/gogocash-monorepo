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
  describeCouponInsightsPortContract,
  type CouponInsightsContractHarness,
} from './coupon-insights.port.contract';
import { PostgresCouponInsightsAdapter } from './coupon-insights.postgres.adapter';

/**
 * The coupon insights port on PostgreSQL 19 (`0028_coupons.sql`,
 * `0033_offers.sql`, `0050_involve_offer_support_and_billing_gaps.sql`), plus
 * TimeZone and broken-view checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[coupon-insights postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const PG_VIEW_DOWN_CODES = new Set([
  '22012',
  '55000',
  '42P10',
  '42809',
  '0A000',
]);

const idAt = (n: number) => n.toString(16).padStart(24, '0');

type Row = Record<string, unknown>;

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
): CouponInsightsContractHarness {
  const couponsTable = pgTable('coupons', schema);
  const offersTable = pgTable('offers', schema);
  const activitiesTable = pgTable('coupon_activities', schema);
  const executor = toPgPoolExecutor(pool);

  return {
    port: () => new PostgresCouponInsightsAdapter(pool, schema),
    brokenPort: () => new PostgresCouponInsightsAdapter(pool, brokenSchema),
    idAt,
    reset: async () => {
      await executor.execute(
        pgSql`TRUNCATE TABLE ${activitiesTable}, ${couponsTable}, ${offersTable} RESTART IDENTITY`,
      );
    },
    insertOffers: async (rows: Row[]) => {
      for (const row of rows) {
        const id = String(row._id);
        const offerId =
          typeof row.offer_id === 'number'
            ? row.offer_id
            : Number.parseInt(id.slice(-8), 16);
        await executor.execute(
          pgSql`
            INSERT INTO ${offersTable} (
              id, offer_id, offer_name, offer_name_display, countries_iso, countries
            ) VALUES (
              ${id},
              ${offerId},
              ${(row.offer_name as string | null | undefined) ?? null},
              ${(row.offer_name_display as string | null | undefined) ?? null},
              ${row.countries_iso !== undefined ? JSON.stringify(row.countries_iso) : null}::jsonb,
              ${(row.countries as string | null | undefined) ?? null}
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
              id, name, description, code, offer_id, offer_id_present,
              discount, quantity, quantity_used, disabled,
              archived_at, archived_at_present, created_at, updated_at
            ) VALUES (
              ${String(row._id)},
              ${(row.name as string | null | undefined) ?? null},
              ${(row.description as string | null | undefined) ?? null},
              ${(row.code as string | null | undefined) ?? null},
              ${(row.offer_id as string | null | undefined) ?? null},
              ${offerIdPresent},
              ${asDecimalText(row.discount)}::numeric,
              ${asDecimalText(row.quantity)}::numeric,
              ${typeof row.quantity_used === 'number' ? row.quantity_used : null},
              ${typeof row.disabled === 'boolean' ? row.disabled : null},
              ${asIso(row.archived_at)}::timestamptz,
              ${archivedAtPresent},
              ${asIso(row.createdAt)}::timestamptz,
              ${asIso(row.updatedAt)}::timestamptz
            )
          `,
        );
      }
    },
    insertActivities: async (rows: Row[]) => {
      for (const row of rows) {
        await executor.execute(
          pgSql`
            INSERT INTO ${activitiesTable} (
              id, coupon_id, event_type, dedupe_key, reference_id,
              user_id, user_email, recorded_by_admin_id, recorded_by_admin_email,
              occurred_at, created_at, updated_at
            ) VALUES (
              ${String(row._id)},
              ${String(row.coupon_id)},
              ${String(row.event_type)},
              ${(row.dedupe_key as string | null | undefined) ?? null},
              ${(row.reference_id as string | null | undefined) ?? null},
              ${(row.user_id as string | null | undefined) ?? null},
              ${(row.user_email as string | null | undefined) ?? null},
              ${(row.recorded_by_admin_id as string | null | undefined) ?? null},
              ${(row.recorded_by_admin_email as string | null | undefined) ?? null},
              ${asIso(row.occurred_at)}::timestamptz,
              ${asIso(row.createdAt)}::timestamptz,
              ${asIso(row.updatedAt)}::timestamptz
            )
          `,
        );
      }
    },
    storedActivities: async () => {
      const rows = await executor.query<{
        id: string;
        coupon_id: string;
        event_type: string;
        dedupe_key: string | null;
        reference_id: string | null;
        user_id: string | null;
        user_email: string | null;
        recorded_by_admin_id: string | null;
        recorded_by_admin_email: string | null;
        occurred_at_utc: string;
        created_at_utc: string | null;
        updated_at_utc: string | null;
      }>(pgSql`
        SELECT
          id,
          coupon_id,
          event_type,
          dedupe_key,
          reference_id,
          user_id,
          user_email,
          recorded_by_admin_id,
          recorded_by_admin_email,
          to_char(occurred_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS occurred_at_utc,
          to_char(created_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS created_at_utc,
          to_char(updated_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS updated_at_utc
        FROM ${activitiesTable}
        ORDER BY occurred_at ASC, id ASC
      `);
      return rows.map((row) => {
        const out: Row = {
          _id: row.id,
          coupon_id: row.coupon_id,
          event_type: row.event_type,
          occurred_at: new Date(row.occurred_at_utc),
        };
        if (row.dedupe_key !== null) out.dedupe_key = row.dedupe_key;
        if (row.reference_id !== null) out.reference_id = row.reference_id;
        if (row.user_id !== null) out.user_id = row.user_id;
        if (row.user_email !== null) out.user_email = row.user_email;
        if (row.recorded_by_admin_id !== null) {
          out.recorded_by_admin_id = row.recorded_by_admin_id;
        }
        if (row.recorded_by_admin_email !== null) {
          out.recorded_by_admin_email = row.recorded_by_admin_email;
        }
        if (row.created_at_utc !== null) {
          out.createdAt = new Date(row.created_at_utc);
        }
        if (row.updated_at_utc !== null) {
          out.updatedAt = new Date(row.updated_at_utc);
        }
        return out;
      });
    },
    storedCoupon: async (id: string) => {
      const rows = await executor.query<{
        id: string;
        name: string | null;
        quantity_used: number | null;
        offer_id: string | null;
        offer_id_present: boolean;
      }>(pgSql`
        SELECT id, name, quantity_used, offer_id, offer_id_present
        FROM ${couponsTable}
        WHERE id = ${id}
        LIMIT 1
      `);
      const row = rows[0];
      if (!row) return null;
      const out: Row = { _id: row.id };
      if (row.name !== null) out.name = row.name;
      if (row.quantity_used !== null) out.quantity_used = row.quantity_used;
      if (row.offer_id_present) out.offer_id = row.offer_id;
      return out;
    },
    isStoreDownError: (error: unknown) => {
      if (typeof error !== 'object' || error === null) return false;
      const code = (error as { code?: unknown }).code;
      return typeof code === 'string' && PG_VIEW_DOWN_CODES.has(code);
    },
  };
}

describe('PostgresCouponInsightsAdapter (no server)', () => {
  it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
    const conn = {} as PgConnection;
    expect(() => new PostgresCouponInsightsAdapter(conn, 'bad"; DROP')).toThrow(
      /schema name/,
    );
  });
});

describePostgres('PostgresCouponInsightsAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('couponinsights');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".offers AS
      SELECT (1 / 0)::text AS id,
             ''::text AS offer_name,
             ''::text AS offer_name_display,
             '[]'::jsonb AS countries_iso,
             ''::text AS countries
      WHERE (1 / 0) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".coupons AS
      SELECT (1 / 0)::text AS id,
             ''::text AS name,
             ''::text AS code,
             0::numeric AS discount,
             0::integer AS quantity_used,
             ''::text AS offer_id,
             false AS offer_id_present,
             now() AS updated_at
      WHERE (1 / 0) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".coupon_activities AS
      SELECT (1 / 0)::text AS id,
             ''::text AS coupon_id,
             ''::text AS event_type,
             ''::text AS dedupe_key,
             ''::text AS reference_id,
             ''::text AS user_id,
             ''::text AS user_email,
             ''::text AS recorded_by_admin_id,
             ''::text AS recorded_by_admin_email,
             now() AS occurred_at,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCouponInsightsPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  describe('PostgreSQL-specific guards', () => {
    it('rejects malformed ObjectIds before sending queries', async () => {
      const h = harness(pool, schema, brokenSchema);
      await expect(h.port().couponExists('not-an-id')).rejects.toThrow(
        /ObjectId/,
      );
      await expect(h.port().findCouponOfferScope('not-an-id')).rejects.toThrow(
        /ObjectId/,
      );
      await expect(h.port().findCouponForInsights('not-an-id')).rejects.toThrow(
        /ObjectId/,
      );
      await expect(
        h.port().recordEngagementOnce({
          couponId: 'not-an-id',
          dedupeKey: 'k',
          eventType: 'view',
          occurredAt: new Date(),
        }),
      ).rejects.toThrow(/ObjectId/);
      await expect(
        h.port().countActivities('not-an-id', 'view'),
      ).rejects.toThrow(/ObjectId/);
      await expect(
        h.port().listRedemptions('not-an-id', { skip: 0, limit: 10 }),
      ).rejects.toThrow(/ObjectId/);
      await expect(h.port().raiseQuantityUsed('not-an-id', 1)).rejects.toThrow(
        /ObjectId/,
      );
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

    describeCouponInsightsPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
