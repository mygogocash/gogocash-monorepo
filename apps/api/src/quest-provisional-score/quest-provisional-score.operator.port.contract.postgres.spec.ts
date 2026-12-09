import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  PgSqlFragment,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  PostgresTransactionAdapter,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  canarySeed,
  describeOperatorEvidenceContract,
  OPERATOR_EVIDENCE_COLLECTIONS,
  type OperatorEvidenceHarness,
  type SeedCollection,
} from './quest-provisional-score.operator.port.contract';
import { PostgresQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-provisional-score operator postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;
type Queryable = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>;
};
let seedSeq = 1;

function toFragment(sql: string, values: unknown[]): PgSqlFragment {
  const tokens = sql.split(/\$(\d+)\b/);
  const strings: string[] = [];
  const params: unknown[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    strings.push(tokens[i]);
    if (i + 1 < tokens.length) {
      const idx = Number(tokens[i + 1]) - 1;
      params.push(values[idx]);
    }
  }
  return new PgSqlFragment(strings, params);
}

function executorQueryable(executor: PgQueryExecutor): Queryable {
  return {
    query: async (sql, values = []) => ({
      rows: await executor.query<Row>(toFragment(sql, values)),
    }),
  };
}

const OPERATOR_TABLES = [
  'users',
  'user_mycashback_links',
  'conversions',
  'points',
  'withdraws',
  'user_mycashbacks',
  'offers',
  'quests',
  'quest_conversion_score_states',
  'quest_conversion_score_events',
  'quest_user_score_projections',
] as const;

const COLLECTION_TABLE: Record<
  keyof typeof OPERATOR_EVIDENCE_COLLECTIONS,
  string
> = {
  users: 'users',
  conversions: 'conversions',
  points: 'points',
  withdraws: 'withdraws',
  usermycashbacks: 'user_mycashbacks',
  offers: 'offers',
  projections: 'quest_user_score_projections',
  quests: 'quests',
  states: 'quest_conversion_score_states',
  events: 'quest_conversion_score_events',
};

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function tryHexId(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return null;
}

function toJsonRaw(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString().toLowerCase() };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonRaw(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = toJsonRaw(v);
    }
    return out;
  }
  return value;
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function scalarKind(value: unknown): string {
  if (value === null) return 'null';
  if (value instanceof Types.ObjectId) return 'objectid';
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function parsePgDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value : new Date(String(value));
}

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

async function createBrokenOperatorViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  for (const table of OPERATOR_TABLES) {
    await pool.query(`
      CREATE VIEW "${brokenSchema}"."${table}" AS
      SELECT * FROM "${schema}"."${table}" WHERE (1 / 0) = 0
      UNION ALL
      SELECT * FROM "${schema}"."${table}" WHERE false;
    `);
  }
}

async function insertSeedRow(
  db: Queryable,
  schema: string,
  collection: string,
  row: Row,
): Promise<void> {
  const idHex = hexId(row._id);

  switch (collection) {
    case 'users': {
      const nulls: string[] = [];
      for (const field of [
        'wallet_frozen',
        'wallet_frozen_at',
        'withdraw_lock_seq',
        'mycashback_linked_ids',
      ]) {
        if (row[field] === null) nulls.push(field);
      }
      const hasLinked = Object.prototype.hasOwnProperty.call(
        row,
        'mycashback_linked_ids',
      );
      const linkedKind = hasLinked
        ? scalarKind(row.mycashback_linked_ids)
        : null;
      const linkedRaw = hasLinked
        ? JSON.stringify(toJsonRaw(row.mycashback_linked_ids))
        : null;

      await db.query(
        `
        INSERT INTO "${schema}".users (
          id, id_firebase, wallet_frozen, wallet_frozen_at, withdraw_lock_seq,
          mycashback_linked_ids_kind, mycashback_linked_ids_raw, stored_null_keys
        ) VALUES (
          $1, $2, $3, $4::timestamptz, $5::bigint,
          $6, $7::jsonb, $8::text[]
        )
        `,
        [
          idHex,
          typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${idHex}`,
          typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null,
          isoOrNull(row.wallet_frozen_at),
          typeof row.withdraw_lock_seq === 'number'
            ? row.withdraw_lock_seq
            : null,
          linkedKind,
          linkedRaw,
          nulls.length > 0 ? nulls : null,
        ],
      );
      return;
    }

    case 'conversions': {
      const seq = seedSeq++;
      const nulls: string[] = [];
      const absents: string[] = [];
      const trackedFields = [
        'user_id',
        'conversion_id',
        'offer_id',
        'merchant_id',
        'conversion_status',
        'currency',
        'sale_amount',
        'payout',
        'add_point',
        'flagged',
        'flag_reason',
        'legacy_point_amount',
        'legacy_point_reconciliation_status',
        'legacy_point_payout_key',
        'legacy_point_reversal_key',
        'updatedAt',
      ];
      for (const field of trackedFields) {
        if (!Object.prototype.hasOwnProperty.call(row, field)) {
          absents.push(field);
        } else if (row[field] === null) {
          nulls.push(field);
        }
      }

      const userIdHex = tryHexId(row.user_id);
      const userIdKind = Object.prototype.hasOwnProperty.call(row, 'user_id')
        ? scalarKind(row.user_id)
        : null;
      const userIdRaw = Object.prototype.hasOwnProperty.call(row, 'user_id')
        ? JSON.stringify(toJsonRaw(row.user_id))
        : null;

      let dtScalar: string = '1970-01-01T00:00:00.000Z';
      let dtKind: string | null = null;
      let dtRaw: string | null = null;
      if (Object.prototype.hasOwnProperty.call(row, 'datetime_conversion')) {
        const dt = row.datetime_conversion;
        if (Array.isArray(dt)) {
          dtKind = 'array';
          dtRaw = JSON.stringify(
            dt.map((d) => (d instanceof Date ? d.toISOString() : String(d))),
          );
        } else if (dt instanceof Date) {
          dtKind = 'date';
          dtScalar = dt.toISOString();
        } else {
          dtKind = scalarKind(dt);
          dtRaw = JSON.stringify(toJsonRaw(dt));
        }
      }

      const convIdVal =
        typeof row.conversion_id === 'number'
          ? row.conversion_id
          : 900000 + seq;
      const saleNum =
        typeof row.sale_amount === 'number'
          ? row.sale_amount
          : typeof row.sale_amount === 'string' && row.sale_amount.trim() !== ''
            ? Number(row.sale_amount)
            : 0;
      const payoutNum =
        typeof row.payout === 'number'
          ? row.payout
          : typeof row.payout === 'string' && row.payout.trim() !== ''
            ? Number(row.payout)
            : 0;

      const hasProp = (k: string) =>
        Object.prototype.hasOwnProperty.call(row, k);

      await db.query(
        `
        INSERT INTO "${schema}".conversions (
          id, conversion_id, conversion_id_kind, conversion_id_raw,
          offer_id, offer_name, merchant_id,
          source, network_account, provider_conversion_id, provider_account,
          user_id, user_id_kind, user_id_raw,
          merged_from_user_id,
          conversion_status, conversion_status_raw,
          datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
          currency,
          sale_amount, sale_amount_kind, sale_amount_raw,
          payout, payout_kind, payout_raw,
          add_point, add_point_raw,
          legacy_point_amount, legacy_point_amount_is_null,
          legacy_point_reconciliation_status, legacy_point_payout_key, legacy_point_reversal_key,
          flagged, flag_reason, admin_flag_reason_flagged, quest_synthetic_reward,
          lifecycle_transition_version, lifecycle_transition_id, lifecycle_occurred_at,
          created_at, updated_at, updated_at_kind, updated_at_raw,
          stored_null_keys, stored_absent_keys
        ) VALUES (
          $1, $2::bigint, $3, $4::jsonb,
          $5::bigint, $6, $7::bigint,
          $8, $9, $10, $11,
          $12, $13, $14::jsonb,
          $15,
          $16, $17::jsonb,
          $18::timestamptz, $19, $20::jsonb,
          $21,
          $22::numeric, $23, $24::jsonb,
          $25::numeric, $26, $27::jsonb,
          $28, $29::jsonb,
          $30::numeric, $31,
          $32, $33, $34,
          $35, $36, $37, $38,
          $39::bigint, $40, $41::timestamptz,
          $42::timestamptz, $43::timestamptz, $44, $45::jsonb,
          $46::text[], $47::text[]
        )
        `,
        [
          idHex,
          convIdVal,
          hasProp('conversion_id') ? scalarKind(row.conversion_id) : null,
          hasProp('conversion_id')
            ? JSON.stringify(toJsonRaw(row.conversion_id))
            : null,
          typeof row.offer_id === 'number' ? row.offer_id : 1,
          typeof row.offer_name === 'string' ? row.offer_name : 'Shop',
          typeof row.merchant_id === 'number' ? row.merchant_id : 8,
          typeof row.source === 'string' ? row.source : null,
          typeof row.network_account === 'string' ? row.network_account : null,
          typeof row.provider_conversion_id === 'string'
            ? row.provider_conversion_id
            : null,
          typeof row.provider_account === 'string'
            ? row.provider_account
            : null,
          userIdHex,
          userIdKind,
          userIdRaw,
          tryHexId(row.merged_from_user_id),
          typeof row.conversion_status === 'string'
            ? row.conversion_status
            : 'pending',
          hasProp('conversion_status')
            ? JSON.stringify(toJsonRaw(row.conversion_status))
            : null,
          dtScalar,
          dtKind,
          dtRaw,
          typeof row.currency === 'string' ? row.currency : 'THB',
          Number.isFinite(saleNum) ? saleNum : 0,
          hasProp('sale_amount') ? scalarKind(row.sale_amount) : null,
          hasProp('sale_amount')
            ? JSON.stringify(toJsonRaw(row.sale_amount))
            : null,
          Number.isFinite(payoutNum) ? payoutNum : 0,
          hasProp('payout') ? scalarKind(row.payout) : null,
          hasProp('payout') ? JSON.stringify(toJsonRaw(row.payout)) : null,
          typeof row.add_point === 'boolean' ? row.add_point : null,
          hasProp('add_point')
            ? JSON.stringify(toJsonRaw(row.add_point))
            : null,
          typeof row.legacy_point_amount === 'number'
            ? row.legacy_point_amount
            : null,
          row.legacy_point_amount === null ? true : null,
          typeof row.legacy_point_reconciliation_status === 'string'
            ? row.legacy_point_reconciliation_status
            : null,
          typeof row.legacy_point_payout_key === 'string'
            ? row.legacy_point_payout_key
            : null,
          typeof row.legacy_point_reversal_key === 'string'
            ? row.legacy_point_reversal_key
            : null,
          typeof row.flagged === 'boolean' ? row.flagged : null,
          typeof row.flag_reason === 'string' ? row.flag_reason : null,
          typeof row.admin_flag_reason_flagged === 'boolean'
            ? row.admin_flag_reason_flagged
            : null,
          typeof row.quest_synthetic_reward === 'boolean'
            ? row.quest_synthetic_reward
            : null,
          typeof row.lifecycle_transition_version === 'number'
            ? row.lifecycle_transition_version
            : null,
          typeof row.lifecycle_transition_id === 'string'
            ? row.lifecycle_transition_id
            : null,
          isoOrNull(row.lifecycle_occurred_at),
          isoOrNull(row.createdAt),
          isoOrNull(row.updatedAt),
          hasProp('updatedAt') ? scalarKind(row.updatedAt) : null,
          hasProp('updatedAt')
            ? JSON.stringify(toJsonRaw(row.updatedAt))
            : null,
          nulls.length > 0 ? nulls : null,
          absents.length > 0 ? absents : null,
        ],
      );
      return;
    }

    case 'points': {
      const nulls: string[] = [];
      const absents: string[] = [];
      for (const field of [
        'conversion_id',
        'point',
        'type',
        'action',
        'idempotency_key',
        'createdAt',
        'updatedAt',
      ]) {
        if (!Object.prototype.hasOwnProperty.call(row, field)) {
          absents.push(field);
        } else if (row[field] === null) {
          nulls.push(field);
        }
      }

      const userHex = tryHexId(row.user_id);
      const userKind = userHex ? 'objectid' : 'string';
      const userId = userHex ?? String(row.user_id ?? '');
      const extra: Record<string, unknown> = {};
      if (
        Object.prototype.hasOwnProperty.call(row, 'conversion_id') &&
        row.conversion_id !== null &&
        typeof row.conversion_id !== 'number'
      ) {
        extra.conversion_id = toJsonRaw(row.conversion_id);
      }
      if (
        Object.prototype.hasOwnProperty.call(row, 'updatedAt') &&
        row.updatedAt !== null &&
        !(row.updatedAt instanceof Date)
      ) {
        extra.updatedAt = toJsonRaw(row.updatedAt);
      }

      await db.query(
        `
        INSERT INTO "${schema}".points (
          id, user_id, user_id_kind, conversion_id,
          point, point_kind, point_raw,
          type, type_raw, action, idempotency_key,
          created_at, created_at_kind, created_at_raw, updated_at,
          stored_null_keys, stored_absent_keys, extra
        ) VALUES (
          $1, $2, $3, $4::double precision,
          $5::double precision, $6, $7::jsonb,
          $8, $9::jsonb, $10, $11,
          $12::timestamptz, $13, $14::jsonb, $15::timestamptz,
          $16::text[], $17::text[], $18::jsonb
        )
        `,
        [
          idHex,
          userId,
          userKind,
          typeof row.conversion_id === 'number' ? row.conversion_id : null,
          typeof row.point === 'number' ? row.point : 0,
          Object.prototype.hasOwnProperty.call(row, 'point')
            ? scalarKind(row.point)
            : null,
          Object.prototype.hasOwnProperty.call(row, 'point')
            ? JSON.stringify(toJsonRaw(row.point))
            : null,
          typeof row.type === 'string' ? row.type : 'add',
          Object.prototype.hasOwnProperty.call(row, 'type')
            ? JSON.stringify(toJsonRaw(row.type))
            : null,
          typeof row.action === 'string' ? row.action : 'purchase',
          typeof row.idempotency_key === 'string' ? row.idempotency_key : null,
          isoOrNull(row.createdAt),
          Object.prototype.hasOwnProperty.call(row, 'createdAt')
            ? scalarKind(row.createdAt)
            : null,
          Object.prototype.hasOwnProperty.call(row, 'createdAt')
            ? JSON.stringify(toJsonRaw(row.createdAt))
            : null,
          isoOrNull(row.updatedAt),
          nulls.length > 0 ? nulls : null,
          absents.length > 0 ? absents : null,
          Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        ],
      );
      return;
    }

    case 'withdraws': {
      const nulls: string[] = [];
      const absents: string[] = [];
      for (const field of [
        'user_id',
        'conversion_id',
        'status',
        'amount_total',
        'amount_net',
        'percent_fee',
        'currency',
        'withdraw_mode',
        'idempotency_key',
        'mycashback_id',
        'mycashback_voided_at',
        'createdAt',
        'updatedAt',
      ]) {
        if (!Object.prototype.hasOwnProperty.call(row, field)) {
          absents.push(field);
        } else if (row[field] === null) {
          nulls.push(field);
        }
      }

      const hasProp = (k: string) =>
        Object.prototype.hasOwnProperty.call(row, k);
      const extra: Record<string, unknown> = {};
      let convIdsCol: number[] = [];
      if (hasProp('conversion_id') && row.conversion_id !== null) {
        if (
          Array.isArray(row.conversion_id) &&
          row.conversion_id.every(
            (v) => typeof v === 'number' && Number.isInteger(v),
          )
        ) {
          convIdsCol = row.conversion_id as number[];
        } else {
          extra.conversion_id = toJsonRaw(row.conversion_id);
        }
      }

      let mcbCol: string[] | null = null;
      if (hasProp('mycashback_id') && row.mycashback_id !== null) {
        if (
          Array.isArray(row.mycashback_id) &&
          row.mycashback_id.every(
            (v) => v instanceof Types.ObjectId || typeof v === 'string',
          )
        ) {
          mcbCol = row.mycashback_id.map((v) =>
            v instanceof Types.ObjectId
              ? v.toHexString().toLowerCase()
              : String(v),
          );
        } else {
          extra.mycashback_id = toJsonRaw(row.mycashback_id);
        }
      }
      if (
        hasProp('mycashback_voided_at') &&
        row.mycashback_voided_at !== null &&
        !(row.mycashback_voided_at instanceof Date)
      ) {
        extra.mycashback_voided_at = toJsonRaw(row.mycashback_voided_at);
      }

      await db.query(
        `
        INSERT INTO "${schema}".withdraws (
          id, user_id, user_id_kind, user_id_raw,
          conversion_id,
          status, status_kind, status_raw,
          amount_total, amount_total_raw,
          amount_net, amount_net_kind, amount_net_raw,
          percent_fee, percent_fee_raw,
          currency, currency_kind, currency_raw,
          method, withdraw_mode, idempotency_key,
          mycashback_id, mycashback_voided_at,
          created_at, created_at_kind, created_at_raw,
          updated_at, updated_at_kind, updated_at_raw,
          stored_null_keys, stored_absent_keys, extra
        ) VALUES (
          $1, $2, $3, $4::jsonb,
          $5::bigint[],
          $6, $7, $8::jsonb,
          $9::numeric, $10::jsonb,
          $11::numeric, $12, $13::jsonb,
          $14::numeric, $15::jsonb,
          $16, $17, $18::jsonb,
          $19, $20, $21,
          $22::text[], $23::timestamptz,
          $24::timestamptz, $25, $26::jsonb,
          $27::timestamptz, $28, $29::jsonb,
          $30::text[], $31::text[], $32::jsonb
        )
        `,
        [
          idHex,
          hexId(row.user_id),
          hasProp('user_id') ? scalarKind(row.user_id) : null,
          hasProp('user_id') ? JSON.stringify(toJsonRaw(row.user_id)) : null,
          convIdsCol,
          typeof row.status === 'string' ? row.status : 'pending',
          hasProp('status') ? scalarKind(row.status) : null,
          hasProp('status') ? JSON.stringify(toJsonRaw(row.status)) : null,
          typeof row.amount_total === 'number' ? row.amount_total : 0,
          hasProp('amount_total')
            ? JSON.stringify(toJsonRaw(row.amount_total))
            : null,
          typeof row.amount_net === 'number' ? row.amount_net : 0,
          hasProp('amount_net') ? scalarKind(row.amount_net) : null,
          hasProp('amount_net')
            ? JSON.stringify(toJsonRaw(row.amount_net))
            : null,
          typeof row.percent_fee === 'number' ? row.percent_fee : 0,
          hasProp('percent_fee')
            ? JSON.stringify(toJsonRaw(row.percent_fee))
            : null,
          typeof row.currency === 'string' ? row.currency : 'THB',
          hasProp('currency') ? scalarKind(row.currency) : null,
          hasProp('currency') ? JSON.stringify(toJsonRaw(row.currency)) : null,
          typeof row.method === 'string' ? row.method : 'bank',
          typeof row.withdraw_mode === 'string' ? row.withdraw_mode : null,
          typeof row.idempotency_key === 'string' ? row.idempotency_key : null,
          mcbCol,
          isoOrNull(row.mycashback_voided_at),
          isoOrNull(row.createdAt),
          hasProp('createdAt') ? scalarKind(row.createdAt) : null,
          hasProp('createdAt')
            ? JSON.stringify(toJsonRaw(row.createdAt))
            : null,
          isoOrNull(row.updatedAt),
          hasProp('updatedAt') ? scalarKind(row.updatedAt) : null,
          hasProp('updatedAt')
            ? JSON.stringify(toJsonRaw(row.updatedAt))
            : null,
          nulls.length > 0 ? nulls : null,
          absents.length > 0 ? absents : null,
          Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        ],
      );
      return;
    }

    case 'usermycashbacks': {
      const absents: string[] = [];
      for (const field of [
        'buyer_id',
        'balance',
        'binded',
        'banned',
        'banned_note',
        'createdAt',
        'updatedAt',
      ]) {
        if (!Object.prototype.hasOwnProperty.call(row, field)) {
          absents.push(field);
        }
      }
      const extra: Record<string, unknown> = {};
      if (Object.prototype.hasOwnProperty.call(row, 'balance')) {
        extra.balance = toJsonRaw(row.balance);
      }
      if (
        Object.prototype.hasOwnProperty.call(row, 'binded') &&
        typeof row.binded !== 'boolean'
      ) {
        extra.binded = toJsonRaw(row.binded);
      }
      if (
        Object.prototype.hasOwnProperty.call(row, 'buyer_id') &&
        typeof row.buyer_id !== 'string'
      ) {
        extra.buyer_id = toJsonRaw(row.buyer_id);
      }
      if (
        Object.prototype.hasOwnProperty.call(row, 'banned') &&
        typeof row.banned !== 'boolean'
      ) {
        extra.banned = toJsonRaw(row.banned);
      }
      if (
        Object.prototype.hasOwnProperty.call(row, 'banned_note') &&
        typeof row.banned_note !== 'string'
      ) {
        extra.banned_note = toJsonRaw(row.banned_note);
      }
      if (
        Object.prototype.hasOwnProperty.call(row, 'updatedAt') &&
        !(row.updatedAt instanceof Date)
      ) {
        extra.updatedAt = toJsonRaw(row.updatedAt);
      }
      await db.query(
        `
        INSERT INTO "${schema}".user_mycashbacks (
          id, buyer_id, balance_stored, binded, banned, banned_stored, banned_note,
          created_at, created_at_kind, created_at_raw, updated_at,
          stored_absent_keys, extra
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8::timestamptz, $9, $10::jsonb, $11::timestamptz,
          $12::text[], $13::jsonb
        )
        `,
        [
          idHex,
          typeof row.buyer_id === 'string'
            ? row.buyer_id
            : absents.includes('buyer_id')
              ? `__absent__:${idHex}`
              : null,
          Object.prototype.hasOwnProperty.call(row, 'balance'),
          typeof row.binded === 'boolean' ? row.binded : null,
          typeof row.banned === 'boolean' ? row.banned : null,
          Object.prototype.hasOwnProperty.call(row, 'banned'),
          typeof row.banned_note === 'string' ? row.banned_note : null,
          isoOrNull(row.createdAt),
          Object.prototype.hasOwnProperty.call(row, 'createdAt')
            ? scalarKind(row.createdAt)
            : null,
          Object.prototype.hasOwnProperty.call(row, 'createdAt')
            ? JSON.stringify(toJsonRaw(row.createdAt))
            : null,
          isoOrNull(row.updatedAt),
          absents.length > 0 ? absents : null,
          Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        ],
      );
      return;
    }

    case 'offers': {
      const nulls: string[] = [];
      for (const field of ['merchant_id', 'disabled', 'status', 'updatedAt']) {
        if (row[field] === null) nulls.push(field);
      }
      const extra: Record<string, unknown> = {};
      if (
        Object.prototype.hasOwnProperty.call(row, 'merchant_id') &&
        typeof row.merchant_id !== 'number' &&
        row.merchant_id !== null
      ) {
        extra.merchant_id = toJsonRaw(row.merchant_id);
      }
      let extraPointCol: number | null = null;
      if (Object.prototype.hasOwnProperty.call(row, 'extra_point')) {
        if (typeof row.extra_point === 'number') {
          extraPointCol = row.extra_point;
        } else if (row.extra_point !== null) {
          extra.extra_point_kind = typeof row.extra_point;
        }
      }
      await db.query(
        `
        INSERT INTO "${schema}".offers (
          id, offer_id, merchant_id, offer_name, extra_point,
          disabled, disabled_text, status, updated_at, stored_null_keys, extra
        ) VALUES (
          $1, $2::bigint, $3::bigint, $4, $5::numeric,
          $6, $7, $8, $9::timestamptz, $10::text[], $11::jsonb
        )
        `,
        [
          idHex,
          row.offer_id ?? seedSeq++,
          typeof row.merchant_id === 'number' ? row.merchant_id : null,
          typeof row.offer_name === 'string' ? row.offer_name : 'Offer',
          extraPointCol,
          typeof row.disabled === 'boolean' ? row.disabled : null,
          typeof row.disabled === 'string' ? row.disabled : null,
          typeof row.status === 'string' ? row.status : null,
          isoOrNull(row.updatedAt),
          nulls.length > 0 ? nulls : null,
          Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        ],
      );
      return;
    }

    case 'quests': {
      const scoring = (row.provisional_scoring ?? {}) as Row;
      const hasFrozen = Object.prototype.hasOwnProperty.call(
        scoring,
        'frozen_at',
      );
      const frozenAtIsNull =
        hasFrozen && scoring.frozen_at === null ? true : null;
      const hasWinEnd = Object.prototype.hasOwnProperty.call(
        scoring,
        'window_end_exclusive_at',
      );
      const winEndIsNull =
        hasWinEnd && scoring.window_end_exclusive_at === null ? true : null;
      const hasEndDate = Object.prototype.hasOwnProperty.call(row, 'end_date');
      const hasStartDate = Object.prototype.hasOwnProperty.call(
        row,
        'start_date',
      );

      const knownQuestKeys = new Set([
        '_id',
        'name',
        'title',
        'reward_model',
        'status',
        'timezone',
        'start_date',
        'end_date',
        'tasks',
        'rewards',
        'provisional_scoring',
        'legacy_payout_config_checksum',
        'task_v2_state_frozen_at',
      ]);
      const extra: Record<string, unknown> = {};
      if (
        Object.prototype.hasOwnProperty.call(row, 'task_v2_state_frozen_at') &&
        row.task_v2_state_frozen_at === null
      ) {
        extra.task_v2_state_frozen_at = null;
      }
      if (
        Object.prototype.hasOwnProperty.call(row, 'provisional_scoring') &&
        row.provisional_scoring &&
        typeof row.provisional_scoring === 'object'
      ) {
        const rawScoring: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(scoring)) {
          if (
            (k === 'window_start_at' || k === 'window_end_exclusive_at') &&
            typeof v === 'string'
          ) {
            rawScoring[k] = v;
          }
        }
        if (Object.keys(rawScoring).length > 0) {
          extra.provisional_scoring_raw = rawScoring;
        }
      }
      for (const [k, v] of Object.entries(row)) {
        if (!knownQuestKeys.has(k)) {
          extra[k] = toJsonRaw(v);
        }
      }

      const hasChecksum = typeof row.legacy_payout_config_checksum === 'string';
      const checksumMatchesSha256 =
        hasChecksum &&
        /^[a-f0-9]{64}$/.test(row.legacy_payout_config_checksum as string);
      if (hasChecksum && !checksumMatchesSha256) {
        extra.legacy_payout_config_checksum = row.legacy_payout_config_checksum;
      }

      await db.query(
        `
        INSERT INTO "${schema}".quests (
          id, name, title, reward_model, status, timezone,
          start_date, start_date_kind, start_date_raw,
          end_date, end_date_kind, end_date_raw,
          tasks, rewards,
          legacy_payout_config_checksum, task_v2_state_frozen_at,
          provisional_scoring_policy,
          provisional_scoring_state,
          provisional_scoring_projection_version,
          provisional_scoring_window_start_at,
          provisional_scoring_window_end_exclusive_at,
          provisional_scoring_window_end_exclusive_at_is_null,
          provisional_scoring_arrival_grace_end_at,
          provisional_scoring_frozen_at,
          provisional_scoring_frozen_at_is_null,
          provisional_scoring_economics_epoch,
          extra
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7::timestamptz, $8, $9::jsonb,
          $10::timestamptz, $11, $12::jsonb,
          $13::jsonb, $14::jsonb,
          $15, $16::timestamptz,
          $17, $18, $19::int,
          $20::timestamptz, $21::timestamptz, $22,
          $23::timestamptz, $24::timestamptz, $25, $26::int,
          $27::jsonb
        )
        `,
        [
          idHex,
          typeof row.name === 'string' ? row.name : null,
          typeof row.title === 'string' ? row.title : null,
          row.reward_model ?? null,
          row.status ?? null,
          row.timezone ?? null,
          isoOrNull(row.start_date),
          hasStartDate ? scalarKind(row.start_date) : null,
          hasStartDate ? JSON.stringify(toJsonRaw(row.start_date)) : null,
          isoOrNull(row.end_date),
          hasEndDate ? scalarKind(row.end_date) : null,
          hasEndDate ? JSON.stringify(toJsonRaw(row.end_date)) : null,
          row.tasks !== undefined ? JSON.stringify(row.tasks) : null,
          row.rewards !== undefined ? JSON.stringify(row.rewards) : null,
          checksumMatchesSha256 ? row.legacy_payout_config_checksum : null,
          isoOrNull(row.task_v2_state_frozen_at),
          scoring.policy ?? null,
          scoring.state ?? null,
          scoring.projection_version ?? null,
          isoOrNull(scoring.window_start_at),
          isoOrNull(scoring.window_end_exclusive_at),
          winEndIsNull,
          isoOrNull(scoring.arrival_grace_end_at),
          isoOrNull(scoring.frozen_at),
          frozenAtIsNull,
          scoring.economics_epoch ?? null,
          Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        ],
      );
      return;
    }

    case 'projections': {
      const seq = seedSeq++;
      await db.query(
        `
        INSERT INTO "${schema}".quest_user_score_projections (
          id, quest_id, user_id, projection_version,
          conversion_points, merchant_bonus_points, threshold_bonus_points,
          referral_points, social_points, score,
          active_merchant_ids, source_high_water, point_source_high_water,
          projected_at, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4::int,
          $5::numeric, $6::numeric, $7::numeric,
          $8::numeric, $9::numeric, $10::numeric,
          $11::bigint[], $12, $13,
          $14::timestamptz, $15::timestamptz, $16::timestamptz
        )
        `,
        [
          idHex,
          tryHexId(row.quest_id),
          tryHexId(row.user_id),
          row.projection_version ?? 1,
          row.conversion_points ?? 0,
          row.merchant_bonus_points ?? null,
          row.threshold_bonus_points ?? 0,
          row.referral_points ?? 0,
          row.social_points ?? 0,
          row.score ?? 0,
          Array.isArray(row.active_merchant_ids) ? row.active_merchant_ids : [],
          row.source_high_water ?? `hw-${seq}`,
          row.point_source_high_water ?? `phw-${seq}`,
          isoOrNull(row.projected_at),
          isoOrNull(row.createdAt),
          isoOrNull(row.updatedAt),
        ],
      );
      return;
    }

    case 'states': {
      const nulls: string[] = [];
      const absents: string[] = [];
      for (const field of ['score_active', 'source_payload_hash', 'status']) {
        if (!Object.prototype.hasOwnProperty.call(row, field)) {
          absents.push(field);
        } else if (row[field] === null) {
          nulls.push(field);
        }
      }
      const hasActive = Object.prototype.hasOwnProperty.call(
        row,
        'score_active',
      );
      const hasHash = Object.prototype.hasOwnProperty.call(
        row,
        'source_payload_hash',
      );
      await db.query(
        `
        INSERT INTO "${schema}".quest_conversion_score_states (
          id, quest_id, conversion_id, canonical_provider_identity, user_id,
          projection_version, status, classification, reason,
          score_active, score_active_kind, score_active_raw,
          frozen_score, fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
          epoch, merchant_id,
          source_payload_hash, source_payload_hash_kind, source_payload_hash_raw,
          score_input_hash, score_conversion_at, last_observed_at, source_transition_version,
          stored_absent_keys, stored_null_keys
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6::int, $7, $8, $9,
          $10, $11, $12::jsonb,
          $13::numeric, $14, $15::numeric, $16, $17::timestamptz,
          $18::int, $19::bigint,
          $20, $21, $22::jsonb,
          $23, $24::timestamptz, $25::timestamptz, $26::int,
          $27::text[], $28::text[]
        )
        `,
        [
          idHex,
          tryHexId(row.quest_id),
          tryHexId(row.conversion_id),
          row.canonical_provider_identity ?? null,
          tryHexId(row.user_id),
          row.projection_version ?? 1,
          typeof row.status === 'string' ? row.status : 'scored',
          row.classification ?? null,
          row.reason ?? null,
          typeof row.score_active === 'boolean' ? row.score_active : null,
          hasActive ? scalarKind(row.score_active) : null,
          hasActive ? JSON.stringify(toJsonRaw(row.score_active)) : null,
          row.frozen_score ?? null,
          row.fx_currency ?? null,
          row.fx_rate_to_thb ?? null,
          row.fx_source ?? null,
          isoOrNull(row.fx_as_of),
          row.epoch ?? null,
          row.merchant_id ?? null,
          typeof row.source_payload_hash === 'string'
            ? row.source_payload_hash
            : null,
          hasHash ? scalarKind(row.source_payload_hash) : null,
          hasHash ? JSON.stringify(toJsonRaw(row.source_payload_hash)) : null,
          row.score_input_hash ?? null,
          isoOrNull(row.score_conversion_at),
          isoOrNull(row.last_observed_at),
          row.source_transition_version ?? null,
          absents.length > 0 ? absents : null,
          nulls.length > 0 ? nulls : null,
        ],
      );
      return;
    }

    default:
      throw new Error(`Unsupported seed collection: ${collection}`);
  }
}

async function seedOperatorFixtures(
  db: Queryable,
  schema: string,
  fixtures: Partial<Record<keyof typeof OPERATOR_EVIDENCE_COLLECTIONS, Row[]>>,
): Promise<void> {
  for (const [collection, rows] of Object.entries(fixtures)) {
    if (!rows || rows.length === 0) continue;
    for (const row of rows) {
      await insertSeedRow(db, schema, collection, row);
    }
  }
}

async function readSeedCollection(
  pool: Pool,
  schema: string,
  collection: SeedCollection,
): Promise<Row[]> {
  if (collection === 'events') {
    const res = await pool.query<Row>(
      `
      SELECT
        id, event_key, quest_id, conversion_id, canonical_provider_identity,
        user_id, status, classification, reason, frozen_score, delta, epoch,
        fx_currency, fx_rate_to_thb, fx_source,
        ${utc('fx_as_of')},
        source_payload_hash, score_input_hash,
        ${utc('score_conversion_at')},
        ${utc('observed_at')},
        projection_version,
        event_kind, replay_generation,
        ${utc('created_at')},
        ${utc('updated_at')},
        version
      FROM "${schema}".quest_conversion_score_events
      ORDER BY id COLLATE "C" ASC
      `,
    );
    return res.rows.map((r) => ({
      _id: new Types.ObjectId(String(r.id)),
      event_key: r.event_key,
      quest_id: new Types.ObjectId(String(r.quest_id)),
      conversion_id: new Types.ObjectId(String(r.conversion_id)),
      canonical_provider_identity: r.canonical_provider_identity,
      user_id: new Types.ObjectId(String(r.user_id)),
      status: r.status,
      classification: r.classification,
      reason: r.reason,
      frozen_score: Number(r.frozen_score),
      delta: Number(r.delta),
      epoch: Number(r.epoch),
      fx_currency: r.fx_currency,
      fx_rate_to_thb: Number(r.fx_rate_to_thb),
      fx_source: r.fx_source,
      fx_as_of: parsePgDate(r.fx_as_of),
      source_payload_hash: r.source_payload_hash,
      score_input_hash: r.score_input_hash,
      score_conversion_at: parsePgDate(r.score_conversion_at),
      observed_at: parsePgDate(r.observed_at),
      projection_version: Number(r.projection_version),
      ...(r.event_kind !== null ? { event_kind: r.event_kind } : {}),
      ...(r.replay_generation !== null
        ? { replay_generation: Number(r.replay_generation) }
        : {}),
      createdAt: parsePgDate(r.created_at),
      updatedAt: parsePgDate(r.updated_at),
      __v: Number(r.version ?? 0),
    }));
  }

  const res = await pool.query<Row>(
    `
    SELECT
      id, quest_id, conversion_id, canonical_provider_identity, user_id,
      projection_version, status, classification, reason, score_active,
      frozen_score, fx_currency, fx_rate_to_thb, fx_source,
      ${utc('fx_as_of')},
      epoch, merchant_id, source_payload_hash, score_input_hash,
      ${utc('score_conversion_at')},
      ${utc('last_observed_at')},
      source_transition_version,
      stored_absent_keys,
      ${utc('created_at')},
      ${utc('updated_at')},
      version
    FROM "${schema}".quest_conversion_score_states
    ORDER BY id COLLATE "C" ASC
    `,
  );
  return res.rows.map((r) => {
    const absents = new Set((r.stored_absent_keys as string[] | null) ?? []);
    const out: Row = {
      _id: new Types.ObjectId(String(r.id)),
    };
    if (!absents.has('status')) out.status = r.status;
    if (r.quest_id !== null)
      out.quest_id = new Types.ObjectId(String(r.quest_id));
    if (r.conversion_id !== null) {
      out.conversion_id = new Types.ObjectId(String(r.conversion_id));
    }
    if (r.canonical_provider_identity !== null) {
      out.canonical_provider_identity = r.canonical_provider_identity;
    }
    if (r.user_id !== null) out.user_id = new Types.ObjectId(String(r.user_id));
    if (r.projection_version !== null) {
      out.projection_version = Number(r.projection_version);
    }
    if (r.classification !== null) out.classification = r.classification;
    if (r.reason !== null) out.reason = r.reason;
    if (r.score_active !== null) out.score_active = Boolean(r.score_active);
    if (r.frozen_score !== null) out.frozen_score = Number(r.frozen_score);
    if (r.fx_currency !== null) out.fx_currency = r.fx_currency;
    if (r.fx_rate_to_thb !== null)
      out.fx_rate_to_thb = Number(r.fx_rate_to_thb);
    if (r.fx_source !== null) out.fx_source = r.fx_source;
    if (r.fx_as_of !== null) out.fx_as_of = parsePgDate(r.fx_as_of);
    if (r.epoch !== null) out.epoch = Number(r.epoch);
    if (r.merchant_id !== null) out.merchant_id = Number(r.merchant_id);
    if (r.source_payload_hash !== null) {
      out.source_payload_hash = r.source_payload_hash;
    }
    if (r.score_input_hash !== null) out.score_input_hash = r.score_input_hash;
    if (r.score_conversion_at !== null) {
      out.score_conversion_at = parsePgDate(r.score_conversion_at);
    }
    if (r.last_observed_at !== null) {
      out.last_observed_at = parsePgDate(r.last_observed_at);
    }
    if (r.source_transition_version !== null) {
      out.source_transition_version = Number(r.source_transition_version);
    }
    if (r.created_at !== null) out.createdAt = parsePgDate(r.created_at);
    if (r.updated_at !== null) out.updatedAt = parsePgDate(r.updated_at);
    if (r.version !== null) out.__v = Number(r.version);
    return out;
  });
}

function unwrapPgError(error: unknown): { code?: string; constraint?: string } {
  const err = error as {
    code?: unknown;
    constraint?: unknown;
    cause?: unknown;
  } | null;
  if (!err || typeof err !== 'object') return {};
  if (typeof err.code === 'string') {
    return {
      code: err.code,
      constraint:
        typeof err.constraint === 'string' ? err.constraint : undefined,
    };
  }
  if (err.cause && typeof err.cause === 'object') {
    const cause = err.cause as { code?: unknown; constraint?: unknown };
    return {
      code: typeof cause.code === 'string' ? cause.code : undefined,
      constraint:
        typeof cause.constraint === 'string' ? cause.constraint : undefined,
    };
  }
  return {};
}

class RollbackAbortError extends Error {
  constructor() {
    super('abort_seed_transaction');
  }
}

describePostgres(
  'PostgresQuestProvisionalScoreOperatorAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('main');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenOperatorViews(pool, schema, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const harness = (
      getPool: () => Pool = () => pool,
    ): OperatorEvidenceHarness => ({
      port: () =>
        new PostgresQuestProvisionalScoreOperatorAdapter(getPool(), schema),
      reset: async () => {
        await getPool().query(`
          TRUNCATE
            "${schema}".quest_conversion_score_events,
            "${schema}".quest_conversion_score_states,
            "${schema}".quest_user_score_projections,
            "${schema}".offers,
            "${schema}".quests,
            "${schema}".conversions,
            "${schema}".points,
            "${schema}".withdraws,
            "${schema}".user_mycashbacks,
            "${schema}".user_mycashback_links,
            "${schema}".users
          CASCADE
        `);
      },
      seed: async (fixtures) => {
        await seedOperatorFixtures(getPool(), schema, fixtures);
      },
      withAbortedSeed: async (fixtures, read) => {
        const transactions = new PostgresTransactionAdapter(getPool());
        try {
          await transactions.run(async (tx) => {
            await seedOperatorFixtures(
              executorQueryable(postgresExecutorOf(tx)),
              schema,
              fixtures,
            );
            await read(tx);
            throw new RollbackAbortError();
          });
        } catch (error) {
          if (!(error instanceof RollbackAbortError)) {
            throw error;
          }
        }
      },
      withFailedMoneyRead: async (collection, read) => {
        const table = COLLECTION_TABLE[collection];
        const parked = `${table}_parked_${Date.now()}`;
        await getPool().query(
          `ALTER TABLE "${schema}"."${table}" RENAME TO "${parked}"`,
        );
        await getPool().query(
          `CREATE VIEW "${schema}"."${table}" AS SELECT * FROM "${schema}"."${parked}" WHERE (1 / 0) = 0`,
        );
        try {
          await read(/a statement on the test database failed: 22012/);
        } finally {
          await getPool().query(`DROP VIEW IF EXISTS "${schema}"."${table}"`);
          await getPool().query(
            `ALTER TABLE "${schema}"."${parked}" RENAME TO "${table}"`,
          );
        }
      },
      brokenPort: () =>
        new PostgresQuestProvisionalScoreOperatorAdapter(
          getPool(),
          brokenSchema,
        ),
      isStoreFailure: (error) => {
        const { code } = unwrapPgError(error);
        return typeof code === 'string';
      },
      transaction: async (write, end) => {
        const transactions = new PostgresTransactionAdapter(getPool());
        if (end === 'commit') {
          await transactions.run(async (tx) => {
            await write(tx);
          });
          return;
        }
        try {
          await transactions.run(async (tx) => {
            await write(tx);
            throw new RollbackAbortError();
          });
        } catch (error) {
          if (!(error instanceof RollbackAbortError)) {
            throw error;
          }
        }
      },
      stored: async (collection) =>
        readSeedCollection(getPool(), schema, collection),
      isDuplicate: (error, collection) => {
        const { code, constraint } = unwrapPgError(error);
        if (code !== '23505') return false;
        if (collection === 'events') {
          return constraint === 'uniq_quest_conversion_score_event';
        }
        return constraint === 'uniq_quest_conversion_score_state';
      },
      isRefusedRow: (error) => {
        if (error instanceof TypeError || error instanceof RangeError) {
          return true;
        }
        const { code } = unwrapPgError(error);
        return code === '23502' || code === '23514';
      },
    });

    describeOperatorEvidenceContract('PostgreSQL', () => harness());

    describe('PostgreSQL-specific operator guarantees', () => {
      beforeEach(async () => {
        await harness().reset();
      });

      it('resolves user cashbacks from user_mycashback_links when inline raw column is absent', async () => {
        const userId = new Types.ObjectId();
        const cashbackId = new Types.ObjectId();
        await harness().seed({
          users: [{ _id: userId }],
          usermycashbacks: [
            {
              _id: cashbackId,
              buyer_id: 'linked-buyer',
              balance: 50,
            },
          ],
        });
        await pool.query(
          `INSERT INTO "${schema}".user_mycashback_links (user_id, array_index, mycashback_id) VALUES ($1, 0, $2)`,
          [userId.toHexString(), cashbackId.toHexString()],
        );

        const boundary = await harness().port().readMoneyBoundary([], [userId]);
        expect(boundary.users).toStrictEqual([
          {
            _id: userId,
            mycashback_linked_ids: [cashbackId],
          },
        ]);
        expect(boundary.cashbacks).toStrictEqual([
          {
            _id: cashbackId,
            buyer_id: 'linked-buyer',
            balance: 50,
          },
        ]);
      });

      it('rejects a losing concurrent transaction on duplicate canary conversion state and leaves only the winner', async () => {
        const port = harness().port();
        const conversionId = new Types.ObjectId();
        const first = 'pg-race-winner';
        const second = 'pg-race-loser';
        const transactions = new PostgresTransactionAdapter(pool);

        // Run two overlapping PostgresTransactionAdapter transactions that race on state uniqueness
        let releaseLoser!: () => void;
        const winnerInserted = new Promise<void>((resolve) => {
          releaseLoser = resolve;
        });

        let loserError: unknown = null;
        const winnerPromise = transactions.run(async (tx) => {
          try {
            await port.insertLegacyCanarySeed(
              canarySeed(first, conversionId),
              tx,
            );
          } finally {
            releaseLoser();
          }
          // Give loser transaction time to contend on the unique index before committing.
          await new Promise((r) => setTimeout(r, 80));
        });

        await winnerInserted;
        const loserPromise = transactions
          .run(async (tx) => {
            await port.insertLegacyCanarySeed(
              canarySeed(second, conversionId),
              tx,
            );
          })
          .catch((error: unknown) => {
            loserError = error;
          });

        await Promise.all([winnerPromise, loserPromise]);
        expect(harness().isDuplicate(loserError, 'states')).toBe(true);

        const storedEvents = await harness().stored('events');
        const storedStates = await harness().stored('states');
        expect(storedEvents.map((row) => row.event_key)).toEqual([first]);
        expect(storedStates.map((row) => String(row.conversion_id))).toEqual([
          String(conversionId),
        ]);
      });
    });

    describeZones(`with database TimeZone=${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(6);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeOperatorEvidenceContract(`PostgreSQL (${ZONE})`, () =>
        harness(() => zonedPool),
      );
    });
  },
);
