import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgTable, toPgPoolExecutor } from 'src/data-access/postgres/pg-sql';
import {
  parseIsoDateOrNull,
  utcCol,
} from 'src/involve/involve-deeplink.postgres';
import {
  insertQuestRow,
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  type QuestPgRow,
} from 'src/point/quest-postgres.mapper';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

import {
  CONVERSION_SELECT_COLUMNS,
  mapConversionSqlRow,
  normalizeObjectIdHex,
  toObjectId,
} from './tasks-conversion.postgres';
import {
  describeTasksPortContract,
  type TasksContractHarness,
} from './tasks.port.contract';
import { PostgresTasksAdapter } from './tasks.postgres.adapter';

type Row = Record<string, unknown>;

function randomObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`);
  await pool.query(`CREATE SCHEMA "${brokenSchema}"`);
  for (const table of [
    'conversions',
    'quest_conversion_transitions',
    'offers',
    'quests',
    'legacy_reward_manifests',
    'users',
    'fee_rates',
    'referralpayouts',
  ]) {
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${table} AS
       SELECT 1 AS id WHERE 1 / 0 = 1`,
    );
  }
}

const KNOWN_CONVERSION_KEYS = new Set([
  '_id',
  'conversion_id',
  'provider_conversion_id',
  'provider_account',
  'offer_id',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
  'offer_name',
  'market',
  'merchant_id',
  'source',
  'network_account',
  'aff_sub1',
  'user_id',
  'conversion_status',
  'partner_status',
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
  'referral_bonus_payout_key',
  'referral_bonus_source_conversion_id',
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
): TasksContractHarness {
  const adapter = new PostgresTasksAdapter(pool, schema);
  const brokenAdapter = new PostgresTasksAdapter(pool, brokenSchema);
  const conversionsTable = `"${schema}".conversions`;
  const transitionsTable = `"${schema}".quest_conversion_transitions`;
  const offersTable = `"${schema}".offers`;
  const questsTable = `"${schema}".quests`;
  const manifestsTable = `"${schema}".legacy_reward_manifests`;
  const usersTable = `"${schema}".users`;
  const feeRatesTable = `"${schema}".fee_rates`;
  const referralPayoutsTable = `"${schema}".referralpayouts`;
  const pgQuestsTable = pgTable('quests', schema);
  const pgDb = toPgPoolExecutor(pool);
  let syntheticConvSeq = -1000;

  return {
    supportsDuplicateConversionId: false,
    supportsAbsentTransitionQuarantined: false,
    updateStampField: 'updatedAt',
    questUpdateStampField: 'updatedAt',
    idOf: (hexId: string) => toObjectId(hexId),
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => {
      await pool.query(
        `TRUNCATE ${conversionsTable}, ${transitionsTable}, ${offersTable}, ${questsTable}, ${manifestsTable}, ${usersTable}, ${feeRatesTable}, ${referralPayoutsTable} CASCADE`,
      );
      syntheticConvSeq = -1000;
    },
    storeConversions: async (rows: Row[]) => {
      for (const row of rows) {
        const idHex = normalizeObjectIdHex(row._id) ?? randomObjectIdHex();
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

        const convIdIsNum = typeof row.conversion_id === 'number';
        const convIdNum = convIdIsNum
          ? (row.conversion_id as number)
          : syntheticConvSeq--;
        const convIdKind =
          'conversion_id' in row
            ? row.conversion_id === null
              ? 'null'
              : typeof row.conversion_id === 'string'
                ? 'string'
                : convIdIsNum
                  ? 'number'
                  : 'raw'
            : null;
        const convIdRaw =
          'conversion_id' in row && !convIdIsNum && row.conversion_id !== null
            ? JSON.stringify(row.conversion_id)
            : null;

        const saleIsNum = typeof row.sale_amount === 'number';
        const saleKind =
          'sale_amount' in row
            ? row.sale_amount === null
              ? 'null'
              : typeof row.sale_amount === 'string'
                ? 'text'
                : saleIsNum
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
                : payoutIsNum
                  ? 'number'
                  : 'raw'
            : null;
        const payoutRaw =
          'payout' in row && !payoutIsNum && row.payout !== null
            ? JSON.stringify(row.payout)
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
            id, conversion_id, conversion_id_kind, conversion_id_raw,
            provider_conversion_id, provider_account,
            offer_id, catalog_offer_id, catalog_offer_source,
            catalog_max_cap, catalog_currency, catalog_policy_version,
            offer_name, market, merchant_id, source, network_account,
            aff_sub1, user_id, user_id_kind,
            conversion_status, partner_status, datetime_conversion, currency,
            sale_amount, sale_amount_kind, sale_amount_raw,
            payout, payout_kind, payout_raw,
            add_point, quest_synthetic_reward,
            legacy_point_reconciliation_status, legacy_point_reconciliation_version,
            legacy_point_payout_key, legacy_point_amount, legacy_point_amount_is_null,
            legacy_point_completed_at, legacy_point_reversal_key, legacy_point_reversed_at,
            legacy_point_balance_only,
            purchase_points_held_at, purchase_points_hold_reason,
            referral_bonus_payout_key, referral_bonus_source_conversion_id,
            referral_bonus_dispatch_status, referral_bonus_dispatch_outcome,
            referral_bonus_dispatch_settled_at, referral_bonus_dispatch_attempts,
            referral_bonus_dispatch_last_error, referral_bonus_dispatch_next_attempt_at,
            referral_bonus_dispatch_percent,
            created_at, updated_at, stored_absent_keys, stored_null_keys,
            raw_key_order, extra
          ) VALUES (
            $1, $2, $3, $4::jsonb,
            $5, $6,
            $7, $8, $9,
            $10::numeric, $11, $12,
            $13, $14, $15, $16, $17,
            $18, $19, $20,
            $21, $22, $23::timestamptz, $24,
            $25::numeric, $26, $27::jsonb,
            $28::numeric, $29, $30::jsonb,
            $31, $32,
            $33, $34,
            $35, $36::numeric, $37,
            $38::timestamptz, $39, $40::timestamptz,
            $41,
            $42::timestamptz, $43,
            $44, $45,
            $46, $47,
            $48::timestamptz, $49,
            $50, $51::timestamptz,
            $52::numeric,
            $53::timestamptz, $54::timestamptz, $55::text[], $56::text[],
            $57::jsonb, $58::jsonb
          )`,
          [
            idHex,
            String(convIdNum),
            convIdKind,
            convIdRaw,
            typeof row.provider_conversion_id === 'string'
              ? row.provider_conversion_id
              : null,
            typeof row.provider_account === 'string'
              ? row.provider_account
              : null,
            String(typeof row.offer_id === 'number' ? row.offer_id : 0),
            typeof row.catalog_offer_id === 'number'
              ? String(row.catalog_offer_id)
              : null,
            typeof row.catalog_offer_source === 'string'
              ? row.catalog_offer_source
              : null,
            typeof row.catalog_max_cap === 'number'
              ? String(row.catalog_max_cap)
              : null,
            typeof row.catalog_currency === 'string'
              ? row.catalog_currency
              : null,
            typeof row.catalog_policy_version === 'number'
              ? row.catalog_policy_version
              : null,
            typeof row.offer_name === 'string' ? row.offer_name : '',
            typeof row.market === 'string' ? row.market : null,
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
            typeof row.partner_status === 'string' ? row.partner_status : null,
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
            typeof row.add_point === 'boolean' ? row.add_point : null,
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
            typeof row.referral_bonus_payout_key === 'string'
              ? row.referral_bonus_payout_key
              : null,
            typeof row.referral_bonus_source_conversion_id === 'number'
              ? String(row.referral_bonus_source_conversion_id)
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
    storeTransitions: async (rows: Row[]) => {
      for (const row of rows) {
        const idHex = normalizeObjectIdHex(row._id) ?? randomObjectIdHex();
        const tid = String(row.transition_id ?? randomObjectIdHex());
        await pool.query(
          `INSERT INTO ${transitionsTable} (
            id, transition_id, source, provider_account, provider_conversion_id,
            transition_version, to_status, event_type, occurred_at,
            ordering_key, payload_hash, current, quarantined
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9::timestamptz,
            $10, $11, $12::jsonb, $13
          )`,
          [
            idHex,
            tid,
            String(row.source ?? 'involve'),
            String(row.provider_account ?? 'th'),
            String(row.provider_conversion_id ?? ''),
            Number(row.transition_version ?? 1),
            String(row.to_status ?? 'approved'),
            String(row.event_type ?? 'approved'),
            row.occurred_at instanceof Date
              ? row.occurred_at.toISOString()
              : new Date(0).toISOString(),
            String(row.ordering_key ?? tid),
            String(row.payload_hash ?? '0'.repeat(64)),
            JSON.stringify(row.current ?? {}),
            typeof row.quarantined === 'boolean' ? row.quarantined : false,
          ],
        );
      }
    },
    storedConversion: async (hexId: string) => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT ${CONVERSION_SELECT_COLUMNS}
         FROM ${conversionsTable}
         WHERE id = $1`,
        [hexId.toLowerCase()],
      );
      return rows[0] ? mapConversionSqlRow(rows[0]) : null;
    },
    storedConversions: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT ${CONVERSION_SELECT_COLUMNS}
         FROM ${conversionsTable}
         ORDER BY id ASC`,
      );
      return rows.map((r) => mapConversionSqlRow(r));
    },
    changeConversion: async (hexId: string, fields: Row) => {
      if ('conversion_status' in fields) {
        await pool.query(
          `UPDATE ${conversionsTable}
           SET conversion_status = $2, updated_at = NOW()
           WHERE id = $1`,
          [hexId.toLowerCase(), String(fields.conversion_status)],
        );
      }
    },
    storeQuests: async (rows: Row[]) => {
      for (const row of rows) {
        await insertQuestRow(pgDb, pgQuestsTable, row);
      }
    },
    storedQuest: async (hexId: string) => {
      const { rows } = await pool.query<QuestPgRow>(
        `SELECT ${QUEST_SELECT_COLUMNS.sqlText}
         FROM ${questsTable}
         WHERE id = $1`,
        [hexId.toLowerCase()],
      );
      return rows[0] ? rowToQuest(rows[0]) : null;
    },
    questRecord: async (hexId: string) => {
      const { rows } = await pool.query<QuestPgRow>(
        `SELECT ${QUEST_SELECT_COLUMNS.sqlText}
         FROM ${questsTable}
         WHERE id = $1`,
        [hexId.toLowerCase()],
      );
      return rows[0] ? rowToQuest(rows[0]) : null;
    },
    storeManifests: async (rows: Row[]) => {
      for (const row of rows) {
        const idHex = normalizeObjectIdHex(row._id) ?? randomObjectIdHex();
        const questHex =
          normalizeObjectIdHex(row.quest_id) ?? '000000000000000000000000';
        await pool.query(
          `INSERT INTO ${manifestsTable} (
            id, manifest_key, quest_id, reward_type,
            reconciliation_version, status, recipients,
            manifest_hash, quest_config_checksum, completed_at,
            reviewed_by, review_reference, resolution_evidence_checksum, no_recipient_reason
          ) VALUES (
            $1, $2, $3, $4,
            $5, $6, $7::jsonb,
            $8, $9, $10::timestamptz,
            $11, $12, $13, $14
          )`,
          [
            idHex,
            String(row.manifest_key),
            questHex,
            String(row.reward_type ?? 'special-next-round'),
            Number(row.reconciliation_version ?? 1),
            String(row.status ?? 'ready'),
            JSON.stringify(row.recipients ?? []),
            String(row.manifest_hash ?? ''),
            String(row.quest_config_checksum ?? ''),
            row.completed_at instanceof Date
              ? row.completed_at.toISOString()
              : null,
            typeof row.reviewed_by === 'string' ? row.reviewed_by : null,
            typeof row.review_reference === 'string'
              ? row.review_reference
              : null,
            typeof row.resolution_evidence_checksum === 'string'
              ? row.resolution_evidence_checksum
              : null,
            typeof row.no_recipient_reason === 'string'
              ? row.no_recipient_reason
              : null,
          ],
        );
      }
    },
    storedManifest: async (key: string) => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, manifest_key, quest_id, reward_type,
                reconciliation_version, status, recipients,
                manifest_hash, quest_config_checksum,
                ${utcCol('completed_at')}, reviewed_by, review_reference,
                resolution_evidence_checksum, no_recipient_reason,
                ${utcCol('created_at')}, ${utcCol('updated_at')}
         FROM ${manifestsTable}
         WHERE manifest_key = $1`,
        [key],
      );
      const row = rows[0];
      if (!row) return null;
      const out: Row = {
        _id: toObjectId(String(row.id)),
        manifest_key: row.manifest_key,
        quest_id: toObjectId(String(row.quest_id)),
        reward_type: row.reward_type,
        reconciliation_version: Number(row.reconciliation_version),
        status: row.status,
        recipients: row.recipients,
        manifest_hash: row.manifest_hash,
        quest_config_checksum: row.quest_config_checksum,
      };
      const completedAt = parseIsoDateOrNull(row.completed_at);
      if (completedAt !== null) out.completed_at = completedAt;
      if (row.reviewed_by !== null) out.reviewed_by = row.reviewed_by;
      if (row.review_reference !== null)
        out.review_reference = row.review_reference;
      if (row.resolution_evidence_checksum !== null) {
        out.resolution_evidence_checksum = row.resolution_evidence_checksum;
      }
      if (row.no_recipient_reason !== null) {
        out.no_recipient_reason = row.no_recipient_reason;
      }
      const createdAt = parseIsoDateOrNull(row.created_at);
      if (createdAt !== null) out.createdAt = createdAt;
      const updatedAt = parseIsoDateOrNull(row.updated_at);
      if (updatedAt !== null) out.updatedAt = updatedAt;
      return out;
    },
    storeMembers: async (rows: Row[]) => {
      for (const row of rows) {
        const idHex = normalizeObjectIdHex(row._id) ?? randomObjectIdHex();
        const nullKeys: string[] = [];
        for (const [k, v] of Object.entries(row)) {
          if (v === null) nullKeys.push(k);
        }
        const mergedHex = normalizeObjectIdHex(row.merged_into_user_id);
        await pool.query(
          `INSERT INTO ${usersTable} (
            id, id_firebase, email, username, wallet_frozen, disabled,
            referred_by, referral_bonus_eligible, merged_into_user_id,
            created_at, stored_null_keys
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9,
            $10::timestamptz, $11::text[]
          )`,
          [
            idHex,
            typeof row.id_firebase === 'string' ? row.id_firebase : idHex,
            typeof row.email === 'string' ? row.email : null,
            typeof row.username === 'string' ? row.username : null,
            typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null,
            typeof row.disabled === 'boolean' ? row.disabled : null,
            normalizeObjectIdHex(row.referred_by) ??
              (typeof row.referred_by === 'string' ? row.referred_by : null),
            typeof row.referral_bonus_eligible === 'boolean'
              ? row.referral_bonus_eligible
              : null,
            mergedHex,
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    storeOffers: async (rows: Row[]) => {
      for (const row of rows) {
        const idHex = normalizeObjectIdHex(row._id) ?? randomObjectIdHex();
        const nullKeys: string[] = [];
        for (const [k, v] of Object.entries(row)) {
          if (v === null) nullKeys.push(k);
        }
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, offer_id, source, offer_name, max_cap, upsize_max_cap,
            stored_null_keys
          ) VALUES (
            $1, $2, $3, $4, $5::numeric, $6::numeric, $7::text[]
          )`,
          [
            idHex,
            typeof row.offer_id === 'number' ? String(row.offer_id) : null,
            typeof row.source === 'string' ? row.source : null,
            typeof row.offer_name === 'string' ? row.offer_name : null,
            typeof row.max_cap === 'number' ? String(row.max_cap) : null,
            typeof row.upsize_max_cap === 'number'
              ? String(row.upsize_max_cap)
              : null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    storeFeeRates: async (rows: Row[]) => {
      for (const row of rows) {
        const idHex = normalizeObjectIdHex(row._id) ?? randomObjectIdHex();
        await pool.query(
          `INSERT INTO ${feeRatesTable} (
            id, system, system_stored, max_cap, max_cap_stored,
            referral_bonus_percent, referral_bonus_percent_stored
          ) VALUES (
            $1, $2::numeric, $3, $4::numeric, $5, $6::numeric, $7
          )`,
          [
            idHex,
            typeof row.system === 'number' ? String(row.system) : null,
            'system' in row ? true : null,
            typeof row.max_cap === 'number' ? String(row.max_cap) : null,
            'max_cap' in row ? true : null,
            typeof row.referral_bonus_percent === 'number'
              ? String(row.referral_bonus_percent)
              : null,
            'referral_bonus_percent' in row ? true : null,
          ],
        );
      }
    },
    storedReferralPayouts: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, referrer_id, referee_id, source_conversion_id,
                source_payout_key, source_amount, source_net_cashback,
                percent, bonus_amount, idempotency_key,
                ${utcCol('voided_at')}, ${utcCol('paid_at')},
                ${utcCol('created_at')}, ${utcCol('updated_at')}
         FROM ${referralPayoutsTable}
         ORDER BY id ASC`,
      );
      return rows.map((r) => {
        const out: Row = {
          _id: toObjectId(String(r.id)),
          referrer_id: toObjectId(String(r.referrer_id)),
          referee_id: toObjectId(String(r.referee_id)),
          source_conversion_id: Number(r.source_conversion_id),
          source_payout_key: r.source_payout_key,
          source_amount: Number(r.source_amount),
          percent: Number(r.percent),
          bonus_amount: Number(r.bonus_amount),
          idempotency_key: r.idempotency_key,
        };
        if (r.source_net_cashback !== null) {
          out.source_net_cashback = Number(r.source_net_cashback);
        }
        const voidedAt = parseIsoDateOrNull(r.voided_at);
        if (voidedAt !== null) out.voided_at = voidedAt;
        const paidAt = parseIsoDateOrNull(r.paid_at);
        if (paidAt !== null) out.paid_at = paidAt;
        const createdAt = parseIsoDateOrNull(r.created_at);
        if (createdAt !== null) out.createdAt = createdAt;
        const updatedAt = parseIsoDateOrNull(r.updated_at);
        if (updatedAt !== null) out.updatedAt = updatedAt;
        return out;
      });
    },
  };
}

describePostgres(
  'PostgresTasksAdapter contract against PostgreSQL (#6401 Part 10)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('tasksport');
      brokenSchema = await server.createSchema('tasksportbroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeTasksPortContract('PostgreSQL', () =>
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

      describeTasksPortContract('PostgreSQL America/New_York', () =>
        buildHarness(zonePool, schema, brokenSchema),
      );
    });

    describe('unwritable connection behavior', () => {
      it('rejects cleanly when PostgreSQL cannot be reached', async () => {
        const downPool = {
          query: () => Promise.reject(new Error('connection closed')),
        } as unknown as Pool;
        const downPort = new PostgresTasksAdapter(downPool, schema);
        await expect(downPort.pendingPartnerConversionIds()).rejects.toThrow(
          'connection closed',
        );
      });
    });
  },
);
