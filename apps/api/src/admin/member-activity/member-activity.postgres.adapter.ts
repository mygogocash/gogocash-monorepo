import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

import {
  buildPgConversionPayoutNewSql,
  conversionOfferJoinSql,
  marketScopeSql,
  requireObjectIdHex,
  toUtcDate,
  utcCol,
} from '../admin-pg-read.helpers';
import {
  MEMBER_ACTIVITY_EVENT_READS,
  MemberActivityPort,
  type MemberActivityEventQuery,
  type MemberActivityEventRow,
  type MemberActivityFeeRate,
  type MemberActivitySource,
  type MyCashbackAccountRow,
} from './member-activity.port';
import type { MemberActivityCoreType } from './member-activity.types';

const REFERRAL_LIST_MARKET = 'TH';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

type SqlCondition = {
  table: PgRawSql;
  alias: string;
  source: MemberActivitySource;
  timeCol: string;
  where: PgSqlFragment;
};

type FeeRateSqlRow = {
  system: string | number | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  max_cap: string | number | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
};

type WithdrawSqlRow = {
  id: string;
  status: string;
  status_raw: unknown;
  amount_total: string | number;
  amount_total_raw: unknown;
  amount_net: string | number;
  amount_net_kind: string | null;
  amount_net_raw: unknown;
  currency: string;
  currency_kind: string | null;
  currency_raw: unknown;
  created_at_utc: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at_utc: string | null;
  approved_at_utc: string | null;
  paid_at_utc: string | null;
  returned_at_utc: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

type ConversionSqlRow = {
  id: string;
  offer_name: string;
  quest_synthetic_reward: boolean | null;
  conversion_status: string;
  conversion_status_raw: unknown;
  currency: string;
  payout: string | number;
  payout_kind: string | null;
  payout_raw: unknown;
  payout_new?: number | null;
  datetime_conversion_utc: string | null;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  lifecycle_occurred_at_utc: string | null;
  referral_bonus_reversal_open_at_utc: string | null;
  referral_bonus_reversal_final_at_utc: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

type AdjustmentSqlRow = {
  id: string;
  type: string;
  amount: string | number;
  currency: string | null;
  reason: string;
  created_at_utc: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  partner_reversal_kind: string | null;
  partner_reversal_subject: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type PointSqlRow = {
  id: string;
  type: string;
  type_raw: unknown;
  point: number;
  point_kind: string | null;
  point_raw: unknown;
  action: string;
  created_at_utc: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

type FriendSqlRow = {
  id: string;
  created_at_utc: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

function setOptionalDate(
  target: Record<string, unknown>,
  key: string,
  utcText: string | null,
  nullKeys: Set<string>,
  absentKeys?: Set<string>,
  dbKey = key,
): void {
  if (absentKeys?.has(dbKey) || absentKeys?.has(key)) return;
  if (nullKeys.has(dbKey) || nullKeys.has(key)) {
    target[key] = null;
    return;
  }
  if (utcText !== null) {
    target[key] = toUtcDate(utcText, key);
  }
}

function setMarkedDate(
  target: Record<string, unknown>,
  key: string,
  utcText: string | null,
  kind: string | null,
  raw: unknown,
  nullKeys: Set<string>,
  absentKeys?: Set<string>,
  dbKey = key,
): void {
  if (absentKeys?.has(dbKey) || absentKeys?.has(key)) return;
  if (kind === 'null' || nullKeys.has(dbKey) || nullKeys.has(key)) {
    target[key] = null;
    return;
  }
  if (kind === 'string' || kind === 'text' || kind === 'number') {
    target[key] = raw;
    return;
  }
  if (utcText !== null) {
    target[key] = toUtcDate(utcText, key);
  }
}

function decodeFeeValue(
  val: string | number | null,
  stored: boolean | null,
  kind: string | null,
  raw: string | null,
): { present: boolean; value: unknown } {
  if (kind === 'null') return { present: true, value: null };
  if (kind === 'text') return { present: true, value: raw };
  if ((kind === 'number' || stored === true) && val !== null) {
    return { present: true, value: Number(val) };
  }
  if (stored === true && val === null && kind === null) {
    return { present: true, value: null };
  }
  return { present: false, value: undefined };
}

function decodeScalar(
  val: string | number | boolean | null,
  kind: string | null,
  raw: unknown,
  asNumber = false,
): unknown {
  if (kind === 'null') return null;
  if (raw !== null && raw !== undefined) return raw;
  if (val === null) return null;
  return asNumber ? Number(val) : val;
}

@Injectable()
export class PostgresMemberActivityAdapter extends MemberActivityPort {
  private readonly executor: PgPoolExecutor;
  private readonly usersTable: PgRawSql;
  private readonly myCashbacksTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly adjustmentsTable: PgRawSql;
  private readonly pointsTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.usersTable = pgTable('users', schema);
    this.myCashbacksTable = pgTable('user_mycashbacks', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.adjustmentsTable = pgTable('wallet_adjustments', schema);
    this.pointsTable = pgTable('points', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async findMyCashbackAccount(
    id: string,
  ): Promise<MyCashbackAccountRow | null> {
    const hex = requireObjectIdHex(id, 'memberId');
    const row = await this.executor.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.myCashbacksTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? { _id: row.id } : null;
  }

  async firstFeeRate(): Promise<MemberActivityFeeRate | null> {
    const row = await this.executor.queryOne<FeeRateSqlRow>(pgSql`
      SELECT
        system,
        system_stored,
        system_kind,
        system_raw,
        max_cap,
        max_cap_stored,
        max_cap_kind,
        max_cap_raw
      FROM ${this.feeRatesTable}
      ORDER BY row_id ASC, id COLLATE "C" ASC
      LIMIT 1
    `);
    if (!row) return null;
    const fee: MemberActivityFeeRate = {};
    const sys = decodeFeeValue(
      row.system,
      row.system_stored,
      row.system_kind,
      row.system_raw,
    );
    if (sys.present) fee.system = sys.value;
    const cap = decodeFeeValue(
      row.max_cap,
      row.max_cap_stored,
      row.max_cap_kind,
      row.max_cap_raw,
    );
    if (cap.present) fee.max_cap = cap.value;
    return fee;
  }

  async eventRows(
    query: MemberActivityEventQuery,
    limit: number,
    fee: MemberActivityFeeRate | null,
  ): Promise<MemberActivityEventRow[]> {
    const spec = this.buildCondition(query);
    if (!spec) return [];
    const { alias, timeCol, where, source } = spec;
    const timeColRaw = pgRaw(`${alias}.${timeCol}`);
    const aliasIdRaw = pgRaw(`${alias}.id`);

    switch (source) {
      case 'conversion':
        return this.queryConversions(spec, limit, fee);
      case 'withdraw': {
        const rows = await this.executor.query<WithdrawSqlRow>(pgSql`
          SELECT
            w.id,
            w.status,
            w.status_raw,
            w.amount_total,
            w.amount_total_raw,
            w.amount_net,
            w.amount_net_kind,
            w.amount_net_raw,
            w.currency,
            w.currency_kind,
            w.currency_raw,
            ${pgRaw(utcCol('w.created_at', 'created_at_utc'))},
            w.created_at_kind,
            w.created_at_raw,
            ${pgRaw(utcCol('w.updated_at', 'updated_at_utc'))},
            ${pgRaw(utcCol('w.approved_at', 'approved_at_utc'))},
            ${pgRaw(utcCol('w.paid_at', 'paid_at_utc'))},
            ${pgRaw(utcCol('w.returned_at', 'returned_at_utc'))},
            w.stored_null_keys,
            w.stored_absent_keys
          FROM ${this.withdrawsTable} w
          WHERE ${where}
          ORDER BY ${timeColRaw} DESC, ${aliasIdRaw} COLLATE "C" DESC
          LIMIT ${limit}
        `);
        return rows.map((r) => this.mapWithdrawRow(r));
      }
      case 'adjustment': {
        const rows = await this.executor.query<AdjustmentSqlRow>(pgSql`
          SELECT
            a.id,
            a.type,
            a.amount,
            a.currency,
            a.reason,
            ${pgRaw(utcCol('a.created_at', 'created_at_utc'))},
            a.created_at_kind,
            a.created_at_raw,
            a.partner_reversal_kind,
            a.partner_reversal_subject,
            a.stored_null_keys,
            a.stored_absent_keys,
            a.extra
          FROM ${this.adjustmentsTable} a
          WHERE ${where}
          ORDER BY ${timeColRaw} DESC, ${aliasIdRaw} COLLATE "C" DESC
          LIMIT ${limit}
        `);
        return rows.map((r) => this.mapAdjustmentRow(r));
      }
      case 'point': {
        const rows = await this.executor.query<PointSqlRow>(pgSql`
          SELECT
            p.id,
            p.type,
            p.type_raw,
            p.point,
            p.point_kind,
            p.point_raw,
            p.action,
            ${pgRaw(utcCol('p.created_at', 'created_at_utc'))},
            p.created_at_kind,
            p.created_at_raw,
            p.stored_null_keys,
            p.stored_absent_keys
          FROM ${this.pointsTable} p
          WHERE ${where}
          ORDER BY ${timeColRaw} DESC, ${aliasIdRaw} COLLATE "C" DESC
          LIMIT ${limit}
        `);
        return rows.map((r) => this.mapPointRow(r));
      }
      case 'friend': {
        const rows = await this.executor.query<FriendSqlRow>(pgSql`
          SELECT
            u.id,
            ${pgRaw(utcCol('u.created_at', 'created_at_utc'))},
            u.created_at_kind,
            u.created_at_raw,
            u.stored_null_keys
          FROM ${this.usersTable} u
          WHERE ${where}
          ORDER BY ${timeColRaw} DESC, ${aliasIdRaw} COLLATE "C" DESC
          LIMIT ${limit}
        `);
        return rows.map((r) => this.mapFriendRow(r));
      }
    }
  }

  async countEvents(query: MemberActivityEventQuery): Promise<number> {
    const spec = this.buildCondition(query);
    if (!spec) return 0;
    const { table, alias, where } = spec;
    const row = await this.executor.queryOne<{ total: number }>(pgSql`
      SELECT COUNT(*)::int AS total
      FROM ${table} ${pgRaw(alias)}
      WHERE ${where}
    `);
    return row?.total ?? 0;
  }

  private async queryConversions(
    spec: SqlCondition,
    limit: number,
    fee: MemberActivityFeeRate | null,
  ): Promise<MemberActivityEventRow[]> {
    const timeColRaw = pgRaw(`c.${spec.timeCol}`);
    const payoutNewSelect = fee
      ? pgSql`, (${buildPgConversionPayoutNewSql({
          feeSystemPercent: Number(fee.system ?? 0),
          feeMaxCap: Number(fee.max_cap ?? 0),
        })})::double precision AS payout_new`
      : pgSql``;
    const offerJoin = fee ? conversionOfferJoinSql(this.offersTable) : pgSql``;

    const rows = await this.executor.query<ConversionSqlRow>(pgSql`
      SELECT
        c.id,
        c.offer_name,
        c.quest_synthetic_reward,
        c.conversion_status,
        c.conversion_status_raw,
        c.currency,
        c.payout,
        c.payout_kind,
        c.payout_raw
        ${payoutNewSelect},
        ${pgRaw(utcCol('c.datetime_conversion', 'datetime_conversion_utc'))},
        c.datetime_conversion_kind,
        c.datetime_conversion_raw,
        ${pgRaw(utcCol('c.lifecycle_occurred_at', 'lifecycle_occurred_at_utc'))},
        ${pgRaw(utcCol('c.referral_bonus_reversal_open_at', 'referral_bonus_reversal_open_at_utc'))},
        ${pgRaw(utcCol('c.referral_bonus_reversal_final_at', 'referral_bonus_reversal_final_at_utc'))},
        c.stored_null_keys,
        c.stored_absent_keys
      FROM (
        SELECT c.*
        FROM ${this.conversionsTable} c
        WHERE ${spec.where}
        ORDER BY ${timeColRaw} DESC, c.id COLLATE "C" DESC
        LIMIT ${limit}
      ) c
      ${offerJoin}
      ORDER BY ${timeColRaw} DESC, c.id COLLATE "C" DESC
    `);
    return rows.map((r) => this.mapConversionRow(r, fee !== null));
  }

  private buildCondition(query: MemberActivityEventQuery): SqlCondition | null {
    const memberHex = requireObjectIdHex(query.memberId, 'memberId');
    const { source, timeField } = MEMBER_ACTIVITY_EVENT_READS[query.type];
    const searchFields = searchFieldsOf(query.type);

    let searchSql: PgSqlFragment | null = null;
    if (query.search) {
      const clauses: PgSqlFragment[] = [];
      const aliasIdCol = pgRaw(`${aliasOf(source)}.id`);
      if (OBJECT_ID_HEX.test(query.search)) {
        const oid = new Types.ObjectId(query.search).toHexString();
        clauses.push(pgSql`${aliasIdCol} = ${oid}`);
      }
      for (const field of searchFields) {
        const colRef = pgRaw(`${aliasOf(source)}.${field}`);
        clauses.push(
          pgSql`POSITION(lower(${query.search}) IN lower(${colRef})) > 0`,
        );
      }
      if (clauses.length === 0) return null;
      searchSql =
        clauses.length === 1 ? clauses[0] : pgSql`(${pgJoin(clauses, ' OR ')})`;
    }

    const alias = aliasOf(source);
    const timeCol = timeColOf(timeField);
    const table = this.tableOf(source);
    const filters: PgSqlFragment[] = [];

    switch (source) {
      case 'withdraw':
        filters.push(
          pgSql`w.user_id = ${memberHex} AND (w.user_id_kind IS NULL OR w.user_id_kind = 'objectid')`,
        );
        if (query.type === 'withdrawal_rejected') {
          filters.push(pgSql`w.status = 'rejected' AND w.status_raw IS NULL`);
        }
        break;
      case 'conversion':
        filters.push(pgSql`(
          (c.user_id = ${memberHex}
            AND (c.user_id_kind IS NULL OR c.user_id_kind = 'objectid')
            AND NOT ('user_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
            AND NOT ('user_id' = ANY(COALESCE(c.stored_null_keys, '{}'::text[]))))
          OR c.aff_sub1 = ${'user_id:' + memberHex}
        )`);
        if (
          query.type === 'cashback_tracked' ||
          query.type === 'cashback_approved'
        ) {
          filters.push(pgSql`(
            c.quest_synthetic_reward IS DISTINCT FROM TRUE
            AND c.offer_name NOT IN (${QUEST_REWARD_OFFER_NAME}, ${REFERRAL_BONUS_OFFER_NAME})
          )`);
        }
        if (query.type === 'cashback_approved') {
          filters.push(pgSql`(
            c.conversion_status ~* '^\\s*(approved|paid)\\s*$'
            AND c.conversion_status_raw IS NULL
          )`);
        } else if (query.type === 'reward') {
          filters.push(pgSql`(
            c.offer_name IS DISTINCT FROM ${REFERRAL_BONUS_OFFER_NAME}
            AND (c.offer_name = ${QUEST_REWARD_OFFER_NAME} OR c.quest_synthetic_reward IS TRUE)
          )`);
        } else if (query.type === 'invite_reward') {
          filters.push(pgSql`c.offer_name = ${REFERRAL_BONUS_OFFER_NAME}`);
        }
        break;
      case 'adjustment':
        filters.push(pgSql`a.user_id = ${memberHex}`);
        filters.push(
          pgSql`a.type = ${query.type === 'wallet_credit' ? 'credit' : 'debit'}`,
        );
        break;
      case 'point':
        filters.push(
          pgSql`p.user_id = ${memberHex} AND p.user_id_kind = 'objectid'`,
        );
        filters.push(
          pgSql`p.type = ${query.type === 'points_earned' ? 'add' : 'remove'} AND p.type_raw IS NULL`,
        );
        break;
      case 'friend': {
        filters.push(pgSql`(
          u.referred_by = ${memberHex}
          AND (u.referred_by_kind IS NULL OR u.referred_by_kind = 'string')
          AND u.referred_by_raw IS NULL
          AND u.market = ${REFERRAL_LIST_MARKET}
        )`);
        const mkt = marketScopeSql(query.countrySet, 'u.market');
        if (mkt) filters.push(mkt);
        break;
      }
    }

    filters.push(validTimeSql(source, alias, timeCol, timeField));
    if (query.start) {
      filters.push(
        pgSql`${pgRaw(`${alias}.${timeCol}`)} >= ${query.start.toISOString()}::timestamptz`,
      );
    }
    if (query.endExclusive) {
      filters.push(
        pgSql`${pgRaw(`${alias}.${timeCol}`)} < ${query.endExclusive.toISOString()}::timestamptz`,
      );
    }
    if (searchSql) {
      filters.push(searchSql);
    }

    return {
      table,
      alias,
      source,
      timeCol,
      where: pgJoin(filters, ' AND '),
    };
  }

  private tableOf(source: MemberActivitySource): PgRawSql {
    switch (source) {
      case 'withdraw':
        return this.withdrawsTable;
      case 'conversion':
        return this.conversionsTable;
      case 'adjustment':
        return this.adjustmentsTable;
      case 'point':
        return this.pointsTable;
      case 'friend':
        return this.usersTable;
    }
  }

  private mapWithdrawRow(r: WithdrawSqlRow): MemberActivityEventRow {
    const nullKeys = new Set(r.stored_null_keys ?? []);
    const absentKeys = new Set(r.stored_absent_keys ?? []);
    const row: MemberActivityEventRow = {
      _id: r.id,
    };
    if (!absentKeys.has('status')) {
      row.status = nullKeys.has('status')
        ? null
        : decodeScalar(r.status, null, r.status_raw);
    }
    if (!absentKeys.has('amount_total')) {
      row.amount_total = nullKeys.has('amount_total')
        ? null
        : decodeScalar(r.amount_total, null, r.amount_total_raw, true);
    }
    if (!absentKeys.has('amount_net')) {
      row.amount_net = nullKeys.has('amount_net')
        ? null
        : decodeScalar(r.amount_net, r.amount_net_kind, r.amount_net_raw, true);
    }
    if (!absentKeys.has('currency')) {
      row.currency = nullKeys.has('currency')
        ? null
        : decodeScalar(r.currency, r.currency_kind, r.currency_raw);
    }
    setMarkedDate(
      row,
      'createdAt',
      r.created_at_utc,
      r.created_at_kind,
      r.created_at_raw,
      nullKeys,
      absentKeys,
      'created_at',
    );
    setOptionalDate(
      row,
      'updatedAt',
      r.updated_at_utc,
      nullKeys,
      absentKeys,
      'updated_at',
    );
    setOptionalDate(
      row,
      'approved_at',
      r.approved_at_utc,
      nullKeys,
      absentKeys,
    );
    setOptionalDate(row, 'paid_at', r.paid_at_utc, nullKeys, absentKeys);
    setOptionalDate(
      row,
      'returned_at',
      r.returned_at_utc,
      nullKeys,
      absentKeys,
    );
    return row;
  }

  private mapConversionRow(
    r: ConversionSqlRow,
    includePayoutNew: boolean,
  ): MemberActivityEventRow {
    const nullKeys = new Set(r.stored_null_keys ?? []);
    const absentKeys = new Set(r.stored_absent_keys ?? []);
    const row: MemberActivityEventRow = {
      _id: r.id,
      offer_name: r.offer_name,
    };
    if (absentKeys.has('quest_synthetic_reward')) {
      // leave absent
    } else if (nullKeys.has('quest_synthetic_reward')) {
      row.quest_synthetic_reward = null;
    } else if (r.quest_synthetic_reward !== null) {
      row.quest_synthetic_reward = r.quest_synthetic_reward;
    }
    row.conversion_status = decodeScalar(
      r.conversion_status,
      null,
      r.conversion_status_raw,
    );
    row.currency = r.currency;
    row.payout = decodeScalar(r.payout, r.payout_kind, r.payout_raw, true);
    if (includePayoutNew) {
      row.payoutNew = r.payout_new ?? null;
    }
    setMarkedDate(
      row,
      'datetime_conversion',
      r.datetime_conversion_utc,
      r.datetime_conversion_kind,
      r.datetime_conversion_raw,
      nullKeys,
      absentKeys,
      'datetime_conversion',
    );
    setOptionalDate(
      row,
      'lifecycle_occurred_at',
      r.lifecycle_occurred_at_utc,
      nullKeys,
      absentKeys,
    );
    setOptionalDate(
      row,
      'referral_bonus_reversal_open_at',
      r.referral_bonus_reversal_open_at_utc,
      nullKeys,
      absentKeys,
    );
    setOptionalDate(
      row,
      'referral_bonus_reversal_final_at',
      r.referral_bonus_reversal_final_at_utc,
      nullKeys,
      absentKeys,
    );
    return row;
  }

  private mapAdjustmentRow(r: AdjustmentSqlRow): MemberActivityEventRow {
    const nullKeys = new Set([
      ...(r.stored_null_keys ?? []),
      ...(Array.isArray(r.extra?.__null_keys)
        ? (r.extra.__null_keys as string[])
        : []),
    ]);
    const absentKeys = new Set(r.stored_absent_keys ?? []);
    const row: MemberActivityEventRow = {
      _id: r.id,
      type: r.type,
    };
    if (!absentKeys.has('amount')) {
      row.amount = nullKeys.has('amount') ? null : Number(r.amount);
    }
    if (!absentKeys.has('currency')) {
      if (nullKeys.has('currency')) {
        row.currency = null;
      } else if (r.currency !== null) {
        row.currency = r.currency;
      }
    }
    if (!absentKeys.has('reason')) {
      row.reason = nullKeys.has('reason') ? null : r.reason;
    }
    setMarkedDate(
      row,
      'createdAt',
      r.created_at_utc,
      r.created_at_kind,
      r.created_at_raw,
      nullKeys,
      absentKeys,
    );
    if (
      r.partner_reversal_kind !== null ||
      r.partner_reversal_subject !== null
    ) {
      const pr: Record<string, unknown> = {};
      if (r.partner_reversal_kind !== null) pr.kind = r.partner_reversal_kind;
      if (r.partner_reversal_subject !== null) {
        pr.subject = r.partner_reversal_subject;
      }
      row.partner_reversal = pr;
    }
    return row;
  }

  private mapPointRow(r: PointSqlRow): MemberActivityEventRow {
    const nullKeys = new Set(r.stored_null_keys ?? []);
    const absentKeys = new Set(r.stored_absent_keys ?? []);
    const row: MemberActivityEventRow = {
      _id: r.id,
      type: decodeScalar(r.type, null, r.type_raw),
      point: decodeScalar(r.point, r.point_kind, r.point_raw, true),
    };
    if (!absentKeys.has('action')) {
      row.action = nullKeys.has('action') ? null : r.action;
    }
    setMarkedDate(
      row,
      'createdAt',
      r.created_at_utc,
      r.created_at_kind,
      r.created_at_raw,
      nullKeys,
      undefined,
      'created_at',
    );
    return row;
  }

  private mapFriendRow(r: FriendSqlRow): MemberActivityEventRow {
    const nullKeys = new Set(r.stored_null_keys ?? []);
    const row: MemberActivityEventRow = { _id: r.id };
    setMarkedDate(
      row,
      'createdAt',
      r.created_at_utc,
      r.created_at_kind,
      r.created_at_raw,
      nullKeys,
      undefined,
      'created_at',
    );
    return row;
  }
}

function aliasOf(source: MemberActivitySource): string {
  switch (source) {
    case 'withdraw':
      return 'w';
    case 'conversion':
      return 'c';
    case 'adjustment':
      return 'a';
    case 'point':
      return 'p';
    case 'friend':
      return 'u';
  }
}

function timeColOf(timeField: string): string {
  switch (timeField) {
    case 'createdAt':
      return 'created_at';
    case 'updatedAt':
      return 'updated_at';
    default:
      return timeField;
  }
}

function searchFieldsOf(type: MemberActivityCoreType): readonly string[] {
  if (type === 'cashback_tracked' || type === 'cashback_approved') {
    return ['offer_name'];
  }
  if (type === 'wallet_credit' || type === 'wallet_debit') {
    return ['reason'];
  }
  return [];
}

function validTimeSql(
  source: MemberActivitySource,
  alias: string,
  timeCol: string,
  timeField: string,
): PgSqlFragment {
  const col = pgRaw(`${alias}.${timeCol}`);
  if (timeCol === 'created_at') {
    const kind = pgRaw(`${alias}.created_at_kind`);
    const raw = pgRaw(`${alias}.created_at_raw`);
    const base = pgSql`(${col} IS NOT NULL AND (${kind} IS NULL OR ${kind} = 'date') AND ${raw} IS NULL)`;
    if (source === 'withdraw') {
      return pgSql`(${base} AND NOT ('created_at' = ANY(COALESCE(w.stored_absent_keys, '{}'::text[]))) AND NOT ('created_at' = ANY(COALESCE(w.stored_null_keys, '{}'::text[]))))`;
    }
    return base;
  }
  if (timeCol === 'datetime_conversion') {
    return pgSql`(
      c.datetime_conversion IS NOT NULL
      AND (c.datetime_conversion_kind IS NULL OR c.datetime_conversion_kind = 'date')
      AND c.datetime_conversion_raw IS NULL
      AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
      AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
    )`;
  }
  if (source === 'withdraw') {
    return pgSql`(
      ${col} IS NOT NULL
      AND NOT (${timeCol} = ANY(COALESCE(w.stored_absent_keys, '{}'::text[])))
      AND NOT (${timeCol} = ANY(COALESCE(w.stored_null_keys, '{}'::text[])))
      AND (w.extra IS NULL OR (w.extra->'__kinds'->>${timeField}) IS NULL OR (w.extra->'__kinds'->>${timeField}) = 'date')
    )`;
  }
  return pgSql`(
    ${col} IS NOT NULL
    AND NOT (${timeCol} = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
    AND NOT (${timeCol} = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
    AND (c.extra IS NULL OR (c.extra->'__kinds'->>${timeField}) IS NULL OR (c.extra->'__kinds'->>${timeField}) = 'date')
  )`;
}
