import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  decodeStampedOrMarkerDate,
  marketScopeSql,
  requireObjectIdHex,
  utcCol,
} from '../admin-pg-read.helpers';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import { AdminLookupPort, type AdminLookupRow } from './admin-lookup.port';

const READ_MAX_TIME_MS = 3_000;

const CONVERSION_SELECT = pgRaw(`
  merchant_id::text AS merchant_id,
  offer_name,
  adv_sub1,
  adv_sub2,
  adv_sub3,
  adv_sub4,
  adv_sub5,
  conversion_id::text AS conversion_id,
  conversion_id_kind,
  conversion_id_raw,
  provider_conversion_id,
  quest_synthetic_reward,
  reward_idempotency_key,
  quest_payout_key,
  conversion_status,
  ${utcCol('datetime_conversion')},
  datetime_conversion_kind,
  datetime_conversion_raw,
  user_id,
  user_id_kind,
  user_id_raw,
  market,
  stored_null_keys,
  stored_absent_keys
`);

type ConversionLookupSqlRow = {
  merchant_id: string;
  offer_name: string;
  adv_sub1: string | null;
  adv_sub2: string | null;
  adv_sub3: string | null;
  adv_sub4: string | null;
  adv_sub5: string | null;
  conversion_id: string;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  provider_conversion_id: string | null;
  quest_synthetic_reward: boolean | null;
  reward_idempotency_key: string | null;
  quest_payout_key: string | null;
  conversion_status: string;
  datetime_conversion: string;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  market: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

type WithdrawLookupSqlRow = {
  id: string;
  user_id: string;
  user_id_kind: string | null;
  user_id_raw: unknown;
  status: string;
  market: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
};

type ClaimLookupSqlRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  order_id: string | null;
  order_id_legacy: string | null;
  status: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  offer_snapshot: Record<string, unknown> | null;
};

function setIfPresentOrExplicitNull(
  out: AdminLookupRow,
  key: string,
  value: unknown,
  nullKeys: Set<string>,
  absentKeys: Set<string>,
): void {
  if (absentKeys.has(key)) return;
  if (value !== null && value !== undefined) {
    out[key] = value;
  } else if (nullKeys.has(key)) {
    out[key] = null;
  }
}

function decodeUserId(
  userId: string | null,
  kind: string | null,
  raw: unknown,
  nullKeys: Set<string>,
  absentKeys: Set<string>,
): { present: boolean; value?: unknown } {
  if (absentKeys.has('user_id')) return { present: false };
  if (kind === 'null') return { present: true, value: null };
  if (kind === 'string' && raw !== undefined && raw !== null) {
    return { present: true, value: raw };
  }
  if (userId !== null && userId !== undefined) {
    return { present: true, value: userId };
  }
  if (nullKeys.has('user_id')) return { present: true, value: null };
  return { present: false };
}

function mapConversionRow(row: ConversionLookupSqlRow): AdminLookupRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const absentKeys = new Set(row.stored_absent_keys ?? []);
  const out: AdminLookupRow = {};

  setIfPresentOrExplicitNull(
    out,
    'merchant_id',
    row.merchant_id !== null && !absentKeys.has('merchant_id')
      ? Number(row.merchant_id)
      : null,
    nullKeys,
    absentKeys,
  );
  setIfPresentOrExplicitNull(
    out,
    'offer_name',
    row.offer_name,
    nullKeys,
    absentKeys,
  );
  for (const [key, value] of [
    ['adv_sub1', row.adv_sub1],
    ['adv_sub2', row.adv_sub2],
    ['adv_sub3', row.adv_sub3],
    ['adv_sub4', row.adv_sub4],
    ['adv_sub5', row.adv_sub5],
  ] as const) {
    setIfPresentOrExplicitNull(out, key, value, nullKeys, absentKeys);
  }

  if (!absentKeys.has('conversion_id')) {
    if (row.conversion_id_kind === 'string') {
      out.conversion_id = row.conversion_id_raw;
    } else if (row.conversion_id !== null) {
      out.conversion_id = Number(row.conversion_id);
    } else if (nullKeys.has('conversion_id')) {
      out.conversion_id = null;
    }
  }

  for (const [key, value] of [
    ['provider_conversion_id', row.provider_conversion_id],
    ['quest_synthetic_reward', row.quest_synthetic_reward],
    ['reward_idempotency_key', row.reward_idempotency_key],
    ['quest_payout_key', row.quest_payout_key],
    ['conversion_status', row.conversion_status],
  ] as const) {
    setIfPresentOrExplicitNull(out, key, value, nullKeys, absentKeys);
  }

  if (!absentKeys.has('datetime_conversion')) {
    const dt = decodeStampedOrMarkerDate(
      row.datetime_conversion,
      row.datetime_conversion_kind,
      row.datetime_conversion_raw,
      'conversion.datetime_conversion',
    );
    if (dt !== undefined) out.datetime_conversion = dt;
    else if (nullKeys.has('datetime_conversion'))
      out.datetime_conversion = null;
  }

  const decodedUser = decodeUserId(
    row.user_id,
    row.user_id_kind,
    row.user_id_raw,
    nullKeys,
    absentKeys,
  );
  if (decodedUser.present) {
    out.user_id = decodedUser.value;
  }

  setIfPresentOrExplicitNull(out, 'market', row.market, nullKeys, absentKeys);
  return out;
}

function mapPayoutRow(row: WithdrawLookupSqlRow): AdminLookupRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const absentKeys = new Set(row.stored_absent_keys ?? []);
  const out: AdminLookupRow = { _id: row.id };

  const decodedUser = decodeUserId(
    row.user_id,
    row.user_id_kind,
    row.user_id_raw,
    nullKeys,
    absentKeys,
  );
  if (decodedUser.present) out.user_id = decodedUser.value;

  setIfPresentOrExplicitNull(out, 'status', row.status, nullKeys, absentKeys);
  setIfPresentOrExplicitNull(out, 'market', row.market, nullKeys, absentKeys);

  if (!absentKeys.has('createdAt')) {
    const createdAt = decodeStampedOrMarkerDate(
      row.created_at,
      row.created_at_kind,
      row.created_at_raw,
      'withdraw.createdAt',
    );
    if (createdAt !== undefined) out.createdAt = createdAt;
    else if (nullKeys.has('createdAt')) out.createdAt = null;
  }

  return out;
}

function mapClaimRow(row: ClaimLookupSqlRow): AdminLookupRow {
  const empty = new Set<string>();
  const out: AdminLookupRow = { _id: row.id };

  const decodedUser = decodeUserId(
    row.user_id,
    row.user_id_kind,
    row.user_id_raw,
    empty,
    empty,
  );
  if (decodedUser.present) out.user_id = decodedUser.value;
  if (row.order_id !== null && row.order_id !== undefined) {
    out.order_id = row.order_id;
  }
  if (row.order_id_legacy !== null && row.order_id_legacy !== undefined) {
    out.orderId = row.order_id_legacy;
  }
  if (row.status !== null && row.status !== undefined) {
    out.status = row.status;
  }
  const createdAt = decodeStampedOrMarkerDate(
    row.created_at,
    row.created_at_kind,
    row.created_at_raw,
    'mission_order.createdAt',
  );
  if (createdAt !== undefined) out.createdAt = createdAt;

  if (
    row.offer_snapshot !== null &&
    row.offer_snapshot !== undefined &&
    typeof row.offer_snapshot === 'object'
  ) {
    out.offer_snapshot =
      'name' in row.offer_snapshot && row.offer_snapshot.name !== undefined
        ? { name: row.offer_snapshot.name }
        : {};
  }

  return out;
}

function whereAnd(clauses: PgSqlFragment[]): PgSqlFragment {
  return clauses.length === 0 ? pgSql`TRUE` : pgJoin(clauses, ' AND ');
}

/**
 * PostgreSQL adapter for {@link AdminLookupPort} backed by `conversions`,
 * `withdraws`, and `mission_orders`. Enforces the 3-second statement timeout
 * matching MongoDB `maxTimeMS` and preserves exact market scoping and plain
 * row shape parity.
 */
@Injectable()
export class PostgresAdminLookupAdapter extends AdminLookupPort {
  private readonly executor: PgPoolExecutor;
  private readonly conversionsTable;
  private readonly withdrawsTable;
  private readonly claimsTable;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.conversionsTable = pgTable('conversions', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.claimsTable = pgTable('mission_orders', schema);
  }

  async findConversionsById(
    conversionId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<AdminLookupRow[]> {
    const trimmed = conversionId.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw Object.assign(
        new Error(
          `Cast to Number failed for value "${conversionId}" at path "conversion_id"`,
        ),
        { name: 'CastError' },
      );
    }
    const numericId = Number(trimmed);
    const clauses: PgSqlFragment[] = [
      pgSql`conversion_id = ${numericId}`,
      pgSql`conversion_id_kind IS DISTINCT FROM 'string'`,
    ];
    const scope = marketScopeSql(countrySet);
    if (scope) clauses.push(scope);

    const rows = await this.executor.runWithStatementTimeout(
      String(READ_MAX_TIME_MS),
      (exec) =>
        exec.query<ConversionLookupSqlRow>(pgSql`
          SELECT ${CONVERSION_SELECT}
          FROM ${this.conversionsTable}
          WHERE ${whereAnd(clauses)}
          ORDER BY datetime_conversion DESC NULLS LAST
          LIMIT ${limit}
        `),
    );
    return rows.map(mapConversionRow);
  }

  async findConversionsByOrderKey(
    key: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<AdminLookupRow[]> {
    const clauses: PgSqlFragment[] = [pgSql`${key} = ANY(order_number_keys)`];
    const scope = marketScopeSql(countrySet);
    if (scope) clauses.push(scope);

    const rows = await this.executor.runWithStatementTimeout(
      String(READ_MAX_TIME_MS),
      (exec) =>
        exec.query<ConversionLookupSqlRow>(pgSql`
          SELECT ${CONVERSION_SELECT}
          FROM ${this.conversionsTable}
          WHERE ${whereAnd(clauses)}
          ORDER BY datetime_conversion DESC NULLS LAST
          LIMIT ${limit}
        `),
    );
    return rows.map(mapConversionRow);
  }

  findPayoutById(
    payoutId: string,
    countrySet: AdminCountrySet,
  ): Promise<AdminLookupRow[]> {
    const idHex = requireObjectIdHex(payoutId, 'payoutId');
    const clauses: PgSqlFragment[] = [pgSql`id = ${idHex}`];
    const scope = marketScopeSql(countrySet);
    if (scope) clauses.push(scope);

    return this.executor
      .runWithStatementTimeout(String(READ_MAX_TIME_MS), (exec) =>
        exec.query<WithdrawLookupSqlRow>(pgSql`
          SELECT
            id,
            user_id,
            user_id_kind,
            user_id_raw,
            status,
            market,
            ${pgRaw(utcCol('created_at'))},
            created_at_kind,
            created_at_raw,
            stored_null_keys,
            stored_absent_keys
          FROM ${this.withdrawsTable}
          WHERE ${whereAnd(clauses)}
          LIMIT 1
        `),
      )
      .then((rows) => rows.map(mapPayoutRow));
  }

  findClaimById(claimId: string): Promise<AdminLookupRow[]> {
    const idHex = requireObjectIdHex(claimId, 'claimId');
    return this.executor
      .runWithStatementTimeout(String(READ_MAX_TIME_MS), (exec) =>
        exec.query<ClaimLookupSqlRow>(pgSql`
          SELECT
            id,
            user_id,
            user_id_kind,
            user_id_raw,
            order_id,
            order_id_legacy,
            status,
            ${pgRaw(utcCol('created_at'))},
            created_at_kind,
            created_at_raw,
            offer_snapshot
          FROM ${this.claimsTable}
          WHERE id = ${idHex}
          LIMIT 1
        `),
      )
      .then((rows) => rows.map(mapClaimRow));
  }
}
