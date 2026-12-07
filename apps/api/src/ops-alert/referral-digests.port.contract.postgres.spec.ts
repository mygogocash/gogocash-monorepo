import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeReferralDigestsPortContract,
  type ReferralDigestsContractHarness,
} from './referral-digests.port.contract';
import { PostgresReferralDigestsAdapter } from './referral-digests.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[referral-digests postgres spec] skipped: ${skipReason}`);
}

function toHexId(value: unknown, fallbackIdx: number): string {
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return `6552b${String(fallbackIdx).padStart(19, '0')}`;
}

function harness(
  getPool: () => Pool,
  schema: string,
  brokenSchema: string,
): ReferralDigestsContractHarness {
  const conversionsTable = pgTable('conversions', schema);
  const feeRatesTable = pgTable('fee_rates', schema);
  const offersTable = pgTable('offers', schema);
  const exec = () => toPgPoolExecutor(getPool());
  let seqId = 1;

  return {
    port: () => new PostgresReferralDigestsAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresReferralDigestsAdapter(getPool(), brokenSchema),
    supportsDuplicateConversionId: false,
    reset: async () => {
      seqId = 1;
      await exec().execute(
        pgSql`TRUNCATE TABLE ${conversionsTable}, ${feeRatesTable}, ${offersTable} RESTART IDENTITY CASCADE`,
      );
    },
    storeConversions: async (rows) => {
      for (const row of rows) {
        const idx = seqId++;
        const id = toHexId(row._id, 5000 + idx);

        const hasPayoutKey = Object.prototype.hasOwnProperty.call(
          row,
          'referral_bonus_payout_key',
        );
        const payoutKeyIsString =
          typeof row.referral_bonus_payout_key === 'string';

        const hasSourceConvId = Object.prototype.hasOwnProperty.call(
          row,
          'referral_bonus_source_conversion_id',
        );
        const sourceConvIdIsNum =
          typeof row.referral_bonus_source_conversion_id === 'number' &&
          Number.isInteger(row.referral_bonus_source_conversion_id);
        const sourceConvIdKind = !hasSourceConvId
          ? null
          : row.referral_bonus_source_conversion_id === null
            ? 'null'
            : sourceConvIdIsNum
              ? null
              : 'raw';

        const hasUpdatedAt = Object.prototype.hasOwnProperty.call(
          row,
          'updatedAt',
        );
        const updatedAtIsDate = row.updatedAt instanceof Date;
        const updatedAtKind = !hasUpdatedAt
          ? null
          : row.updatedAt === null
            ? 'null'
            : updatedAtIsDate
              ? null
              : 'raw';

        const hasDispatchStatus = Object.prototype.hasOwnProperty.call(
          row,
          'referral_bonus_dispatch_status',
        );
        const dispatchStatusIsString =
          typeof row.referral_bonus_dispatch_status === 'string';
        const dispatchStatusKind = !hasDispatchStatus
          ? null
          : row.referral_bonus_dispatch_status === null
            ? 'null'
            : dispatchStatusIsString
              ? null
              : 'raw';

        const hasLocked = Object.prototype.hasOwnProperty.call(
          row,
          'locked_cashback',
        );
        const lockedIsNum =
          typeof row.locked_cashback === 'number' &&
          Number.isFinite(row.locked_cashback);
        const lockedKind = !hasLocked
          ? null
          : row.locked_cashback === null
            ? 'null'
            : lockedIsNum
              ? null
              : 'raw';

        const hasUpsizeMatched = Object.prototype.hasOwnProperty.call(
          row,
          'upsize_window_matched',
        );
        const upsizeMatchedIsNull =
          hasUpsizeMatched && row.upsize_window_matched === null;

        const hasTermsFee = Object.prototype.hasOwnProperty.call(
          row,
          'terms_fee_percent',
        );
        const termsFeeIsNull = hasTermsFee && row.terms_fee_percent === null;

        const hasSourceNull =
          Object.prototype.hasOwnProperty.call(row, 'source') &&
          row.source === null;

        const absentKeys: string[] = [];
        for (const key of [
          'conversion_status',
          'payout',
          'datetime_conversion',
          'offer_id',
        ]) {
          if (
            !Object.prototype.hasOwnProperty.call(row, key) ||
            row[key] === undefined
          ) {
            absentKeys.push(key);
          }
        }
        const extra =
          absentKeys.length > 0 ? { absent_keys: absentKeys } : null;

        await exec().execute(pgSql`
          INSERT INTO ${conversionsTable} (
            id,
            conversion_id,
            offer_id,
            offer_name,
            merchant_id,
            source,
            source_kind,
            user_id,
            conversion_status,
            partner_status,
            datetime_conversion,
            currency,
            sale_amount,
            payout,
            legacy_point_payout_key,
            legacy_point_reconciliation_status,
            referral_bonus_payout_key,
            referral_bonus_payout_key_kind,
            referral_bonus_payout_key_raw,
            referral_bonus_source_conversion_id,
            referral_bonus_source_conversion_id_kind,
            referral_bonus_source_conversion_id_raw,
            referral_bonus_dispatch_status,
            referral_bonus_dispatch_status_kind,
            referral_bonus_dispatch_status_raw,
            referral_bonus_dispatch_outcome,
            referral_bonus_dispatch_next_attempt_at,
            referral_bonus_dispatch_percent,
            catalog_offer_id,
            catalog_offer_source,
            attribution_source,
            catalog_max_cap,
            upsize_window_matched,
            upsize_window_matched_is_null,
            upsize_max_cap_snapshot,
            terms_fee_percent,
            terms_fee_percent_is_null,
            terms_max_cap,
            locked_cashback,
            locked_cashback_kind,
            locked_cashback_raw,
            created_at,
            updated_at,
            updated_at_kind,
            updated_at_raw,
            extra
          )
          VALUES (
            ${id},
            ${typeof row.conversion_id === 'number' ? row.conversion_id : 100000 + idx},
            ${typeof row.offer_id === 'number' ? row.offer_id : 5001},
            ${typeof row.offer_name === 'string' ? row.offer_name : 'Default Offer'},
            ${typeof row.merchant_id === 'number' ? row.merchant_id : 1},
            ${typeof row.source === 'string' ? row.source : null},
            ${hasSourceNull ? 'null' : null},
            ${typeof row.user_id === 'string' ? row.user_id : null},
            ${typeof row.conversion_status === 'string' ? row.conversion_status : ''},
            ${typeof row.partner_status === 'string' ? row.partner_status : null},
            ${row.datetime_conversion instanceof Date ? row.datetime_conversion : new Date('9999-12-31T00:00:00.000Z')},
            ${typeof row.currency === 'string' ? row.currency : 'THB'},
            ${typeof row.sale_amount === 'number' ? String(row.sale_amount) : '100'},
            ${typeof row.payout === 'number' ? String(row.payout) : '0'},
            ${typeof row.legacy_point_payout_key === 'string' ? row.legacy_point_payout_key : null},
            ${typeof row.legacy_point_reconciliation_status === 'string' ? row.legacy_point_reconciliation_status : null},
            ${payoutKeyIsString ? row.referral_bonus_payout_key : hasPayoutKey && row.referral_bonus_payout_key !== null ? String(row.referral_bonus_payout_key) : null},
            ${hasPayoutKey && !payoutKeyIsString ? (row.referral_bonus_payout_key === null ? 'null' : 'raw') : null},
            ${hasPayoutKey && !payoutKeyIsString && row.referral_bonus_payout_key !== null ? JSON.stringify(row.referral_bonus_payout_key) : null}::jsonb,
            ${sourceConvIdIsNum ? row.referral_bonus_source_conversion_id : null},
            ${sourceConvIdKind},
            ${sourceConvIdKind === 'raw' ? JSON.stringify(row.referral_bonus_source_conversion_id) : null}::jsonb,
            ${dispatchStatusIsString ? row.referral_bonus_dispatch_status : null},
            ${dispatchStatusKind},
            ${dispatchStatusKind === 'raw' ? JSON.stringify(row.referral_bonus_dispatch_status) : null}::jsonb,
            ${typeof row.referral_bonus_dispatch_outcome === 'string' ? row.referral_bonus_dispatch_outcome : null},
            ${row.referral_bonus_dispatch_next_attempt_at instanceof Date ? row.referral_bonus_dispatch_next_attempt_at : null},
            ${typeof row.referral_bonus_dispatch_percent === 'number' ? String(row.referral_bonus_dispatch_percent) : null},
            ${typeof row.catalog_offer_id === 'number' ? row.catalog_offer_id : typeof row.catalog_offer_id === 'string' && /^\d+$/.test(row.catalog_offer_id) ? Number(row.catalog_offer_id) : null},
            ${typeof row.catalog_offer_source === 'string' ? row.catalog_offer_source : null},
            ${typeof row.attribution_source === 'string' ? row.attribution_source : null},
            ${typeof row.catalog_max_cap === 'number' ? String(row.catalog_max_cap) : null},
            ${typeof row.upsize_window_matched === 'boolean' ? row.upsize_window_matched : null},
            ${upsizeMatchedIsNull ? true : null},
            ${typeof row.upsize_max_cap_snapshot === 'number' ? String(row.upsize_max_cap_snapshot) : null},
            ${typeof row.terms_fee_percent === 'number' ? String(row.terms_fee_percent) : null},
            ${termsFeeIsNull ? true : null},
            ${typeof row.terms_max_cap === 'number' ? String(row.terms_max_cap) : null},
            ${lockedIsNum ? String(row.locked_cashback) : null},
            ${lockedKind},
            ${lockedKind === 'raw' ? JSON.stringify(row.locked_cashback) : null}::jsonb,
            ${row.createdAt instanceof Date ? row.createdAt : null},
            ${updatedAtIsDate ? row.updatedAt : null},
            ${updatedAtKind},
            ${updatedAtKind === 'raw' ? JSON.stringify(row.updatedAt) : null}::jsonb,
            ${extra ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    },
    storeFeeRates: async (rows) => {
      for (const row of rows) {
        const idx = seqId++;
        const id = toHexId(row._id, 7000 + idx);

        const encodeNum = (key: string) => {
          const present = Object.prototype.hasOwnProperty.call(row, key);
          if (!present || row[key] === undefined) {
            return { val: null, stored: null, kind: null, raw: null };
          }
          const v = row[key];
          if (v === null) {
            return { val: null, stored: true, kind: 'null', raw: null };
          }
          if (typeof v === 'number' && Number.isFinite(v)) {
            return { val: String(v), stored: true, kind: 'number', raw: null };
          }
          return { val: null, stored: true, kind: 'text', raw: String(v) };
        };

        const sys = encodeNum('system');
        const maxCap = encodeNum('max_cap');
        const refPct = encodeNum('referral_bonus_percent');

        await exec().execute(pgSql`
          INSERT INTO ${feeRatesTable} (
            id,
            system,
            system_stored,
            system_kind,
            system_raw,
            max_cap,
            max_cap_stored,
            max_cap_kind,
            max_cap_raw,
            referral_bonus_percent,
            referral_bonus_percent_stored,
            referral_bonus_percent_kind,
            referral_bonus_percent_raw
          )
          VALUES (
            ${id},
            ${sys.val},
            ${sys.stored},
            ${sys.kind},
            ${sys.raw},
            ${maxCap.val},
            ${maxCap.stored},
            ${maxCap.kind},
            ${maxCap.raw},
            ${refPct.val},
            ${refPct.stored},
            ${refPct.kind},
            ${refPct.raw}
          )
        `);
      }
    },
    storeOffers: async (rows) => {
      for (const row of rows) {
        const idx = seqId++;
        const id = toHexId(row._id, 8000 + idx);
        const hasUpsizeNull =
          Object.prototype.hasOwnProperty.call(row, 'upsize_max_cap') &&
          row.upsize_max_cap === null;

        await exec().execute(pgSql`
          INSERT INTO ${offersTable} (
            id,
            offer_id,
            source,
            max_cap,
            upsize_max_cap,
            upsize_max_cap_is_null,
            upsize_start_date,
            upsize_end_date,
            upsize_start_time,
            upsize_end_time
          )
          VALUES (
            ${id},
            ${typeof row.offer_id === 'number' ? row.offer_id : 10000 + idx},
            ${typeof row.source === 'string' ? row.source : null},
            ${typeof row.max_cap === 'number' ? String(row.max_cap) : null},
            ${typeof row.upsize_max_cap === 'number' ? String(row.upsize_max_cap) : null},
            ${hasUpsizeNull ? true : null},
            ${typeof row.upsize_start_date === 'string' ? row.upsize_start_date : null},
            ${typeof row.upsize_end_date === 'string' ? row.upsize_end_date : null},
            ${typeof row.upsize_start_time === 'string' ? row.upsize_start_time : null},
            ${typeof row.upsize_end_time === 'string' ? row.upsize_end_time : null}
          )
        `);
      }
    },
  };
}

describePostgres(
  'PostgresReferralDigestsAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `ref_digests_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
      await pool.query(
        `CREATE OR REPLACE VIEW "${brokenSchema}".conversions AS SELECT 1 AS broken`,
      );
      await pool.query(
        `CREATE OR REPLACE VIEW "${brokenSchema}".fee_rates AS SELECT 1 AS broken`,
      );
      await pool.query(
        `CREATE OR REPLACE VIEW "${brokenSchema}".offers AS SELECT 1 AS broken`,
      );
    });

    afterAll(async () => {
      if (pool && brokenSchema) {
        await pool
          .query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`)
          .catch(() => undefined);
      }
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeReferralDigestsPortContract('postgres', () =>
      harness(() => pool, schema, brokenSchema),
    );
  },
);
