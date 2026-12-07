import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  MemberSummaryPort,
  type MemberConversionTotal,
  type MemberWithdrawalTotal,
} from './member-summary.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const VALID_SCHEMA = /^[a-z0-9_]+$/;

type ConversionTotalSqlRow = {
  currency_group: string;
  count: string | number;
  cashback_total: string;
};

type WithdrawalTotalSqlRow = {
  currency_group: string;
  count: string | number;
  withdrawn_total: string;
};

function requireObjectIdHex(memberId: string): string {
  if (typeof memberId !== 'string' || !OBJECT_ID_HEX.test(memberId)) {
    throw new Error(
      `MemberSummaryPort requires a 24-character hex member id (got ${String(memberId)})`,
    );
  }
  return memberId.toLowerCase();
}

function userMatchSql(lowerHex: string, exactMemberId: string) {
  return pgSql`(
    ((user_id_kind IS NULL OR user_id_kind = 'objectid') AND user_id = ${lowerHex})
    OR (user_id_kind = 'string' AND (user_id_raw #>> '{}') COLLATE "C" = ${exactMemberId})
  )`;
}

const CONVERSION_CURRENCY_GROUP_SQL = pgRaw(`CASE
  WHEN 'currency' = ANY(COALESCE(stored_absent_keys, '{}'))
    OR 'currency' = ANY(COALESCE(stored_null_keys, '{}'))
    OR currency IS NULL
  THEN 'THB'
  ELSE currency
END`);

const WITHDRAW_CURRENCY_GROUP_SQL = pgRaw(`CASE
  WHEN 'currency' = ANY(COALESCE(stored_absent_keys, '{}'))
    OR 'currency' = ANY(COALESCE(stored_null_keys, '{}'))
    OR currency_kind IN ('absent', 'null')
    OR currency_raw = 'null'::jsonb
    OR currency IS NULL
  THEN 'THB'
  ELSE COALESCE(currency_raw #>> '{}', currency)
END`);

const CONVERSION_STATUS_SQL = pgRaw(`CASE
  WHEN 'conversion_status' = ANY(COALESCE(stored_absent_keys, '{}'))
    OR 'conversion_status' = ANY(COALESCE(stored_null_keys, '{}'))
    OR conversion_status_raw = 'null'::jsonb
  THEN NULL
  ELSE COALESCE(conversion_status_raw #>> '{}', conversion_status)
END`);

const WITHDRAW_STATUS_SQL = pgRaw(`COALESCE(
  CASE
    WHEN 'status' = ANY(COALESCE(stored_absent_keys, '{}'))
      OR 'status' = ANY(COALESCE(stored_null_keys, '{}'))
      OR status_kind IN ('absent', 'null')
      OR status_raw = 'null'::jsonb
    THEN NULL
    ELSE COALESCE(status_raw #>> '{}', status)
  END,
  ''
)`);

export class PostgresMemberSummaryAdapter extends MemberSummaryPort {
  private readonly executor: PgQueryExecutor;
  private readonly schema: string | undefined;

  constructor(poolOrExecutor: Pool | PgQueryExecutor, schema?: string) {
    super();
    if (schema !== undefined && !VALID_SCHEMA.test(schema)) {
      throw new Error(`Invalid Postgres schema identifier: ${schema}`);
    }
    this.executor = toPgExecutor(poolOrExecutor);
    this.schema = schema;
  }

  conversionTotals(memberId: string): Promise<MemberConversionTotal[]> {
    const lowerHex = requireObjectIdHex(memberId);
    const query = pgSql`
      SELECT
        ${CONVERSION_CURRENCY_GROUP_SQL} AS currency_group,
        COUNT(*)::int AS count,
        SUM(
          CASE
            WHEN 'locked_cashback' = ANY(COALESCE(stored_absent_keys, '{}'))
              OR 'locked_cashback' = ANY(COALESCE(stored_null_keys, '{}'))
              OR (locked_cashback_kind IS NOT NULL AND locked_cashback_kind <> 'number')
              OR locked_cashback IS NULL
            THEN 0::numeric
            ELSE locked_cashback
          END
        )::text AS cashback_total
      FROM ${pgTable('conversions', this.schema)}
      WHERE ${userMatchSql(lowerHex, memberId)}
        AND (${CONVERSION_STATUS_SQL}) IS DISTINCT FROM 'rejected'
      GROUP BY 1
    `;
    return this.executor.query<ConversionTotalSqlRow>(query).then((rows) =>
      rows.map((row) => ({
        _id: row.currency_group,
        count: Number(row.count),
        cashback_total: Number(row.cashback_total),
      })),
    );
  }

  withdrawalTotals(memberId: string): Promise<MemberWithdrawalTotal[]> {
    const lowerHex = requireObjectIdHex(memberId);
    const query = pgSql`
      SELECT
        ${WITHDRAW_CURRENCY_GROUP_SQL} AS currency_group,
        COUNT(*)::int AS count,
        SUM(
          CASE
            WHEN 'amount_net' = ANY(COALESCE(stored_absent_keys, '{}'))
              OR 'amount_net' = ANY(COALESCE(stored_null_keys, '{}'))
              OR (amount_net_kind IS NOT NULL AND amount_net_kind <> 'number')
              OR amount_net IS NULL
            THEN 0::numeric
            ELSE amount_net
          END
        )::text AS withdrawn_total
      FROM ${pgTable('withdraws', this.schema)}
      WHERE ${userMatchSql(lowerHex, memberId)}
        AND ${WITHDRAW_STATUS_SQL} NOT IN ('rejected', 'returned')
        AND parent_withdraw_id IS NULL
        AND (
          parent_withdraw_id_kind IS NULL
          OR parent_withdraw_id_kind IN ('absent', 'null')
        )
      GROUP BY 1
    `;
    return this.executor.query<WithdrawalTotalSqlRow>(query).then((rows) =>
      rows.map((row) => ({
        _id: row.currency_group,
        count: Number(row.count),
        withdrawn_total: Number(row.withdrawn_total),
      })),
    );
  }
}
