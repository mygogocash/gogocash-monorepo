import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

import { PostgresLegacyPurchaseAdapter } from './legacy-purchase.postgres.adapter';
import {
  describeLegacyPurchasePortContract,
  type LegacyPurchaseContractHarness,
} from './legacy-purchase.port.contract';
import {
  CONVERSION_SELECT_COLUMNS,
  mapConversionSqlRow,
  normalizeObjectIdHex,
} from './tasks-conversion.postgres';

type Row = Record<string, unknown>;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`);
  await pool.query(`CREATE SCHEMA "${brokenSchema}"`);
  await pool.query(
    `CREATE VIEW "${brokenSchema}".conversions AS
     SELECT 1 AS id WHERE 1 / 0 = 1`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".users AS
     SELECT 1 AS id WHERE 1 / 0 = 1`,
  );
}

const KNOWN_CONVERSION_KEYS = new Set([
  '_id',
  'conversion_id',
  'provider_conversion_id',
  'provider_account',
  'offer_id',
  'offer_name',
  'merchant_id',
  'source',
  'network_account',
  'aff_sub1',
  'user_id',
  'conversion_status',
  'datetime_conversion',
  'currency',
  'sale_amount',
  'payout',
  'add_point',
  'quest_synthetic_reward',
  'legacy_point_reconciliation_status',
  'legacy_point_reconciliation_version',
  'legacy_point_payout_key',
  'legacy_point_amount',
  'legacy_point_completed_at',
  'legacy_point_reversal_key',
  'legacy_point_reversed_at',
  'legacy_point_balance_only',
  'purchase_points_held_at',
  'purchase_points_hold_reason',
  'referral_bonus_dispatch_status',
  'referral_bonus_dispatch_outcome',
  'referral_bonus_dispatch_settled_at',
  'referral_bonus_dispatch_attempts',
  'referral_bonus_dispatch_last_error',
  'referral_bonus_dispatch_next_attempt_at',
  'referral_bonus_dispatch_percent',
  'createdAt',
  'updatedAt',
]);

const FORCED_NOT_NULL_KEYS = [
  'conversion_id',
  'offer_id',
  'offer_name',
  'merchant_id',
  'conversion_status',
  'datetime_conversion',
  'currency',
  'sale_amount',
  'payout',
];

function buildHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): LegacyPurchaseContractHarness {
  const adapter = new PostgresLegacyPurchaseAdapter(pool, schema);
  const brokenAdapter = new PostgresLegacyPurchaseAdapter(pool, brokenSchema);
  const conversionsTable = `"${schema}".conversions`;
  const usersTable = `"${schema}".users`;
  let syntheticConvSeq = -1000;

  return {
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => {
      await pool.query(`TRUNCATE ${conversionsTable}, ${usersTable} CASCADE`);
      syntheticConvSeq = -1000;
    },
    storeMembers: async (...rows: Row[]) => {
      for (const row of rows) {
        const idHex =
          normalizeObjectIdHex(row._id) ?? '000000000000000000000000';
        const nullKeys: string[] = [];
        for (const [k, v] of Object.entries(row)) {
          if (v === null) nullKeys.push(k);
        }

        const rawDisabled = row.disabled;
        const disabledBool =
          typeof rawDisabled === 'boolean' ? rawDisabled : null;
        const disabledKind =
          typeof rawDisabled === 'string'
            ? 'text'
            : rawDisabled === null
              ? 'null'
              : null;
        const disabledText =
          typeof rawDisabled === 'string' ? rawDisabled : null;

        const rawDeletion = row.deletion_scheduled_for;
        const deletionDate =
          rawDeletion instanceof Date ? rawDeletion.toISOString() : null;
        const deletionKind =
          typeof rawDeletion === 'string'
            ? 'text'
            : rawDeletion === null
              ? 'null'
              : null;
        const deletionText =
          typeof rawDeletion === 'string' ? rawDeletion : null;

        await pool.query(
          `INSERT INTO ${usersTable} (
            id, id_firebase, email, wallet_frozen, anonymized_at,
            deletion_scheduled_for, deletion_scheduled_for_kind, deletion_scheduled_for_text,
            disabled, disabled_kind, disabled_text, stored_null_keys
          ) VALUES (
            $1, $2, $3, $4, $5::timestamptz,
            $6::timestamptz, $7, $8,
            $9, $10, $11, $12::text[]
          )`,
          [
            idHex,
            typeof row.id_firebase === 'string' ? row.id_firebase : idHex,
            typeof row.email === 'string' ? row.email : null,
            typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null,
            row.anonymized_at instanceof Date
              ? row.anonymized_at.toISOString()
              : null,
            deletionDate,
            deletionKind,
            deletionText,
            disabledBool,
            disabledKind,
            disabledText,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    storePurchases: async (...rows: Row[]) => {
      for (const row of rows) {
        const idHex =
          normalizeObjectIdHex(row._id) ?? '000000000000000000000000';
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        const extra: Row = {};

        for (const k of FORCED_NOT_NULL_KEYS) {
          if (!(k in row) || row[k] === undefined) absentKeys.push(k);
        }
        for (const [k, v] of Object.entries(row)) {
          if (v === null) nullKeys.push(k);
          if (!KNOWN_CONVERSION_KEYS.has(k)) {
            extra[k] = v;
          }
        }

        const convIdNum =
          typeof row.conversion_id === 'number'
            ? row.conversion_id
            : syntheticConvSeq--;

        const saleIsNum = typeof row.sale_amount === 'number';
        const saleKind =
          'sale_amount' in row
            ? row.sale_amount === null
              ? 'null'
              : typeof row.sale_amount === 'string'
                ? 'text'
                : typeof row.sale_amount === 'number'
                  ? 'number'
                  : 'raw'
            : null;
        const saleRaw =
          'sale_amount' in row && !saleIsNum && row.sale_amount !== null
            ? JSON.stringify(row.sale_amount)
            : null;

        const payoutIsNum = typeof row.payout === 'number';
        const payoutKind =
          'payout' in row
            ? row.payout === null
              ? 'null'
              : typeof row.payout === 'string'
                ? 'text'
                : typeof row.payout === 'number'
                  ? 'number'
                  : 'raw'
            : null;
        const payoutRaw =
          'payout' in row && !payoutIsNum && row.payout !== null
            ? JSON.stringify(row.payout)
            : null;

        const addPointBool =
          typeof row.add_point === 'boolean' ? row.add_point : null;
        const addPointRaw =
          'add_point' in row &&
          typeof row.add_point !== 'boolean' &&
          row.add_point !== null
            ? JSON.stringify(row.add_point)
            : null;

        let legacyAmountNum: string | null = null;
        let legacyAmountIsNull: boolean | null = null;
        if ('legacy_point_amount' in row) {
          if (row.legacy_point_amount === null) {
            legacyAmountIsNull = true;
          } else if (typeof row.legacy_point_amount === 'number') {
            legacyAmountNum = String(row.legacy_point_amount);
          } else {
            extra.legacy_point_amount = row.legacy_point_amount;
          }
        }

        let payoutKeyText: string | null = null;
        if (
          'legacy_point_payout_key' in row &&
          row.legacy_point_payout_key !== null
        ) {
          if (typeof row.legacy_point_payout_key === 'string') {
            payoutKeyText = row.legacy_point_payout_key;
          } else {
            extra.legacy_point_payout_key = row.legacy_point_payout_key;
          }
        }

        const userIdHex = normalizeObjectIdHex(row.user_id);

        await pool.query(
          `INSERT INTO ${conversionsTable} (
            id, conversion_id, provider_conversion_id, provider_account,
            offer_id, offer_name, merchant_id, source, network_account,
            aff_sub1, user_id, user_id_kind, conversion_status,
            datetime_conversion, currency,
            sale_amount, sale_amount_kind, sale_amount_raw,
            payout, payout_kind, payout_raw,
            add_point, add_point_raw, quest_synthetic_reward,
            legacy_point_reconciliation_status, legacy_point_reconciliation_version,
            legacy_point_payout_key, legacy_point_amount, legacy_point_amount_is_null,
            legacy_point_completed_at, legacy_point_reversal_key, legacy_point_reversed_at,
            legacy_point_balance_only,
            purchase_points_held_at, purchase_points_hold_reason,
            referral_bonus_dispatch_status, referral_bonus_dispatch_outcome,
            referral_bonus_dispatch_settled_at, referral_bonus_dispatch_attempts,
            referral_bonus_dispatch_last_error, referral_bonus_dispatch_next_attempt_at,
            referral_bonus_dispatch_percent,
            created_at, updated_at, stored_absent_keys, stored_null_keys,
            raw_key_order, extra
          ) VALUES (
            $1, $2, $3, $4,
            $5, $6, $7, $8, $9,
            $10, $11, $12, $13,
            $14::timestamptz, $15,
            $16::numeric, $17, $18::jsonb,
            $19::numeric, $20, $21::jsonb,
            $22, $23::jsonb, $24,
            $25, $26,
            $27, $28::numeric, $29,
            $30::timestamptz, $31, $32::timestamptz,
            $33,
            $34::timestamptz, $35,
            $36, $37,
            $38::timestamptz, $39,
            $40, $41::timestamptz,
            $42::numeric,
            $43::timestamptz, $44::timestamptz, $45::text[], $46::text[],
            $47::jsonb, $48::jsonb
          )`,
          [
            idHex,
            String(convIdNum),
            typeof row.provider_conversion_id === 'string'
              ? row.provider_conversion_id
              : null,
            typeof row.provider_account === 'string'
              ? row.provider_account
              : null,
            String(typeof row.offer_id === 'number' ? row.offer_id : 0),
            typeof row.offer_name === 'string' ? row.offer_name : '',
            String(typeof row.merchant_id === 'number' ? row.merchant_id : 0),
            typeof row.source === 'string' ? row.source : null,
            typeof row.network_account === 'string'
              ? row.network_account
              : null,
            typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
            userIdHex,
            userIdHex ? 'objectid' : row.user_id === null ? 'null' : null,
            typeof row.conversion_status === 'string'
              ? row.conversion_status
              : '',
            row.datetime_conversion instanceof Date
              ? row.datetime_conversion.toISOString()
              : new Date(0).toISOString(),
            typeof row.currency === 'string' ? row.currency : 'THB',
            saleIsNum ? String(row.sale_amount) : '0',
            saleKind,
            saleRaw,
            payoutIsNum ? String(row.payout) : '0',
            payoutKind,
            payoutRaw,
            addPointBool,
            addPointRaw,
            typeof row.quest_synthetic_reward === 'boolean'
              ? row.quest_synthetic_reward
              : null,
            typeof row.legacy_point_reconciliation_status === 'string'
              ? row.legacy_point_reconciliation_status
              : null,
            typeof row.legacy_point_reconciliation_version === 'number'
              ? row.legacy_point_reconciliation_version
              : null,
            payoutKeyText,
            legacyAmountNum,
            legacyAmountIsNull,
            row.legacy_point_completed_at instanceof Date
              ? row.legacy_point_completed_at.toISOString()
              : null,
            typeof row.legacy_point_reversal_key === 'string'
              ? row.legacy_point_reversal_key
              : null,
            row.legacy_point_reversed_at instanceof Date
              ? row.legacy_point_reversed_at.toISOString()
              : null,
            typeof row.legacy_point_balance_only === 'boolean'
              ? row.legacy_point_balance_only
              : null,
            row.purchase_points_held_at instanceof Date
              ? row.purchase_points_held_at.toISOString()
              : null,
            typeof row.purchase_points_hold_reason === 'string'
              ? row.purchase_points_hold_reason
              : null,
            typeof row.referral_bonus_dispatch_status === 'string'
              ? row.referral_bonus_dispatch_status
              : null,
            typeof row.referral_bonus_dispatch_outcome === 'string'
              ? row.referral_bonus_dispatch_outcome
              : null,
            row.referral_bonus_dispatch_settled_at instanceof Date
              ? row.referral_bonus_dispatch_settled_at.toISOString()
              : null,
            typeof row.referral_bonus_dispatch_attempts === 'number'
              ? row.referral_bonus_dispatch_attempts
              : null,
            typeof row.referral_bonus_dispatch_last_error === 'string'
              ? row.referral_bonus_dispatch_last_error
              : null,
            row.referral_bonus_dispatch_next_attempt_at instanceof Date
              ? row.referral_bonus_dispatch_next_attempt_at.toISOString()
              : null,
            typeof row.referral_bonus_dispatch_percent === 'number'
              ? String(row.referral_bonus_dispatch_percent)
              : null,
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
            absentKeys.length > 0 ? absentKeys : null,
            nullKeys.length > 0 ? nullKeys : null,
            JSON.stringify(Object.keys(row)),
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },
    storedPurchases: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT ${CONVERSION_SELECT_COLUMNS}
         FROM ${conversionsTable}
         ORDER BY id ASC`,
      );
      return rows.map((r) => mapConversionSqlRow(r));
    },
  };
}

describePostgres(
  'PostgresLegacyPurchaseAdapter contract against PostgreSQL (#6403 Part 15)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('legacypurchase');
      brokenSchema = await server.createSchema('legacypurchasebroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeLegacyPurchasePortContract('PostgreSQL', () =>
      buildHarness(pool, schema, brokenSchema),
    );

    describe('unwritable connection behavior', () => {
      it('rejects cleanly when PostgreSQL cannot be reached', async () => {
        const downPool = {
          query: () => Promise.reject(new Error('connection closed')),
        } as unknown as Pool;
        const downPort = new PostgresLegacyPurchaseAdapter(downPool, schema);
        await expect(
          downPort.memberCreditState('6550f1510000000000000001'),
        ).rejects.toThrow('connection closed');
      });
    });
  },
);
