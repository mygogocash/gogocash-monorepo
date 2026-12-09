import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeRevenueCatEntitlementRefreshPortContract } from './revenuecat-entitlement-refresh.port.contract';
import { PostgresRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.postgres.adapter';

/**
 * PostgreSQL 19 contract spec for `RevenueCatEntitlementRefreshPort`
 * against `0021_memberships.sql` and `0042_gogopass_billing.sql`.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[revenuecat-entitlement-refresh postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".memberships AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS tier_id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS provider_app_user_id,
           (1 / 0)::text AS provider_entitlement_id,
           (1 / 0)::text AS provider_environment,
           (1 / 0)::text AS provider_product_id,
           now() AS last_verified_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogopass_enrollment_permits AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS status,
           (1 / 0)::text AS app_user_id,
           now() AS purchase_started_at
    WHERE (1 / 0) = 0;
  `);
}

function harness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
) {
  return {
    port: () =>
      new PostgresRevenueCatEntitlementRefreshAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresRevenueCatEntitlementRefreshAdapter(
        getPool(),
        getBrokenSchema(),
      ),
    reset: async () => {
      await getPool().query(
        `TRUNCATE "${getSchema()}".memberships, "${getSchema()}".gogopass_enrollment_permits`,
      );
    },
    store: async (
      collection: 'memberships' | 'gogopass_enrollment_permits',
      ...rows: Record<string, unknown>[]
    ) => {
      const pool = getPool();
      const schema = getSchema();
      for (const row of rows) {
        if (collection === 'memberships') {
          const providerAppUserId =
            typeof row.provider_app_user_id === 'string'
              ? row.provider_app_user_id
              : null;
          const extra =
            row.provider_app_user_id !== undefined &&
            row.provider_app_user_id !== null &&
            typeof row.provider_app_user_id !== 'string'
              ? JSON.stringify({
                  provider_app_user_id_non_string: row.provider_app_user_id,
                })
              : null;
          await pool.query(
            `INSERT INTO "${schema}".memberships (
               id, user_id, tier_id, status, start_date, end_date, source,
               provider_app_user_id, provider_entitlement_id,
               provider_environment, provider_product_id, last_verified_at, extra
             ) VALUES (
               $1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7,
               $8, $9, $10, $11, $12::timestamptz, $13::jsonb
             )`,
            [
              oidHex(row._id),
              row.user_id === undefined || row.user_id === null
                ? null
                : oidHex(row.user_id),
              row.tier_id === undefined || row.tier_id === null
                ? null
                : oidHex(row.tier_id),
              row.status ?? null,
              isoOrNull(row.start_date),
              isoOrNull(row.end_date),
              row.source ?? null,
              providerAppUserId,
              row.provider_entitlement_id ?? null,
              row.provider_environment ?? null,
              row.provider_product_id ?? null,
              isoOrNull(row.last_verified_at),
              extra,
            ],
          );
        } else {
          const appUserId =
            typeof row.app_user_id === 'string' ? row.app_user_id : null;
          const appUserIdNumber =
            typeof row.app_user_id === 'number'
              ? String(row.app_user_id)
              : null;
          const hasUserId = row.user_id !== undefined && row.user_id !== null;
          await pool.query(
            `INSERT INTO "${schema}".gogopass_enrollment_permits (
               id, slot, status, user_id, user_id_kind, app_user_id,
               app_user_id_number, reserved_until, purchase_started_at
             ) VALUES (
               $1, $2::numeric, $3, $4, $5, $6,
               $7::numeric, $8::timestamptz, $9::timestamptz
             )`,
            [
              oidHex(row._id),
              row.slot === undefined || row.slot === null
                ? null
                : String(row.slot),
              row.status ?? null,
              hasUserId ? oidHex(row.user_id) : null,
              hasUserId ? 'objectid' : null,
              appUserId,
              appUserIdNumber,
              isoOrNull(row.reserved_until),
              isoOrNull(row.purchase_started_at),
            ],
          );
        }
      }
    },
  };
}

describePostgres(
  'PostgresRevenueCatEntitlementRefreshAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rcrefresh');
      brokenSchema = await server.createSchema('rcrefreshbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeRevenueCatEntitlementRefreshPortContract('PostgreSQL', () =>
      harness(
        () => pool,
        () => schema,
        () => brokenSchema,
      ),
    );

    it('refuses an invalid schema identifier and invalid tierId', async () => {
      expect(
        () =>
          new PostgresRevenueCatEntitlementRefreshAdapter(
            {} as PgConnection,
            'bad"; DROP',
          ),
      ).toThrow(/schema/i);

      await expect(
        harness(
          () => pool,
          () => schema,
          () => brokenSchema,
        )
          .port()
          .findMembershipsDue({
            verifiedBefore: new Date('2026-11-29T05:00:00.000Z'),
            entitlementId: 'gogopass',
            environment: 'production',
            productIds: ['gogopass-monthly'],
            tierId: 'not-an-id',
            limit: 10,
          }),
      ).rejects.toThrow(/ObjectId/);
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
        zonePool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeRevenueCatEntitlementRefreshPortContract(
        `PostgreSQL, ${ZONE}`,
        () =>
          harness(
            () => zonePool,
            () => schema,
            () => brokenSchema,
          ),
      );
    });
  },
);
