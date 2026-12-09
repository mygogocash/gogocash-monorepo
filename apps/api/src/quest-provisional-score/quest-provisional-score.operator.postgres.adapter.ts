import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { QuestScoreProjectionEvidenceRow } from './quest-provisional-score.evidence';
import {
  QuestProvisionalScoreOperatorPort,
  type QuestScoreConversionWindow,
  type QuestScoreFallbackOfferEvidenceRow,
  type QuestScoreLegacyCanarySeedRows,
  type QuestScoreMoneyBoundarySnapshot,
  type QuestScoreOperatorQuestRow,
  type QuestScoreStateRow,
  type QuestScoreWindowConversionRow,
} from './quest-provisional-score.operator.port';
import {
  decodeQuestRow,
  parsePgDate,
  pgQuestSelectColumns,
  pgUtcBind,
  pgUtcSelect,
  requireObjectIdHex,
  toObjectId,
  tryObjectIdHex,
  type PgQuestRow,
} from './quest-provisional-score.postgres.helpers';

type PgJsonRecord = Record<string, unknown>;

type PgUserMoneyRow = {
  id: string;
  wallet_frozen: boolean | null;
  wallet_frozen_at: string | null;
  withdraw_lock_seq: string | number | null;
  mycashback_linked_ids_kind: string | null;
  mycashback_linked_ids_raw: unknown;
  stored_null_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgUserMycashbackLinkRow = {
  user_id: string;
  mycashback_id: string;
};

type PgConversionBoundaryRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  conversion_id: string | number | null;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  conversion_status: string | null;
  conversion_status_raw: unknown;
  currency: string | null;
  sale_amount: string | number | null;
  sale_amount_kind: string | null;
  sale_amount_raw: unknown;
  payout: string | number | null;
  payout_kind: string | null;
  payout_raw: unknown;
  add_point: boolean | null;
  add_point_raw: unknown;
  legacy_point_amount: string | number | null;
  legacy_point_amount_is_null: boolean | null;
  legacy_point_reconciliation_status: string | null;
  legacy_point_payout_key: string | null;
  legacy_point_reversal_key: string | null;
  updated_at: string | null;
  updated_at_kind: string | null;
  updated_at_raw: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgPointBoundaryRow = {
  id: string;
  user_id: string;
  user_id_kind: string;
  conversion_id: number | null;
  point: number;
  point_kind: string | null;
  point_raw: unknown;
  type: string;
  type_raw: unknown;
  action: string;
  idempotency_key: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgWithdrawBoundaryRow = {
  id: string;
  user_id: string;
  user_id_kind: string | null;
  user_id_raw: unknown;
  conversion_id: Array<string | number>;
  status: string;
  status_kind: string | null;
  status_raw: unknown;
  amount_total: string | number;
  amount_total_raw: unknown;
  amount_net: string | number;
  amount_net_kind: string | null;
  amount_net_raw: unknown;
  percent_fee: string | number;
  percent_fee_raw: unknown;
  currency: string;
  currency_kind: string | null;
  currency_raw: unknown;
  withdraw_mode: string | null;
  idempotency_key: string | null;
  mycashback_id: string[] | null;
  mycashback_voided_at: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  updated_at_kind: string | null;
  updated_at_raw: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgCashbackBoundaryRow = {
  id: string;
  buyer_id: string | null;
  balance_stored: boolean;
  binded: boolean | null;
  banned: boolean | null;
  banned_stored: boolean;
  banned_note: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  stored_absent_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgFallbackOfferRow = {
  id: string;
  merchant_id: string | number | null;
  extra_point: string | number | null;
  disabled: boolean | null;
  disabled_text: string | null;
  status: string | null;
  stored_null_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgOperatorQuestRow = PgQuestRow & {
  legacy_payout_config_checksum: string | null;
  task_v2_state_frozen_at: string | null;
  extra: PgJsonRecord | null;
};

type PgWindowConversionRow = {
  id: string;
  conversion_id: string | number;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  offer_id: string | number;
  offer_id_raw: unknown;
  merchant_id: string | number;
  merchant_id_raw: unknown;
  source: string | null;
  network_account: string | null;
  provider_conversion_id: string | null;
  provider_account: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  merged_from_user_id: string | null;
  conversion_status: string;
  conversion_status_raw: unknown;
  datetime_conversion: string;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  currency: string;
  sale_amount: string | number;
  sale_amount_kind: string | null;
  sale_amount_raw: unknown;
  payout: string | number;
  payout_kind: string | null;
  payout_raw: unknown;
  flagged: boolean | null;
  flag_reason: string | null;
  admin_flag_reason_flagged: boolean | null;
  quest_synthetic_reward: boolean | null;
  lifecycle_transition_version: string | number | null;
  lifecycle_transition_id: string | null;
  lifecycle_occurred_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgStateEvidenceRow = {
  id: string;
  quest_id: string | null;
  conversion_id: string | null;
  user_id: string | null;
  projection_version: number | null;
  status: string;
  score_active: boolean | null;
  score_active_kind: string | null;
  score_active_raw: unknown;
  source_payload_hash: string | null;
  source_payload_hash_kind: string | null;
  source_payload_hash_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: PgJsonRecord | null;
};

type PgRankedProjectionRow = {
  id: string;
  quest_id: string | null;
  user_id: string | null;
  projection_version: number | null;
  score: string | number | null;
  conversion_points: string | number;
  merchant_bonus_points: string | number | null;
  threshold_bonus_points: string | number;
  referral_points: string | number;
  social_points: string | number;
  active_merchant_ids: Array<string | number>;
  source_high_water: string;
  point_source_high_water: string;
  projected_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

function unwrapRawValue(raw: unknown): unknown {
  if (raw === null || raw === undefined) return raw;
  if (Array.isArray(raw)) {
    return raw.map((item) => unwrapRawValue(item));
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (
      Object.keys(rec).length === 1 &&
      typeof rec.$oid === 'string' &&
      /^[0-9a-f]{24}$/i.test(rec.$oid)
    ) {
      return new Types.ObjectId(rec.$oid);
    }
    if (Object.keys(rec).length === 1 && typeof rec.$date === 'string') {
      return new Date(rec.$date);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      out[k] = unwrapRawValue(v);
    }
    return out;
  }
  return raw;
}

function decodeTypedField(
  colValue: unknown,
  kind: string | null | undefined,
  raw: unknown,
  storedNullKeys: Set<string>,
  storedAbsentKeys: Set<string>,
  fieldName: string,
  transformScalar: (v: unknown) => unknown,
): { present: boolean; value: unknown } {
  if (storedAbsentKeys.has(fieldName)) {
    return { present: false, value: undefined };
  }
  if (storedNullKeys.has(fieldName)) {
    return { present: true, value: null };
  }
  if (kind === 'null') {
    return { present: true, value: null };
  }
  if (kind === 'objectid' && raw !== undefined && raw !== null) {
    return { present: true, value: unwrapRawValue(raw) };
  }
  if (kind === 'date' && raw !== undefined && raw !== null) {
    const unwrapped = unwrapRawValue(raw);
    return {
      present: true,
      value:
        unwrapped instanceof Date ? unwrapped : new Date(String(unwrapped)),
    };
  }
  if (
    raw !== undefined &&
    raw !== null &&
    kind !== undefined &&
    kind !== null
  ) {
    return { present: true, value: unwrapRawValue(raw) };
  }
  if (colValue !== undefined && colValue !== null) {
    return { present: true, value: transformScalar(colValue) };
  }
  if (raw !== undefined && raw !== null) {
    return { present: true, value: unwrapRawValue(raw) };
  }
  return { present: false, value: undefined };
}

function assignIfPresent(
  target: Record<string, unknown>,
  key: string,
  decoded: { present: boolean; value: unknown },
): void {
  if (decoded.present) {
    target[key] = decoded.value;
  }
}

function parseStrictObjectId(value: unknown, field: string): string {
  const hex = tryObjectIdHex(value);
  if (!hex) {
    throw new TypeError(`${field} must be a valid ObjectId`);
  }
  return hex;
}

function parseFiniteNumber(value: unknown, field: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  throw new TypeError(`${field} must be a finite number`);
}

function parseStrictInteger(value: unknown, field: string): number {
  const num = parseFiniteNumber(value, field);
  if (!Number.isInteger(num)) {
    throw new TypeError(`${field} must be an integer`);
  }
  return num;
}

function parseStrictDate(value: unknown, field: string): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  throw new TypeError(`${field} must be a valid Date`);
}

function parseStrictString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`${field} must be a string`);
  }
  return value;
}

function parseStrictBoolean(value: unknown, field: string): boolean {
  if (typeof value === 'boolean') return value;
  throw new TypeError(`${field} must be a boolean`);
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link QuestProvisionalScoreOperatorPort}
 * backed by `offers` (`0033`), `quests` (`0030`+`0059`), `conversions` (`0006`+`0055`),
 * `users` (`0005`+`0055`), `user_mycashback_links`, `points` (`0003`+`0055`+`0060`),
 * `withdraws` (`0007`+`0055`), `user_mycashbacks` (`0026`+`0060`), and `quest_*`
 * (`0018`+`0060`).
 */
@Injectable()
export class PostgresQuestProvisionalScoreOperatorAdapter extends QuestProvisionalScoreOperatorPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly userMycashbackLinksTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly pointsTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly cashbacksTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly questsTable: PgRawSql;
  private readonly statesTable: PgRawSql;
  private readonly eventsTable: PgRawSql;
  private readonly projectionsTable: PgRawSql;

  constructor(
    @Inject(POSTGRES_POOL) pool: PgConnection,
    @Optional() schema?: string,
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.usersTable = pgTable('users', schema);
    this.userMycashbackLinksTable = pgTable('user_mycashback_links', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.pointsTable = pgTable('points', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.cashbacksTable = pgTable('user_mycashbacks', schema);
    this.offersTable = pgTable('offers', schema);
    this.questsTable = pgTable('quests', schema);
    this.statesTable = pgTable('quest_conversion_score_states', schema);
    this.eventsTable = pgTable('quest_conversion_score_events', schema);
    this.projectionsTable = pgTable('quest_user_score_projections', schema);
  }

  private executor(tx?: TransactionToken): PgQueryExecutor {
    return tx !== undefined ? postgresExecutorOf(tx) : this.db;
  }

  async readMoneyBoundary(
    conversionIds: Types.ObjectId[],
    userIds: Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<QuestScoreMoneyBoundarySnapshot> {
    const db = this.executor(tx);
    const conversionHexes = conversionIds.map((id) => requireObjectIdHex(id));
    const userHexes = userIds.map((id) => requireObjectIdHex(id));

    const userRows =
      userHexes.length === 0
        ? []
        : await db.query<PgUserMoneyRow>(pgSql`
            SELECT
              id,
              wallet_frozen,
              ${pgUtcSelect('wallet_frozen_at', 'wallet_frozen_at')},
              withdraw_lock_seq,
              mycashback_linked_ids_kind,
              mycashback_linked_ids_raw,
              stored_null_keys,
              extra
            FROM ${this.usersTable}
            WHERE id = ANY(${userHexes}::text[])
            ORDER BY id COLLATE "C" ASC
          `);

    const linkRows =
      userHexes.length === 0
        ? []
        : await db.query<PgUserMycashbackLinkRow>(pgSql`
            SELECT user_id, mycashback_id
            FROM ${this.userMycashbackLinksTable}
            WHERE user_id = ANY(${userHexes}::text[])
            ORDER BY user_id COLLATE "C" ASC, array_index ASC
          `);
    const linksByUser = new Map<string, Types.ObjectId[]>();
    for (const row of linkRows) {
      const list = linksByUser.get(row.user_id) ?? [];
      list.push(toObjectId(row.mycashback_id));
      linksByUser.set(row.user_id, list);
    }

    const linkedIdSet = new Set<string>();
    const users = userRows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const extra = row.extra ?? {};
      const out: Record<string, unknown> = {
        _id: toObjectId(row.id),
      };
      if (nulls.has('wallet_frozen')) out.wallet_frozen = null;
      else if (row.wallet_frozen !== null)
        out.wallet_frozen = row.wallet_frozen;
      else if (Object.prototype.hasOwnProperty.call(extra, 'wallet_frozen')) {
        out.wallet_frozen = unwrapRawValue(extra.wallet_frozen);
      }

      if (nulls.has('wallet_frozen_at')) out.wallet_frozen_at = null;
      else if (row.wallet_frozen_at !== null) {
        out.wallet_frozen_at = parsePgDate(row.wallet_frozen_at);
      } else if (
        Object.prototype.hasOwnProperty.call(extra, 'wallet_frozen_at')
      ) {
        out.wallet_frozen_at = unwrapRawValue(extra.wallet_frozen_at);
      }

      if (nulls.has('withdraw_lock_seq')) out.withdraw_lock_seq = null;
      else if (row.withdraw_lock_seq !== null) {
        out.withdraw_lock_seq = Number(row.withdraw_lock_seq);
      } else if (
        Object.prototype.hasOwnProperty.call(extra, 'withdraw_lock_seq')
      ) {
        out.withdraw_lock_seq = unwrapRawValue(extra.withdraw_lock_seq);
      }

      let linkedRaw: unknown = undefined;
      let hasLinked = false;
      if (nulls.has('mycashback_linked_ids')) {
        hasLinked = true;
        linkedRaw = null;
      } else if (row.mycashback_linked_ids_kind !== null) {
        hasLinked = true;
        linkedRaw = unwrapRawValue(row.mycashback_linked_ids_raw);
      } else if (
        row.mycashback_linked_ids_raw !== null &&
        row.mycashback_linked_ids_raw !== undefined
      ) {
        hasLinked = true;
        linkedRaw = unwrapRawValue(row.mycashback_linked_ids_raw);
      } else if (
        Object.prototype.hasOwnProperty.call(extra, 'mycashback_linked_ids')
      ) {
        hasLinked = true;
        linkedRaw = unwrapRawValue(extra.mycashback_linked_ids);
      } else {
        const linkedFromTable = linksByUser.get(row.id);
        if (linkedFromTable && linkedFromTable.length > 0) {
          hasLinked = true;
          linkedRaw = linkedFromTable;
        }
      }

      if (hasLinked) {
        out.mycashback_linked_ids = linkedRaw;
        if (Array.isArray(linkedRaw)) {
          for (const item of linkedRaw) {
            const hex = tryObjectIdHex(item);
            if (hex) linkedIdSet.add(hex);
          }
        }
      }
      return out;
    });

    const conversionRows =
      conversionHexes.length === 0
        ? []
        : await db.query<PgConversionBoundaryRow>(pgSql`
            SELECT
              id,
              user_id,
              user_id_kind,
              user_id_raw,
              conversion_id,
              conversion_id_kind,
              conversion_id_raw,
              conversion_status,
              conversion_status_raw,
              currency,
              sale_amount,
              sale_amount_kind,
              sale_amount_raw,
              payout,
              payout_kind,
              payout_raw,
              add_point,
              add_point_raw,
              legacy_point_amount,
              legacy_point_amount_is_null,
              legacy_point_reconciliation_status,
              legacy_point_payout_key,
              legacy_point_reversal_key,
              ${pgUtcSelect('updated_at', 'updated_at')},
              updated_at_kind,
              updated_at_raw,
              stored_null_keys,
              stored_absent_keys,
              extra
            FROM ${this.conversionsTable}
            WHERE id = ANY(${conversionHexes}::text[])
            ORDER BY id COLLATE "C" ASC
          `);

    const conversions = conversionRows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const absents = new Set(row.stored_absent_keys ?? []);
      const extra = row.extra ?? {};
      const out: Record<string, unknown> = { _id: toObjectId(row.id) };

      assignIfPresent(
        out,
        'user_id',
        decodeTypedField(
          row.user_id,
          row.user_id_kind,
          row.user_id_raw,
          nulls,
          absents,
          'user_id',
          (v) => (tryObjectIdHex(v) ? toObjectId(String(v)) : v),
        ),
      );
      assignIfPresent(
        out,
        'conversion_id',
        decodeTypedField(
          row.conversion_id,
          row.conversion_id_kind,
          row.conversion_id_raw,
          nulls,
          absents,
          'conversion_id',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'conversion_status',
        decodeTypedField(
          row.conversion_status,
          null,
          row.conversion_status_raw,
          nulls,
          absents,
          'conversion_status',
          (v) => v,
        ),
      );
      if (!absents.has('currency')) {
        if (nulls.has('currency')) out.currency = null;
        else if (row.currency !== null) out.currency = row.currency;
      }
      assignIfPresent(
        out,
        'sale_amount',
        decodeTypedField(
          row.sale_amount,
          row.sale_amount_kind,
          row.sale_amount_raw,
          nulls,
          absents,
          'sale_amount',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'payout',
        decodeTypedField(
          row.payout,
          row.payout_kind,
          row.payout_raw,
          nulls,
          absents,
          'payout',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'add_point',
        decodeTypedField(
          row.add_point,
          null,
          row.add_point_raw,
          nulls,
          absents,
          'add_point',
          (v) => v,
        ),
      );
      if (!absents.has('legacy_point_amount')) {
        if (
          row.legacy_point_amount_is_null ||
          nulls.has('legacy_point_amount')
        ) {
          out.legacy_point_amount = null;
        } else if (row.legacy_point_amount !== null) {
          out.legacy_point_amount = Number(row.legacy_point_amount);
        } else if (
          Object.prototype.hasOwnProperty.call(extra, 'legacy_point_amount')
        ) {
          out.legacy_point_amount = unwrapRawValue(extra.legacy_point_amount);
        }
      }
      if (!absents.has('legacy_point_reconciliation_status')) {
        if (nulls.has('legacy_point_reconciliation_status')) {
          out.legacy_point_reconciliation_status = null;
        } else if (row.legacy_point_reconciliation_status !== null) {
          out.legacy_point_reconciliation_status =
            row.legacy_point_reconciliation_status;
        }
      }
      if (!absents.has('legacy_point_payout_key')) {
        if (nulls.has('legacy_point_payout_key')) {
          out.legacy_point_payout_key = null;
        } else if (row.legacy_point_payout_key !== null) {
          out.legacy_point_payout_key = row.legacy_point_payout_key;
        }
      }
      if (!absents.has('legacy_point_reversal_key')) {
        if (nulls.has('legacy_point_reversal_key')) {
          out.legacy_point_reversal_key = null;
        } else if (row.legacy_point_reversal_key !== null) {
          out.legacy_point_reversal_key = row.legacy_point_reversal_key;
        }
      }
      assignIfPresent(
        out,
        'updatedAt',
        decodeTypedField(
          row.updated_at,
          row.updated_at_kind,
          row.updated_at_raw,
          nulls,
          absents,
          'updatedAt',
          (v) => parsePgDate(v),
        ),
      );
      return out;
    });

    const pointRows =
      userHexes.length === 0
        ? []
        : await db.query<PgPointBoundaryRow>(pgSql`
            SELECT
              id,
              user_id,
              user_id_kind,
              conversion_id,
              point,
              point_kind,
              point_raw,
              type,
              type_raw,
              action,
              idempotency_key,
              ${pgUtcSelect('created_at', 'created_at')},
              created_at_kind,
              created_at_raw,
              ${pgUtcSelect('updated_at', 'updated_at')},
              stored_null_keys,
              stored_absent_keys,
              extra
            FROM ${this.pointsTable}
            WHERE user_id = ANY(${userHexes}::text[])
              AND user_id_kind = 'objectid'
            ORDER BY id COLLATE "C" ASC
          `);

    const points = pointRows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const absents = new Set(row.stored_absent_keys ?? []);
      const extra = row.extra ?? {};
      const out: Record<string, unknown> = {
        _id: toObjectId(row.id),
        user_id: toObjectId(row.user_id),
      };

      if (!absents.has('conversion_id')) {
        if (nulls.has('conversion_id')) {
          out.conversion_id = null;
        } else if (
          Object.prototype.hasOwnProperty.call(extra, 'conversion_id')
        ) {
          out.conversion_id = unwrapRawValue(extra.conversion_id);
        } else if (row.conversion_id !== null) {
          out.conversion_id = Number(row.conversion_id);
        }
      }

      assignIfPresent(
        out,
        'point',
        decodeTypedField(
          row.point,
          row.point_kind,
          row.point_raw,
          nulls,
          absents,
          'point',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'type',
        decodeTypedField(
          row.type,
          null,
          row.type_raw,
          nulls,
          absents,
          'type',
          (v) => v,
        ),
      );
      if (!absents.has('action')) {
        if (nulls.has('action')) out.action = null;
        else out.action = row.action;
      }
      if (!absents.has('idempotency_key')) {
        if (nulls.has('idempotency_key')) out.idempotency_key = null;
        else if (row.idempotency_key !== null) {
          out.idempotency_key = row.idempotency_key;
        }
      }
      assignIfPresent(
        out,
        'createdAt',
        decodeTypedField(
          row.created_at,
          row.created_at_kind,
          row.created_at_raw,
          nulls,
          absents,
          'createdAt',
          (v) => parsePgDate(v),
        ),
      );
      if (!absents.has('updatedAt')) {
        if (nulls.has('updatedAt')) out.updatedAt = null;
        else if (row.updated_at !== null) {
          out.updatedAt = parsePgDate(row.updated_at);
        } else if (Object.prototype.hasOwnProperty.call(extra, 'updatedAt')) {
          out.updatedAt = unwrapRawValue(extra.updatedAt);
        }
      }
      return out;
    });

    const withdrawRows =
      userHexes.length === 0
        ? []
        : await db.query<PgWithdrawBoundaryRow>(pgSql`
            SELECT
              id,
              user_id,
              user_id_kind,
              user_id_raw,
              conversion_id,
              status,
              status_kind,
              status_raw,
              amount_total,
              amount_total_raw,
              amount_net,
              amount_net_kind,
              amount_net_raw,
              percent_fee,
              percent_fee_raw,
              currency,
              currency_kind,
              currency_raw,
              withdraw_mode,
              idempotency_key,
              mycashback_id,
              ${pgUtcSelect('mycashback_voided_at', 'mycashback_voided_at')},
              ${pgUtcSelect('created_at', 'created_at')},
              created_at_kind,
              created_at_raw,
              ${pgUtcSelect('updated_at', 'updated_at')},
              updated_at_kind,
              updated_at_raw,
              stored_null_keys,
              stored_absent_keys,
              extra
            FROM ${this.withdrawsTable}
            WHERE user_id = ANY(${userHexes}::text[])
              AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
            ORDER BY id COLLATE "C" ASC
          `);

    const withdrawals = withdrawRows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const absents = new Set(row.stored_absent_keys ?? []);
      const extra = row.extra ?? {};
      const out: Record<string, unknown> = {
        _id: toObjectId(row.id),
      };
      assignIfPresent(
        out,
        'user_id',
        decodeTypedField(
          row.user_id,
          row.user_id_kind ?? 'objectid',
          row.user_id_raw,
          nulls,
          absents,
          'user_id',
          (v) => toObjectId(String(v)),
        ),
      );
      if (!absents.has('conversion_id')) {
        if (nulls.has('conversion_id')) {
          out.conversion_id = null;
        } else if (
          Object.prototype.hasOwnProperty.call(extra, 'conversion_id')
        ) {
          out.conversion_id = unwrapRawValue(extra.conversion_id);
        } else if (Array.isArray(row.conversion_id)) {
          out.conversion_id = row.conversion_id.map((v) => Number(v));
        }
      }
      assignIfPresent(
        out,
        'status',
        decodeTypedField(
          row.status,
          row.status_kind,
          row.status_raw,
          nulls,
          absents,
          'status',
          (v) => v,
        ),
      );
      assignIfPresent(
        out,
        'amount_total',
        decodeTypedField(
          row.amount_total,
          null,
          row.amount_total_raw,
          nulls,
          absents,
          'amount_total',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'amount_net',
        decodeTypedField(
          row.amount_net,
          row.amount_net_kind,
          row.amount_net_raw,
          nulls,
          absents,
          'amount_net',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'percent_fee',
        decodeTypedField(
          row.percent_fee,
          null,
          row.percent_fee_raw,
          nulls,
          absents,
          'percent_fee',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'currency',
        decodeTypedField(
          row.currency,
          row.currency_kind,
          row.currency_raw,
          nulls,
          absents,
          'currency',
          (v) => v,
        ),
      );
      if (!absents.has('withdraw_mode')) {
        if (nulls.has('withdraw_mode')) out.withdraw_mode = null;
        else if (row.withdraw_mode !== null)
          out.withdraw_mode = row.withdraw_mode;
      }
      if (!absents.has('idempotency_key')) {
        if (nulls.has('idempotency_key')) out.idempotency_key = null;
        else if (row.idempotency_key !== null) {
          out.idempotency_key = row.idempotency_key;
        }
      }
      if (!absents.has('mycashback_id')) {
        if (nulls.has('mycashback_id')) {
          out.mycashback_id = null;
        } else if (
          Object.prototype.hasOwnProperty.call(extra, 'mycashback_id')
        ) {
          out.mycashback_id = unwrapRawValue(extra.mycashback_id);
        } else if (row.mycashback_id !== null) {
          out.mycashback_id = row.mycashback_id.map((entry) =>
            tryObjectIdHex(entry) ? toObjectId(entry) : entry,
          );
        }
      }
      if (!absents.has('mycashback_voided_at')) {
        if (nulls.has('mycashback_voided_at')) {
          out.mycashback_voided_at = null;
        } else if (
          Object.prototype.hasOwnProperty.call(extra, 'mycashback_voided_at')
        ) {
          out.mycashback_voided_at = unwrapRawValue(extra.mycashback_voided_at);
        } else if (row.mycashback_voided_at !== null) {
          out.mycashback_voided_at = parsePgDate(row.mycashback_voided_at);
        }
      }
      assignIfPresent(
        out,
        'createdAt',
        decodeTypedField(
          row.created_at,
          row.created_at_kind,
          row.created_at_raw,
          nulls,
          absents,
          'createdAt',
          (v) => parsePgDate(v),
        ),
      );
      assignIfPresent(
        out,
        'updatedAt',
        decodeTypedField(
          row.updated_at,
          row.updated_at_kind,
          row.updated_at_raw,
          nulls,
          absents,
          'updatedAt',
          (v) => parsePgDate(v),
        ),
      );
      return out;
    });

    const linkedHexes = [...linkedIdSet].sort();
    const cashbackRows =
      linkedHexes.length === 0
        ? []
        : await db.query<PgCashbackBoundaryRow>(pgSql`
            SELECT
              id,
              buyer_id,
              balance_stored,
              binded,
              banned,
              banned_stored,
              banned_note,
              ${pgUtcSelect('created_at', 'created_at')},
              created_at_kind,
              created_at_raw,
              ${pgUtcSelect('updated_at', 'updated_at')},
              stored_absent_keys,
              extra
            FROM ${this.cashbacksTable}
            WHERE id = ANY(${linkedHexes}::text[])
            ORDER BY id COLLATE "C" ASC
          `);

    const cashbacks = cashbackRows.map((row) => {
      const absents = new Set(row.stored_absent_keys ?? []);
      const extra = row.extra ?? {};
      const out: Record<string, unknown> = { _id: toObjectId(row.id) };

      if (!absents.has('buyer_id')) {
        if (Object.prototype.hasOwnProperty.call(extra, 'buyer_id')) {
          out.buyer_id = unwrapRawValue(extra.buyer_id);
        } else if (row.buyer_id !== null) {
          out.buyer_id = row.buyer_id;
        }
      }
      if (row.balance_stored && !absents.has('balance')) {
        if (Object.prototype.hasOwnProperty.call(extra, 'balance')) {
          out.balance = unwrapRawValue(extra.balance);
        }
      }
      if (!absents.has('binded')) {
        if (Object.prototype.hasOwnProperty.call(extra, 'binded')) {
          out.binded = unwrapRawValue(extra.binded);
        } else if (row.binded !== null) {
          out.binded = row.binded;
        }
      }
      if (row.banned_stored && !absents.has('banned')) {
        if (row.banned !== null) out.banned = row.banned;
        else if (Object.prototype.hasOwnProperty.call(extra, 'banned')) {
          out.banned = unwrapRawValue(extra.banned);
        }
      }
      if (!absents.has('banned_note')) {
        if (Object.prototype.hasOwnProperty.call(extra, 'banned_note')) {
          out.banned_note = unwrapRawValue(extra.banned_note);
        } else if (row.banned_note !== null) {
          out.banned_note = row.banned_note;
        }
      }
      if (!absents.has('createdAt')) {
        if (row.created_at_kind !== null && row.created_at_raw !== null) {
          out.createdAt = unwrapRawValue(row.created_at_raw);
        } else if (row.created_at !== null) {
          out.createdAt = parsePgDate(row.created_at);
        }
      }
      if (!absents.has('updatedAt')) {
        if (Object.prototype.hasOwnProperty.call(extra, 'updatedAt')) {
          out.updatedAt = unwrapRawValue(extra.updatedAt);
        } else if (row.updated_at !== null) {
          out.updatedAt = parsePgDate(row.updated_at);
        }
      }
      return out;
    });

    return { users, conversions, points, withdrawals, cashbacks };
  }

  async readFallbackOffers(
    tx?: TransactionToken,
  ): Promise<QuestScoreFallbackOfferEvidenceRow[]> {
    const rows = await this.executor(tx).query<PgFallbackOfferRow>(pgSql`
      SELECT
        id,
        merchant_id,
        extra_point,
        disabled,
        disabled_text,
        status,
        stored_null_keys,
        extra
      FROM ${this.offersTable}
      WHERE extra_point > 1
        AND (extra IS NULL OR extra->>'extra_point_kind' IS NULL OR extra->>'extra_point_kind' = 'number')
        AND disabled IS DISTINCT FROM true
        AND disabled_text IS DISTINCT FROM 'true'
        AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
      ORDER BY extra_point DESC, updated_at DESC NULLS LAST, id COLLATE "C" ASC
    `);

    return rows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const extra = row.extra ?? {};
      const out: QuestScoreFallbackOfferEvidenceRow = {
        _id: toObjectId(row.id),
      };
      if (nulls.has('merchant_id')) out.merchant_id = null;
      else if (Object.prototype.hasOwnProperty.call(extra, 'merchant_id')) {
        out.merchant_id = unwrapRawValue(extra.merchant_id);
      } else if (row.merchant_id !== null) {
        out.merchant_id = Number(row.merchant_id);
      }

      if (row.extra_point !== null) out.extra_point = Number(row.extra_point);

      if (nulls.has('disabled')) out.disabled = null;
      else if (row.disabled !== null) out.disabled = row.disabled;
      else if (row.disabled_text !== null) out.disabled = row.disabled_text;

      if (nulls.has('status')) out.status = null;
      else if (row.status !== null) out.status = row.status;

      return out;
    });
  }

  async readQuest(
    questId: Types.ObjectId | string,
    tx?: TransactionToken,
  ): Promise<QuestScoreOperatorQuestRow | null> {
    const idHex = requireObjectIdHex(questId);
    const rows = await this.executor(tx).query<PgOperatorQuestRow>(pgSql`
      SELECT
        ${pgQuestSelectColumns()},
        legacy_payout_config_checksum,
        ${pgUtcSelect('task_v2_state_frozen_at', 'task_v2_state_frozen_at')},
        extra
      FROM ${this.questsTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    const out = decodeQuestRow(row) as QuestScoreOperatorQuestRow;
    if (row.legacy_payout_config_checksum !== null) {
      out.legacy_payout_config_checksum = row.legacy_payout_config_checksum;
    }
    if (row.task_v2_state_frozen_at !== null) {
      out.task_v2_state_frozen_at = parsePgDate(row.task_v2_state_frozen_at);
    }
    if (row.extra) {
      for (const [key, val] of Object.entries(row.extra)) {
        if (
          key === 'provisional_scoring_raw' &&
          val &&
          typeof val === 'object'
        ) {
          const existing =
            (out.provisional_scoring as Record<string, unknown> | undefined) ??
            {};
          out.provisional_scoring = {
            ...existing,
            ...(unwrapRawValue(val) as Record<string, unknown>),
          };
          continue;
        }
        out[key] = unwrapRawValue(val);
      }
    }
    return out;
  }

  async readWindowConversions(
    window: QuestScoreConversionWindow,
    tx?: TransactionToken,
  ): Promise<QuestScoreWindowConversionRow[]> {
    const startBind = pgUtcBind(window.start);
    const endBind = pgUtcBind(window.endExclusive);
    const rows = await this.executor(tx).query<PgWindowConversionRow>(pgSql`
      SELECT
        id,
        conversion_id,
        conversion_id_kind,
        conversion_id_raw,
        offer_id,
        offer_id_raw,
        merchant_id,
        merchant_id_raw,
        source,
        network_account,
        provider_conversion_id,
        provider_account,
        user_id,
        user_id_kind,
        user_id_raw,
        merged_from_user_id,
        conversion_status,
        conversion_status_raw,
        ${pgUtcSelect('datetime_conversion', 'datetime_conversion')},
        datetime_conversion_kind,
        datetime_conversion_raw,
        currency,
        sale_amount,
        sale_amount_kind,
        sale_amount_raw,
        payout,
        payout_kind,
        payout_raw,
        flagged,
        flag_reason,
        admin_flag_reason_flagged,
        quest_synthetic_reward,
        lifecycle_transition_version,
        lifecycle_transition_id,
        ${pgUtcSelect('lifecycle_occurred_at', 'lifecycle_occurred_at')},
        ${pgUtcSelect('created_at', 'created_at')},
        ${pgUtcSelect('updated_at', 'updated_at')},
        stored_null_keys,
        stored_absent_keys,
        extra
      FROM ${this.conversionsTable}
      WHERE (
        (
          (datetime_conversion_kind IS NULL OR datetime_conversion_kind = 'date')
          AND datetime_conversion >= ${startBind}
          AND datetime_conversion < ${endBind}
        )
        OR (
          datetime_conversion_kind = 'array'
          AND datetime_conversion_raw IS NOT NULL
          AND jsonb_typeof(datetime_conversion_raw) = 'array'
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(datetime_conversion_raw) AS elem
            WHERE elem::timestamptz >= ${startBind}
          )
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(datetime_conversion_raw) AS elem
            WHERE elem::timestamptz < ${endBind}
          )
        )
      )
      ORDER BY
        CASE
          WHEN datetime_conversion_kind = 'array' THEN (
            SELECT MIN(elem::timestamptz)
            FROM jsonb_array_elements_text(datetime_conversion_raw) AS elem
          )
          ELSE datetime_conversion
        END ASC,
        id COLLATE "C" ASC
    `);

    return rows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const absents = new Set(row.stored_absent_keys ?? []);
      let datetimeConversion: unknown;
      if (
        row.datetime_conversion_kind === 'array' &&
        Array.isArray(row.datetime_conversion_raw)
      ) {
        datetimeConversion = row.datetime_conversion_raw.map((entry) => {
          if (typeof entry === 'string') return new Date(entry);
          const unwrapped = unwrapRawValue(entry);
          return unwrapped instanceof Date
            ? unwrapped
            : new Date(String(unwrapped));
        });
      } else {
        datetimeConversion = parsePgDate(row.datetime_conversion);
      }

      const out: QuestScoreWindowConversionRow = {
        _id: toObjectId(row.id),
      };
      assignIfPresent(
        out,
        'conversion_id',
        decodeTypedField(
          row.conversion_id,
          row.conversion_id_kind,
          row.conversion_id_raw,
          nulls,
          absents,
          'conversion_id',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'offer_id',
        decodeTypedField(
          row.offer_id,
          null,
          row.offer_id_raw,
          nulls,
          absents,
          'offer_id',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'merchant_id',
        decodeTypedField(
          row.merchant_id,
          null,
          row.merchant_id_raw,
          nulls,
          absents,
          'merchant_id',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'conversion_status',
        decodeTypedField(
          row.conversion_status,
          null,
          row.conversion_status_raw,
          nulls,
          absents,
          'conversion_status',
          (v) => v,
        ),
      );
      out.datetime_conversion = datetimeConversion;
      if (!absents.has('currency')) {
        if (nulls.has('currency')) out.currency = null;
        else out.currency = row.currency;
      }
      assignIfPresent(
        out,
        'sale_amount',
        decodeTypedField(
          row.sale_amount,
          row.sale_amount_kind,
          row.sale_amount_raw,
          nulls,
          absents,
          'sale_amount',
          (v) => Number(v),
        ),
      );
      assignIfPresent(
        out,
        'payout',
        decodeTypedField(
          row.payout,
          row.payout_kind,
          row.payout_raw,
          nulls,
          absents,
          'payout',
          (v) => Number(v),
        ),
      );
      if (row.source !== null) out.source = row.source;
      if (row.network_account !== null) {
        out.network_account = row.network_account;
      }
      if (row.provider_conversion_id !== null) {
        out.provider_conversion_id = row.provider_conversion_id;
      }
      if (row.provider_account !== null) {
        out.provider_account = row.provider_account;
      }
      if (row.user_id_kind === 'string' && row.user_id_raw !== null) {
        out.user_id = unwrapRawValue(row.user_id_raw);
      } else if (row.user_id !== null) {
        out.user_id = tryObjectIdHex(row.user_id)
          ? toObjectId(row.user_id)
          : row.user_id;
      }
      if (row.merged_from_user_id !== null) {
        out.merged_from_user_id = toObjectId(row.merged_from_user_id);
      }
      if (!absents.has('flagged')) {
        if (nulls.has('flagged')) out.flagged = null;
        else if (row.flagged !== null) out.flagged = row.flagged;
      }
      if (!absents.has('flag_reason')) {
        if (nulls.has('flag_reason')) out.flag_reason = null;
        else if (row.flag_reason !== null) out.flag_reason = row.flag_reason;
      }
      if (row.admin_flag_reason_flagged !== null) {
        out.admin_flag_reason_flagged = row.admin_flag_reason_flagged;
      }
      if (row.quest_synthetic_reward !== null) {
        out.quest_synthetic_reward = row.quest_synthetic_reward;
      }
      if (row.lifecycle_transition_version !== null) {
        out.lifecycle_transition_version = Number(
          row.lifecycle_transition_version,
        );
      }
      if (row.lifecycle_transition_id !== null) {
        out.lifecycle_transition_id = row.lifecycle_transition_id;
      }
      const lifecycleOccurredAt = parsePgDate(row.lifecycle_occurred_at);
      if (lifecycleOccurredAt !== undefined) {
        out.lifecycle_occurred_at = lifecycleOccurredAt;
      }
      const createdAt = parsePgDate(row.created_at);
      if (createdAt !== undefined) out.createdAt = createdAt;
      const updatedAt = parsePgDate(row.updated_at);
      if (updatedAt !== undefined) out.updatedAt = updatedAt;
      return out;
    });
  }

  async readScoreStateSourceHashes(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreStateRow[]> {
    const questHex = requireObjectIdHex(questId);
    const rows = await this.executor(tx).query<PgStateEvidenceRow>(pgSql`
      SELECT
        id,
        quest_id,
        conversion_id,
        user_id,
        projection_version,
        status,
        score_active,
        score_active_kind,
        score_active_raw,
        source_payload_hash,
        source_payload_hash_kind,
        source_payload_hash_raw,
        stored_absent_keys,
        stored_null_keys,
        extra
      FROM ${this.statesTable}
      WHERE quest_id = ${questHex}
        AND projection_version = ${Math.trunc(projectionVersion)}
      ORDER BY id COLLATE "C" ASC
    `);

    return rows.map((row) =>
      decodeStateEvidenceRow(row, 'source_payload_hash'),
    );
  }

  async readScoreStateActivity(
    questId: Types.ObjectId,
    projectionVersion: number,
    conversionIds: Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<QuestScoreStateRow[]> {
    const conversionHexes = conversionIds.map((id) => requireObjectIdHex(id));
    if (conversionHexes.length === 0) return [];
    const questHex = requireObjectIdHex(questId);
    const rows = await this.executor(tx).query<PgStateEvidenceRow>(pgSql`
      SELECT
        id,
        quest_id,
        conversion_id,
        user_id,
        projection_version,
        status,
        score_active,
        score_active_kind,
        score_active_raw,
        source_payload_hash,
        source_payload_hash_kind,
        source_payload_hash_raw,
        stored_absent_keys,
        stored_null_keys,
        extra
      FROM ${this.statesTable}
      WHERE quest_id = ${questHex}
        AND projection_version = ${Math.trunc(projectionVersion)}
        AND conversion_id = ANY(${conversionHexes}::text[])
      ORDER BY id COLLATE "C" ASC
    `);

    return rows.map((row) => decodeStateEvidenceRow(row, 'score_active'));
  }

  async insertLegacyCanarySeed(
    seed: QuestScoreLegacyCanarySeedRows,
    tx: TransactionToken,
  ): Promise<void> {
    const db = this.executor(tx);
    const now = new Date();
    const nowBind = pgUtcBind(now);

    const event = seed.event;
    const state = seed.state;

    const eventIdHex =
      event._id !== undefined
        ? parseStrictObjectId(event._id, 'event._id')
        : new Types.ObjectId().toHexString();
    const eventQuestHex = parseStrictObjectId(event.quest_id, 'event.quest_id');
    const eventConversionHex = parseStrictObjectId(
      event.conversion_id,
      'event.conversion_id',
    );
    const eventUserHex = parseStrictObjectId(event.user_id, 'event.user_id');
    const eventKey = parseStrictString(event.event_key, 'event.event_key');
    const eventIdentity = parseStrictString(
      event.canonical_provider_identity,
      'event.canonical_provider_identity',
    );
    const eventStatus = parseStrictString(event.status, 'event.status');
    const eventClass = parseStrictString(
      event.classification,
      'event.classification',
    );
    const eventReason = parseStrictString(event.reason, 'event.reason');
    const eventFrozenScore = parseFiniteNumber(
      event.frozen_score,
      'event.frozen_score',
    );
    if (eventFrozenScore < 0) {
      throw new RangeError('event.frozen_score must be >= 0');
    }
    const eventDelta = parseFiniteNumber(event.delta, 'event.delta');
    const eventEpoch = parseStrictInteger(event.epoch, 'event.epoch');
    const eventFxCurrency = parseStrictString(
      event.fx_currency,
      'event.fx_currency',
    );
    const eventFxRate = parseFiniteNumber(
      event.fx_rate_to_thb,
      'event.fx_rate_to_thb',
    );
    if (eventFxRate <= 0) {
      throw new RangeError('event.fx_rate_to_thb must be > 0');
    }
    const eventFxSource = parseStrictString(event.fx_source, 'event.fx_source');
    const eventFxAsOf = parseStrictDate(event.fx_as_of, 'event.fx_as_of');
    const eventSourceHash = parseStrictString(
      event.source_payload_hash,
      'event.source_payload_hash',
    );
    const eventInputHash = parseStrictString(
      event.score_input_hash,
      'event.score_input_hash',
    );
    const eventScoreAt = parseStrictDate(
      event.score_conversion_at,
      'event.score_conversion_at',
    );
    const eventObservedAt = parseStrictDate(
      event.observed_at,
      'event.observed_at',
    );
    const eventVersion = parseStrictInteger(
      event.projection_version,
      'event.projection_version',
    );

    const stateIdHex =
      state._id !== undefined
        ? parseStrictObjectId(state._id, 'state._id')
        : new Types.ObjectId().toHexString();
    const stateQuestHex = parseStrictObjectId(state.quest_id, 'state.quest_id');
    const stateConversionHex = parseStrictObjectId(
      state.conversion_id,
      'state.conversion_id',
    );
    const stateUserHex = parseStrictObjectId(state.user_id, 'state.user_id');
    const stateIdentity =
      state.canonical_provider_identity !== undefined
        ? parseStrictString(
            state.canonical_provider_identity,
            'state.canonical_provider_identity',
          )
        : null;
    const stateVersion =
      state.projection_version !== undefined
        ? parseStrictInteger(
            state.projection_version,
            'state.projection_version',
          )
        : null;
    const stateStatus = parseStrictString(state.status, 'state.status');
    const stateClass =
      state.classification !== undefined
        ? parseStrictString(state.classification, 'state.classification')
        : null;
    const stateReason =
      state.reason !== undefined
        ? parseStrictString(state.reason, 'state.reason')
        : null;
    const stateScoreActive =
      state.score_active !== undefined
        ? parseStrictBoolean(state.score_active, 'state.score_active')
        : null;
    const stateFrozenScore =
      state.frozen_score !== undefined
        ? parseFiniteNumber(state.frozen_score, 'state.frozen_score')
        : null;
    if (stateFrozenScore !== null && stateFrozenScore < 0) {
      throw new RangeError('state.frozen_score must be >= 0');
    }
    const stateFxCurrency =
      state.fx_currency !== undefined
        ? parseStrictString(state.fx_currency, 'state.fx_currency')
        : null;
    const stateFxRate =
      state.fx_rate_to_thb !== undefined
        ? parseFiniteNumber(state.fx_rate_to_thb, 'state.fx_rate_to_thb')
        : null;
    if (stateFxRate !== null && stateFxRate <= 0) {
      throw new RangeError('state.fx_rate_to_thb must be > 0');
    }
    const stateFxSource =
      state.fx_source !== undefined
        ? parseStrictString(state.fx_source, 'state.fx_source')
        : null;
    const stateFxAsOf =
      state.fx_as_of !== undefined
        ? parseStrictDate(state.fx_as_of, 'state.fx_as_of')
        : null;
    const stateEpoch =
      state.epoch !== undefined
        ? parseStrictInteger(state.epoch, 'state.epoch')
        : null;
    const stateMerchantId =
      state.merchant_id !== undefined
        ? parseStrictInteger(state.merchant_id, 'state.merchant_id')
        : null;
    const stateSourceHash =
      state.source_payload_hash !== undefined
        ? parseStrictString(
            state.source_payload_hash,
            'state.source_payload_hash',
          )
        : null;
    const stateInputHash =
      state.score_input_hash !== undefined
        ? parseStrictString(state.score_input_hash, 'state.score_input_hash')
        : null;
    const stateScoreAt =
      state.score_conversion_at !== undefined
        ? parseStrictDate(
            state.score_conversion_at,
            'state.score_conversion_at',
          )
        : null;
    const stateObservedAt =
      state.last_observed_at !== undefined
        ? parseStrictDate(state.last_observed_at, 'state.last_observed_at')
        : null;
    const stateTransitionVersion =
      state.source_transition_version !== undefined
        ? parseStrictInteger(
            state.source_transition_version,
            'state.source_transition_version',
          )
        : null;

    try {
      await db.execute(pgSql`
        INSERT INTO ${this.eventsTable} (
          id, event_key, quest_id, conversion_id, canonical_provider_identity,
          user_id, status, classification, reason, frozen_score, delta, epoch,
          fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
          source_payload_hash, score_input_hash, score_conversion_at,
          observed_at, projection_version, event_kind, replay_generation,
          created_at, updated_at, version
        ) VALUES (
          ${eventIdHex},
          ${eventKey},
          ${eventQuestHex},
          ${eventConversionHex},
          ${eventIdentity},
          ${eventUserHex},
          ${eventStatus},
          ${eventClass},
          ${eventReason},
          ${String(eventFrozenScore)}::numeric,
          ${String(eventDelta)}::numeric,
          ${eventEpoch}::int,
          ${eventFxCurrency},
          ${String(eventFxRate)}::numeric,
          ${eventFxSource},
          ${pgUtcBind(eventFxAsOf)},
          ${eventSourceHash},
          ${eventInputHash},
          ${pgUtcBind(eventScoreAt)},
          ${pgUtcBind(eventObservedAt)},
          ${eventVersion}::int,
          ${event.event_kind !== undefined ? String(event.event_kind) : null},
          ${
            event.replay_generation !== undefined
              ? parseStrictInteger(
                  event.replay_generation,
                  'event.replay_generation',
                )
              : null
          },
          ${nowBind},
          ${nowBind},
          0
        )
      `);

      await db.execute(pgSql`
        INSERT INTO ${this.statesTable} (
          id, quest_id, conversion_id, canonical_provider_identity, user_id,
          projection_version, status, classification, reason, score_active,
          frozen_score, fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
          epoch, merchant_id, source_payload_hash, score_input_hash,
          score_conversion_at, last_observed_at, source_transition_version,
          created_at, updated_at, version
        ) VALUES (
          ${stateIdHex},
          ${stateQuestHex},
          ${stateConversionHex},
          ${stateIdentity},
          ${stateUserHex},
          ${stateVersion}::int,
          ${stateStatus},
          ${stateClass},
          ${stateReason},
          ${stateScoreActive},
          ${stateFrozenScore !== null ? String(stateFrozenScore) : null}::numeric,
          ${stateFxCurrency},
          ${stateFxRate !== null ? String(stateFxRate) : null}::numeric,
          ${stateFxSource},
          ${stateFxAsOf !== null ? pgUtcBind(stateFxAsOf) : null},
          ${stateEpoch}::int,
          ${stateMerchantId}::bigint,
          ${stateSourceHash},
          ${stateInputHash},
          ${stateScoreAt !== null ? pgUtcBind(stateScoreAt) : null},
          ${stateObservedAt !== null ? pgUtcBind(stateObservedAt) : null},
          ${stateTransitionVersion}::int,
          ${nowBind},
          ${nowBind},
          0
        )
      `);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async readRankedProjections(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreProjectionEvidenceRow[]> {
    const questHex = requireObjectIdHex(questId);
    const rows = await this.executor(tx).query<PgRankedProjectionRow>(pgSql`
      SELECT
        p.id,
        p.quest_id,
        p.user_id,
        p.projection_version,
        p.score,
        p.conversion_points,
        p.merchant_bonus_points,
        p.threshold_bonus_points,
        p.referral_points,
        p.social_points,
        p.active_merchant_ids,
        p.source_high_water,
        p.point_source_high_water,
        ${pgUtcSelect('p.projected_at', 'projected_at')},
        ${pgUtcSelect('p.created_at', 'created_at')},
        ${pgUtcSelect('p.updated_at', 'updated_at')}
      FROM ${this.projectionsTable} p
      INNER JOIN ${this.usersTable} u ON u.id = p.user_id
      WHERE p.quest_id = ${questHex}
        AND p.projection_version = ${Math.trunc(projectionVersion)}
        AND p.score > 0
      ORDER BY p.score DESC, p.user_id COLLATE "C" ASC
    `);

    return rows.map(
      (row) =>
        ({
          _id: toObjectId(row.id),
          quest_id: toObjectId(String(row.quest_id)),
          user_id: toObjectId(String(row.user_id)),
          projection_version: Number(row.projection_version),
          score: Number(row.score),
          conversion_points: Number(row.conversion_points),
          ...(row.merchant_bonus_points !== null
            ? { merchant_bonus_points: Number(row.merchant_bonus_points) }
            : {}),
          threshold_bonus_points: Number(row.threshold_bonus_points),
          referral_points: Number(row.referral_points),
          social_points: Number(row.social_points),
          source_high_water: row.source_high_water,
        }) as QuestScoreProjectionEvidenceRow,
    );
  }
}

function decodeStateEvidenceRow(
  row: PgStateEvidenceRow,
  field: 'source_payload_hash' | 'score_active',
): QuestScoreStateRow {
  const nulls = new Set(row.stored_null_keys ?? []);
  const absents = new Set(row.stored_absent_keys ?? []);
  const extra = row.extra ?? {};
  const out: QuestScoreStateRow = {
    _id: toObjectId(row.id),
  };
  if (row.conversion_id !== null) {
    out.conversion_id = toObjectId(row.conversion_id);
  }

  if (field === 'source_payload_hash') {
    if (!absents.has('source_payload_hash')) {
      if (nulls.has('source_payload_hash')) {
        out.source_payload_hash = null;
      } else if (
        row.source_payload_hash_kind !== null &&
        row.source_payload_hash_raw !== null &&
        row.source_payload_hash_raw !== undefined
      ) {
        out.source_payload_hash = unwrapRawValue(row.source_payload_hash_raw);
      } else if (row.source_payload_hash !== null) {
        out.source_payload_hash = row.source_payload_hash;
      } else if (
        Object.prototype.hasOwnProperty.call(extra, 'source_payload_hash')
      ) {
        out.source_payload_hash = unwrapRawValue(extra.source_payload_hash);
      }
    }
  } else {
    if (!absents.has('score_active')) {
      if (nulls.has('score_active')) {
        out.score_active = null;
      } else if (
        row.score_active_kind !== null &&
        row.score_active_raw !== null &&
        row.score_active_raw !== undefined
      ) {
        out.score_active = unwrapRawValue(row.score_active_raw);
      } else if (row.score_active !== null) {
        out.score_active = row.score_active;
      } else if (Object.prototype.hasOwnProperty.call(extra, 'score_active')) {
        out.score_active = unwrapRawValue(extra.score_active);
      }
    }
  }
  return out;
}
