import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  parseIsoDateOrNull,
  utcCol,
} from 'src/involve/involve-deeplink.postgres';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeDailyReportPortContract,
  type DailyReportContractHarness,
} from './daily-report.port.contract';
import { PostgresDailyReportAdapter } from './daily-report.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[daily-report postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".mission_orders AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS offer_id,
           (1 / 0)::text AS status,
           now() AS created_at,
           now() AS purchase_date,
           now() AS partner_submitted_at,
           (1 / 0)::text AS partner_record_status,
           'null'::jsonb AS offer_snapshot
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS brand_id,
           (1 / 0)::text AS source,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS countries,
           'null'::jsonb AS countries_iso,
           false AS is_global,
           false AS disabled,
           (1 / 0)::text AS status,
           (1 / 0)::text AS partner_availability,
           false AS cashback_allowed,
           now() AS partner_last_synced_at,
           (1 / 0)::text AS partner_last_sync_state,
           (1 / 0)::text AS partner_last_sync_error,
           now() AS updated_at,
           ARRAY[]::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".conversions AS
    SELECT (1 / 0)::bigint AS conversion_id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS conversion_status,
           (1 / 0)::text AS partner_status,
           now() AS partner_paid_at,
           now() AS partner_approved_at,
           false AS add_point,
           0::numeric AS payout,
           false AS quest_synthetic_reward,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS legacy_point_reconciliation_status,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS aff_sub1,
           now() AS lifecycle_occurred_at,
           now() AS datetime_conversion,
           ARRAY[]::text[] AS stored_absent_keys,
           ARRAY[]::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;
  `);
}

function buildHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): DailyReportContractHarness {
  const adapter = new PostgresDailyReportAdapter(pool, schema);
  const brokenAdapter = new PostgresDailyReportAdapter(pool, brokenSchema);
  const offersTable = `"${schema}".offers`;
  const claimsTable = `"${schema}".mission_orders`;
  const conversionsTable = `"${schema}".conversions`;

  return {
    supportsDuplicateConversionId: false,
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => {
      await pool.query(
        `TRUNCATE ${offersTable}, ${claimsTable}, ${conversionsTable} CASCADE`,
      );
    },
    storeOffers: async (rows) => {
      for (const row of rows) {
        const nullKeys: string[] = [];
        for (const [k, v] of Object.entries(row)) {
          if (v === null) nullKeys.push(k);
        }
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, offer_id, merchant_id, offer_name, offer_name_display,
            source, brand_id, countries, countries_iso, is_global,
            disabled, status, partner_availability, cashback_allowed,
            partner_last_synced_at, partner_last_sync_state, partner_last_sync_error,
            created_at, updated_at, stored_null_keys
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9::jsonb, $10,
            $11, $12, $13, $14,
            $15::timestamptz, $16, $17,
            $18::timestamptz, $19::timestamptz, $20::text[]
          )`,
          [
            String(row._id).toLowerCase(),
            row.offer_id ?? null,
            row.merchant_id ?? null,
            row.offer_name ?? null,
            row.offer_name_display ?? null,
            row.source ?? null,
            typeof row.brand_id === 'string'
              ? row.brand_id.toLowerCase()
              : null,
            row.countries ?? null,
            row.countries_iso !== undefined
              ? JSON.stringify(row.countries_iso)
              : null,
            row.is_global ?? null,
            row.disabled ?? null,
            row.status ?? null,
            row.partner_availability ?? null,
            row.cashback_allowed ?? null,
            row.partner_last_synced_at instanceof Date
              ? row.partner_last_synced_at.toISOString()
              : null,
            row.partner_last_sync_state ?? null,
            row.partner_last_sync_error ?? null,
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    storeClaims: async (rows) => {
      const encodeDateField = (
        row: Record<string, unknown>,
        key: string,
      ): { date: string | null; kind: string | null; raw: string | null } => {
        if (!(key in row) || row[key] === undefined) {
          return { date: null, kind: null, raw: null };
        }
        const val = row[key];
        if (val === null) return { date: null, kind: 'null', raw: null };
        if (val instanceof Date) {
          return { date: val.toISOString(), kind: 'date', raw: null };
        }
        if (typeof val === 'string') {
          return { date: null, kind: 'text', raw: JSON.stringify(val) };
        }
        if (typeof val === 'number') {
          return { date: null, kind: 'number', raw: JSON.stringify(val) };
        }
        return { date: null, kind: null, raw: null };
      };
      for (const row of rows) {
        const offerId = row.offer_id;
        const userId = row.user_id;
        const created = encodeDateField(row, 'createdAt');
        const purchase = encodeDateField(row, 'purchase_date');
        const submitted = encodeDateField(row, 'partner_submitted_at');

        await pool.query(
          `INSERT INTO ${claimsTable} (
            id, offer_id, offer_id_kind, user_id, user_id_kind,
            status,
            created_at, created_at_kind, created_at_raw,
            purchase_date, purchase_date_kind, purchase_date_raw,
            partner_submitted_at, partner_submitted_at_kind, partner_submitted_at_raw,
            partner_record_status, offer_snapshot, customer_snapshot
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6,
            $7::timestamptz, $8, $9::jsonb,
            $10::timestamptz, $11, $12::jsonb,
            $13::timestamptz, $14, $15::jsonb,
            $16, $17::jsonb, $18::jsonb
          )`,
          [
            String(row._id).toLowerCase(),
            typeof offerId === 'string' ? offerId.toLowerCase() : null,
            'offer_id' in row ? (offerId === null ? 'null' : 'objectid') : null,
            typeof userId === 'string' ? userId.toLowerCase() : null,
            'user_id' in row ? (userId === null ? 'null' : 'objectid') : null,
            row.status ?? null,
            created.date,
            created.kind,
            created.raw,
            purchase.date,
            purchase.kind,
            purchase.raw,
            submitted.date,
            submitted.kind,
            submitted.raw,
            row.partner_record_status ?? null,
            row.offer_snapshot !== undefined
              ? JSON.stringify(row.offer_snapshot)
              : null,
            row.customer !== undefined ? JSON.stringify(row.customer) : null,
          ],
        );
      }
    },
    storeConversions: async (rows) => {
      for (const row of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        for (const k of [
          'conversion_id',
          'offer_id',
          'offer_name',
          'merchant_id',
          'source',
          'conversion_status',
          'partner_status',
          'partner_paid_at',
          'partner_approved_at',
          'add_point',
          'payout',
          'quest_synthetic_reward',
          'legacy_point_reconciliation_status',
          'user_id',
          'aff_sub1',
          'lifecycle_occurred_at',
          'datetime_conversion',
          'currency',
          'sale_amount',
        ]) {
          if (!(k in row) || row[k] === undefined) absentKeys.push(k);
          else if (row[k] === null) nullKeys.push(k);
        }
        await pool.query(
          `INSERT INTO ${conversionsTable} (
            id, conversion_id, offer_id, offer_name, merchant_id, source,
            conversion_status, partner_status, partner_paid_at, partner_approved_at,
            add_point, payout, sale_amount, currency,
            quest_synthetic_reward, legacy_point_reconciliation_status,
            user_id, aff_sub1, lifecycle_occurred_at, datetime_conversion,
            stored_absent_keys, stored_null_keys
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9::timestamptz, $10::timestamptz,
            $11, $12, $13, $14,
            $15, $16,
            $17, $18, $19::timestamptz, $20::timestamptz,
            $21::text[], $22::text[]
          )`,
          [
            String(row._id).toLowerCase(),
            row.conversion_id,
            typeof row.offer_id === 'number' ? row.offer_id : 0,
            typeof row.offer_name === 'string' ? row.offer_name : '',
            typeof row.merchant_id === 'number' ? row.merchant_id : 0,
            typeof row.source === 'string' ? row.source : null,
            typeof row.conversion_status === 'string'
              ? row.conversion_status
              : '',
            typeof row.partner_status === 'string' ? row.partner_status : null,
            row.partner_paid_at instanceof Date
              ? row.partner_paid_at.toISOString()
              : null,
            row.partner_approved_at instanceof Date
              ? row.partner_approved_at.toISOString()
              : null,
            typeof row.add_point === 'boolean' ? row.add_point : null,
            String(row.payout ?? 0),
            String(row.sale_amount ?? 0),
            typeof row.currency === 'string' ? row.currency : 'THB',
            typeof row.quest_synthetic_reward === 'boolean'
              ? row.quest_synthetic_reward
              : null,
            typeof row.legacy_point_reconciliation_status === 'string'
              ? row.legacy_point_reconciliation_status
              : null,
            typeof row.user_id === 'string' ? row.user_id.toLowerCase() : null,
            typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
            row.lifecycle_occurred_at instanceof Date
              ? row.lifecycle_occurred_at.toISOString()
              : null,
            row.datetime_conversion instanceof Date
              ? row.datetime_conversion.toISOString()
              : new Date(0).toISOString(),
            absentKeys.length > 0 ? absentKeys : null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    storedOffers: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, offer_id, merchant_id, offer_name, offer_name_display,
                source, brand_id, countries, countries_iso, is_global,
                disabled, status, partner_availability, cashback_allowed,
                ${utcCol('partner_last_synced_at')}, partner_last_sync_state,
                partner_last_sync_error, ${utcCol('updated_at')}, stored_null_keys
         FROM ${offersTable} ORDER BY id ASC`,
      );
      return rows;
    },
    storedClaims: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, offer_id, user_id, status, ${utcCol('created_at')},
                ${utcCol('purchase_date')}, ${utcCol('partner_submitted_at')},
                partner_record_status, offer_snapshot
         FROM ${claimsTable} ORDER BY id ASC`,
      );
      return rows;
    },
    storedConversions: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, conversion_id, offer_id, offer_name, source,
                conversion_status, partner_status, ${utcCol('partner_paid_at')},
                ${utcCol('partner_approved_at')}, add_point, payout,
                quest_synthetic_reward, legacy_point_reconciliation_status,
                user_id, aff_sub1, ${utcCol('lifecycle_occurred_at')},
                ${utcCol('datetime_conversion')}, stored_absent_keys, stored_null_keys
         FROM ${conversionsTable} ORDER BY id ASC`,
      );
      return rows.map((r) => ({
        ...r,
        partner_paid_at: parseIsoDateOrNull(r.partner_paid_at),
        partner_approved_at: parseIsoDateOrNull(r.partner_approved_at),
        lifecycle_occurred_at: parseIsoDateOrNull(r.lifecycle_occurred_at),
        datetime_conversion: parseIsoDateOrNull(r.datetime_conversion),
      }));
    },
  };
}

describePostgres(
  'PostgresDailyReportAdapter contract against PostgreSQL (#6401 Part 8)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('dailyreport');
      brokenSchema = await server.createSchema('dailyreportbroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeDailyReportPortContract('PostgreSQL', () =>
      buildHarness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query<{ name: string }>(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = current.rows[0].name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool(4);
        const tzRow = await zonePool.query<{ tz: string }>(
          "SELECT current_setting('TIMEZONE') AS tz",
        );
        expect(tzRow.rows[0].tz).toBe(ZONE);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeDailyReportPortContract('PostgreSQL America/New_York', () =>
        buildHarness(zonePool, schema, brokenSchema),
      );
    });

    describe('offers compat-marker regression (#592)', () => {
      it('decodes disabled_text and filters source_kind/brand_id_kind in partnerRefreshOffers', async () => {
        const offersTable = `"${schema}".offers`;
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, brand_id, brand_id_kind, source, source_kind,
            offer_id, offer_name, disabled, disabled_text
          ) VALUES
            ('dddd00000000000000000001', 'eeee00000000000000000001', 'objectid', 'involve', 'string', 4001, 'ValidOffer', NULL, 'false'),
            ('dddd00000000000000000002', 'eeee00000000000000000002', 'objectid', 'involve', 'null', 4002, 'NullSourceOffer', false, NULL),
            ('dddd00000000000000000003', 'eeee00000000000000000003', 'string', 'involve', 'string', 4003, 'StringBrandOffer', false, NULL)`,
        );

        const adapter = new PostgresDailyReportAdapter(pool, schema);
        const offers = await adapter.partnerRefreshOffers();
        expect(offers).toHaveLength(1);
        expect(offers[0]).toMatchObject({
          _id: 'dddd00000000000000000001',
          brand_id: 'eeee00000000000000000001',
          offer_id: 4001,
          disabled: 'false',
        });
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
      });
    });
  },
);
