import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAlertDigestsPortContract,
  type AlertDigestsContractHarness,
} from './alert-digests.port.contract';
import { PostgresAlertDigestsAdapter } from './alert-digests.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[alert-digests postgres spec] skipped: ${skipReason}`);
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
    CREATE VIEW "${brokenSchema}".conversions AS
    SELECT (1 / 0)::bigint AS conversion_id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS source,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS conversion_status,
           (1 / 0)::text AS flag_reason,
           (1 / 0)::text AS partner_status,
           now() AS datetime_conversion,
           now() AS partner_paid_at,
           now() AS partner_approved_at,
           now() AS partner_reversal_open_at,
           false AS quest_synthetic_reward,
           ARRAY[]::text[] AS stored_absent_keys,
           ARRAY[]::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS tracking_period_mode,
           (1 / 0)::text AS tracking_mode,
           (1 / 0)::text AS confirm_mode,
           0::numeric AS tracking_days,
           0::numeric AS confirm_days,
           0::numeric AS validation_terms,
           0::numeric AS payment_terms,
           (1 / 0)::text AS flow_type,
           ARRAY[]::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".withdraws AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS method,
           (1 / 0)::text AS currency,
           0::numeric AS amount_total,
           0::numeric AS withdraw_fee_final,
           now() AS created_at,
           (1 / 0)::text AS status,
           0::integer AS sla_paused_bank_days,
           now() AS payout_correction_requested_at,
           now() AS payout_correction_corrected_at,
           (1 / 0)::text AS parent_withdraw_id,
           now() AS mycashback_voided_at,
           ARRAY[]::text[] AS stored_absent_keys,
           ARRAY[]::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".user_admins AS
    SELECT (1 / 0)::text AS email,
           (1 / 0)::text AS role,
           false AS role_stored_null
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;
  `);
}

function buildHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): AlertDigestsContractHarness {
  const adapter = new PostgresAlertDigestsAdapter(pool, schema);
  const brokenAdapter = new PostgresAlertDigestsAdapter(pool, brokenSchema);
  const conversionsTable = `"${schema}".conversions`;
  const offersTable = `"${schema}".offers`;
  const withdrawsTable = `"${schema}".withdraws`;
  const adminsTable = `"${schema}".user_admins`;
  let missingConvSeq = 0;

  return {
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => {
      missingConvSeq = 0;
      await pool.query(
        `TRUNCATE ${conversionsTable}, ${offersTable}, ${withdrawsTable}, ${adminsTable} CASCADE`,
      );
    },
    storeConversions: async (rows) => {
      for (const row of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        const trackMarker = (key: string) => {
          if (!(key in row) || row[key] === undefined) absentKeys.push(key);
          else if (row[key] === null) nullKeys.push(key);
        };
        for (const k of [
          'conversion_id',
          'offer_id',
          'offer_name',
          'merchant_id',
          'source',
          'user_id',
          'conversion_status',
          'datetime_conversion',
          'partner_approved_at',
          'partner_paid_at',
          'partner_reversal_open_at',
          'partner_status',
          'flag_reason',
          'currency',
          'sale_amount',
          'payout',
        ]) {
          trackMarker(k);
        }
        const hasConvId =
          typeof row.conversion_id === 'number' &&
          Number.isFinite(row.conversion_id);
        const convId = hasConvId
          ? (row.conversion_id as number)
          : -(++missingConvSeq + 900_000);
        const hasOfferId = typeof row.offer_id === 'number';
        const hasDt = row.datetime_conversion instanceof Date;

        await pool.query(
          `INSERT INTO ${conversionsTable} (
            id, conversion_id, offer_id, offer_name, merchant_id, source, user_id,
            conversion_status, flag_reason, partner_status,
            datetime_conversion, partner_paid_at, partner_approved_at,
            partner_reversal_open_at, quest_synthetic_reward,
            currency, sale_amount, payout,
            stored_absent_keys, stored_null_keys, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10,
            $11::timestamptz, $12::timestamptz, $13::timestamptz,
            $14::timestamptz, $15,
            $16, $17, $18,
            $19::text[], $20::text[], $21::timestamptz
          )`,
          [
            String(row._id).toLowerCase(),
            convId,
            hasOfferId ? row.offer_id : 0,
            typeof row.offer_name === 'string' ? row.offer_name : '',
            typeof row.merchant_id === 'number' ? row.merchant_id : 0,
            typeof row.source === 'string' ? row.source : null,
            typeof row.user_id === 'string' ? row.user_id.toLowerCase() : null,
            typeof row.conversion_status === 'string'
              ? row.conversion_status
              : '',
            typeof row.flag_reason === 'string' ? row.flag_reason : null,
            typeof row.partner_status === 'string' ? row.partner_status : null,
            hasDt
              ? (row.datetime_conversion as Date).toISOString()
              : new Date(0).toISOString(),
            row.partner_paid_at instanceof Date
              ? row.partner_paid_at.toISOString()
              : null,
            row.partner_approved_at instanceof Date
              ? row.partner_approved_at.toISOString()
              : null,
            row.partner_reversal_open_at instanceof Date
              ? row.partner_reversal_open_at.toISOString()
              : null,
            typeof row.quest_synthetic_reward === 'boolean'
              ? row.quest_synthetic_reward
              : null,
            typeof row.currency === 'string' ? row.currency : 'THB',
            String(row.sale_amount ?? 0),
            String(row.payout ?? 0),
            absentKeys.length > 0 ? absentKeys : null,
            nullKeys.length > 0 ? nullKeys : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
          ],
        );
      }
    },
    storeOffers: async (rows) => {
      for (const row of rows) {
        const nullKeys: string[] = [];
        for (const [k, v] of Object.entries(row)) {
          if (v === null) nullKeys.push(k);
        }
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, offer_id, merchant_id, offer_name, offer_name_display, source,
            brand_id, tracking_period_mode, tracking_mode, confirm_mode,
            tracking_days, confirm_days, validation_terms, payment_terms,
            flow_type, stored_null_keys
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10,
            $11, $12, $13, $14,
            $15, $16::text[]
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
            row.tracking_period_mode ?? null,
            row.tracking_mode ?? null,
            row.confirm_mode ?? null,
            row.tracking_days ?? null,
            row.confirm_days ?? null,
            row.validation_terms ?? null,
            row.payment_terms ?? null,
            row.flow_type ?? null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    storeWithdrawals: async (rows) => {
      for (const row of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        for (const k of [
          'user_id',
          'method',
          'currency',
          'amount_total',
          'withdraw_fee_final',
          'createdAt',
          'status',
          'sla_paused_bank_days',
          'payout_correction_requested_at',
          'payout_correction_corrected_at',
          'parent_withdraw_id',
          'mycashback_voided_at',
        ]) {
          if (!(k in row) || row[k] === undefined) absentKeys.push(k);
          else if (row[k] === null) nullKeys.push(k);
        }
        await pool.query(
          `INSERT INTO ${withdrawsTable} (
            id, user_id, method, currency, amount_total, amount_net, percent_fee,
            withdraw_fee_final, conversion_id, status,
            sla_paused_bank_days, payout_correction_requested_at,
            payout_correction_corrected_at, parent_withdraw_id,
            mycashback_voided_at, created_at, updated_at,
            stored_absent_keys, stored_null_keys
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9::bigint[], $10,
            $11, $12::timestamptz,
            $13::timestamptz, $14,
            $15::timestamptz, $16::timestamptz, $17::timestamptz,
            $18::text[], $19::text[]
          )`,
          [
            String(row._id).toLowerCase(),
            typeof row.user_id === 'string'
              ? row.user_id.toLowerCase()
              : '000000000000000000000000',
            typeof row.method === 'string' ? row.method : '',
            typeof row.currency === 'string' ? row.currency : 'THB',
            String(row.amount_total ?? 0),
            String(row.amount_net ?? row.amount_total ?? 0),
            String(row.percent_fee ?? 0),
            row.withdraw_fee_final === undefined ||
            row.withdraw_fee_final === null
              ? null
              : String(row.withdraw_fee_final),
            Array.isArray(row.conversion_id) ? row.conversion_id : [],
            typeof row.status === 'string' ? row.status : '',
            typeof row.sla_paused_bank_days === 'number'
              ? row.sla_paused_bank_days
              : null,
            row.payout_correction_requested_at instanceof Date
              ? row.payout_correction_requested_at.toISOString()
              : null,
            row.payout_correction_corrected_at instanceof Date
              ? row.payout_correction_corrected_at.toISOString()
              : null,
            typeof row.parent_withdraw_id === 'string'
              ? row.parent_withdraw_id.toLowerCase()
              : null,
            row.mycashback_voided_at instanceof Date
              ? row.mycashback_voided_at.toISOString()
              : null,
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
            absentKeys.length > 0 ? absentKeys : null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    storeAdmins: async (rows) => {
      for (const row of rows) {
        const hasRole = 'role' in row && row.role !== undefined;
        await pool.query(
          `INSERT INTO ${adminsTable} (
            id, username, password, email, role, role_stored_null, session_version
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            String(row._id).toLowerCase(),
            typeof row.username === 'string' ? row.username : null,
            typeof row.password === 'string' ? row.password : 'hash',
            typeof row.email === 'string' ? row.email : null,
            hasRole && row.role !== null ? String(row.role) : null,
            hasRole && row.role === null ? true : null,
            typeof row.session_version === 'number'
              ? row.session_version
              : null,
          ],
        );
      }
    },
  };
}

describePostgres(
  'PostgresAlertDigestsAdapter contract against PostgreSQL (#6401 Part 9)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('alertdigests');
      brokenSchema = await server.createSchema('alertdigestsbroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeAlertDigestsPortContract('PostgreSQL', () =>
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

      describeAlertDigestsPortContract('PostgreSQL America/New_York', () =>
        buildHarness(zonePool, schema, brokenSchema),
      );
    });
  },
);
