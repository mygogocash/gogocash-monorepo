import type { Pool } from 'pg';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { DEFAULT_MARKET } from 'src/utils/market';

import { decodeStampedOrMarkerDate } from '../admin-pg-read.helpers';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import {
  UniversalSearchPort,
  type UniversalSearchClaimMatch,
  type UniversalSearchRow,
} from './universal-search.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const VALID_SCHEMA = /^[a-z0-9_]+$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias = `${col}_utc`): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function toUtcDate(value: string, label: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp for ${label}: ${value}`);
  }
  return parsed;
}

function requireObjectIdHex(value: string, label: string): string {
  if (typeof value !== 'string' || !OBJECT_ID_HEX.test(value)) {
    throw new Error(`Invalid ${label} id: ${String(value)}`);
  }
  return value.toLowerCase();
}

function validObjectIds(ids: readonly string[]): string[] {
  return ids
    .filter((id) => typeof id === 'string' && OBJECT_ID_HEX.test(id))
    .map((id) => id.toLowerCase());
}

function marketScopeSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (countrySet === 'all') return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const markets = [...countrySet];
  if (markets.includes(DEFAULT_MARKET)) {
    return pgSql`(market = ANY(${markets}::text[]) OR market IS NULL)`;
  }
  return pgSql`market = ANY(${markets}::text[])`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ConversionSqlRow = {
  merchant_id: string | number | null;
  offer_name: string | null;
  adv_sub1: string | null;
  adv_sub2: string | null;
  adv_sub3: string | null;
  adv_sub4: string | null;
  adv_sub5: string | null;
  conversion_id: string | number | null;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  provider_conversion_id: string | null;
  quest_synthetic_reward: boolean | null;
  reward_idempotency_key: string | null;
  quest_payout_key: string | null;
  conversion_status: string | null;
  datetime_conversion_utc: string | null;
  datetime_conversion_kind: string | null;
  datetime_conversion_raw: unknown;
  source: string | null;
  provider_account: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  market: string | null;
  tap_id: string | null;
  tap_id_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

type ClaimSqlRow = {
  id: string;
  order_id: string | null;
  order_id_legacy: string | null;
  status: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  purchase_date_utc: string | null;
  purchase_date_kind: string | null;
  purchase_date_raw: unknown;
  created_at_utc: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  offer_snapshot: unknown;
  partner_record_status: string | null;
  partner_record_conversion_ids: string[] | null;
  partner_record_conversion_ids_kind: string | null;
  partner_record_conversion_ids_raw: unknown;
};

type TapSqlRow = {
  id: string;
  user_id: string | null;
  offer_id: string | number | null;
  partner: string | null;
  flow: string | null;
  result: string | null;
  occurred_at_utc: string | null;
};

type PayoutSqlRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  status: string | null;
  rejection_code: string | null;
  amount_net: string | null;
  amount_net_kind: string | null;
  amount_net_raw: unknown;
  currency: string | null;
  market: string | null;
  created_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

type CompensationSqlRow = {
  id: string;
  user_id: string;
  amount: string;
  currency: string | null;
  created_at_utc: string | null;
  compensation_order_partner: string | null;
  compensation_order_shop_offer_id: string | number | null;
  compensation_order_shop_name: string | null;
  compensation_order_order_number: string | null;
  compensation_order_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

const CONVERSION_SELECT = pgRaw(`
  merchant_id::text AS merchant_id,
  offer_name,
  adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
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
  source,
  provider_account,
  user_id, user_id_kind, user_id_raw,
  market,
  tap_id, tap_id_raw,
  stored_absent_keys,
  stored_null_keys
`);

const PAYOUT_SELECT = pgRaw(`
  id,
  user_id, user_id_kind, user_id_raw,
  status,
  rejection_code,
  amount_net::text AS amount_net,
  amount_net_kind,
  amount_net_raw,
  currency,
  market,
  ${utcCol('created_at')},
  stored_absent_keys,
  stored_null_keys
`);

function mapConversionRow(row: ConversionSqlRow): UniversalSearchRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: UniversalSearchRow = {};

  if (!absent.has('merchant_id') && row.merchant_id !== null) {
    out.merchant_id = Number(row.merchant_id);
  }
  const textCols: Array<[keyof ConversionSqlRow, string]> = [
    ['offer_name', 'offer_name'],
    ['adv_sub1', 'adv_sub1'],
    ['adv_sub2', 'adv_sub2'],
    ['adv_sub3', 'adv_sub3'],
    ['adv_sub4', 'adv_sub4'],
    ['adv_sub5', 'adv_sub5'],
    ['provider_conversion_id', 'provider_conversion_id'],
    ['reward_idempotency_key', 'reward_idempotency_key'],
    ['quest_payout_key', 'quest_payout_key'],
    ['conversion_status', 'conversion_status'],
    ['source', 'source'],
    ['provider_account', 'provider_account'],
    ['market', 'market'],
  ];
  for (const [col, key] of textCols) {
    if (absent.has(key)) continue;
    if (nulls.has(key)) {
      out[key] = null;
      continue;
    }
    const val = row[col];
    if (val !== null) out[key] = val;
  }
  if (!absent.has('conversion_id')) {
    if (nulls.has('conversion_id') || row.conversion_id_kind === 'null') {
      out.conversion_id = null;
    } else if (
      row.conversion_id_kind === 'string' &&
      typeof row.conversion_id_raw === 'string'
    ) {
      out.conversion_id = row.conversion_id_raw;
    } else if (row.conversion_id !== null) {
      out.conversion_id = Number(row.conversion_id);
    }
  }
  if (!absent.has('quest_synthetic_reward')) {
    if (nulls.has('quest_synthetic_reward')) out.quest_synthetic_reward = null;
    else if (row.quest_synthetic_reward !== null) {
      out.quest_synthetic_reward = row.quest_synthetic_reward;
    }
  }
  if (!absent.has('datetime_conversion')) {
    if (nulls.has('datetime_conversion')) {
      out.datetime_conversion = null;
    } else {
      const dt = decodeStampedOrMarkerDate(
        row.datetime_conversion_utc,
        row.datetime_conversion_kind,
        row.datetime_conversion_raw,
        'conversions.datetime_conversion',
      );
      if (dt !== undefined) out.datetime_conversion = dt;
    }
  }
  if (!absent.has('user_id')) {
    if (nulls.has('user_id')) out.user_id = null;
    else if (
      row.user_id_kind === 'string' &&
      typeof row.user_id_raw === 'string'
    ) {
      out.user_id = row.user_id_raw;
    } else if (row.user_id !== null) {
      out.user_id = row.user_id;
    }
  }
  if (!absent.has('tap_id')) {
    if (nulls.has('tap_id')) out.tap_id = null;
    else if (row.tap_id !== null) out.tap_id = row.tap_id;
    else if (typeof row.tap_id_raw === 'string') out.tap_id = row.tap_id_raw;
  }

  return out;
}

function mapClaimRow(row: ClaimSqlRow): UniversalSearchRow {
  const out: UniversalSearchRow = { _id: row.id };
  if (row.order_id !== null) out.order_id = row.order_id;
  if (row.order_id_legacy !== null) out.orderId = row.order_id_legacy;
  if (row.status !== null) out.status = row.status;
  if (row.user_id !== null) out.user_id = row.user_id;
  const purchaseDate = decodeStampedOrMarkerDate(
    row.purchase_date_utc,
    row.purchase_date_kind,
    row.purchase_date_raw,
    'mission_orders.purchase_date',
  );
  if (purchaseDate !== undefined) {
    out.purchase_date = purchaseDate;
  }
  const createdAt = decodeStampedOrMarkerDate(
    row.created_at_utc,
    row.created_at_kind,
    row.created_at_raw,
    'mission_orders.created_at',
  );
  if (createdAt !== undefined) {
    out.createdAt = createdAt;
  }
  if (isPlainObject(row.offer_snapshot)) {
    const snap: Record<string, unknown> = {};
    if (row.offer_snapshot.name !== undefined) {
      snap.name = row.offer_snapshot.name;
    }
    out.offer_snapshot = snap;
  }
  if (row.partner_record_status !== null) {
    out.partner_record_status = row.partner_record_status;
  }
  if (
    row.partner_record_conversion_ids_kind === 'json' &&
    Array.isArray(row.partner_record_conversion_ids_raw)
  ) {
    out.partner_record_conversion_ids = row.partner_record_conversion_ids_raw;
  } else if (row.partner_record_conversion_ids !== null) {
    out.partner_record_conversion_ids = row.partner_record_conversion_ids;
  }
  return out;
}

function mapTapRow(row: TapSqlRow): UniversalSearchRow {
  const out: UniversalSearchRow = { _id: row.id };
  if (row.user_id !== null) out.user_id = row.user_id;
  if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
  if (row.partner !== null) out.partner = row.partner;
  if (row.flow !== null) out.flow = row.flow;
  if (row.result !== null) out.result = row.result;
  if (row.occurred_at_utc !== null) {
    out.occurred_at = toUtcDate(
      row.occurred_at_utc,
      'tracking_taps.occurred_at',
    );
  }
  return out;
}

function mapPayoutRow(row: PayoutSqlRow): UniversalSearchRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: UniversalSearchRow = { _id: row.id };

  if (!absent.has('user_id')) {
    if (nulls.has('user_id')) out.user_id = null;
    else if (
      row.user_id_kind === 'string' &&
      typeof row.user_id_raw === 'string'
    ) {
      out.user_id = row.user_id_raw;
    } else if (row.user_id !== null) {
      out.user_id = row.user_id;
    }
  }
  if (!absent.has('status') && row.status !== null) out.status = row.status;
  if (!absent.has('rejection_code') && row.rejection_code !== null) {
    out.rejection_code = row.rejection_code;
  }
  if (!absent.has('amount_net') && row.amount_net_kind !== 'absent') {
    if (nulls.has('amount_net') || row.amount_net_kind === 'null') {
      out.amount_net = null;
    } else if (
      (row.amount_net_kind === 'string' || row.amount_net_kind === 'text') &&
      row.amount_net_raw !== undefined
    ) {
      out.amount_net = row.amount_net_raw;
    } else if (row.amount_net !== null) {
      out.amount_net = Number(row.amount_net);
    }
  }
  if (!absent.has('currency') && row.currency !== null) {
    out.currency = row.currency;
  }
  if (!absent.has('market')) {
    if (nulls.has('market')) out.market = null;
    else if (row.market !== null) out.market = row.market;
  }
  if (!absent.has('createdAt') && row.created_at_utc !== null) {
    out.createdAt = toUtcDate(row.created_at_utc, 'withdraws.created_at');
  }
  return out;
}

function mapCompensationRow(row: CompensationSqlRow): UniversalSearchRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: UniversalSearchRow = {
    _id: row.id,
    user_id: row.user_id,
  };
  if (!absent.has('amount')) {
    out.amount = nulls.has('amount') ? null : Number(row.amount);
  }
  if (row.currency !== null) out.currency = row.currency;
  if (row.created_at_utc !== null) {
    out.createdAt = toUtcDate(
      row.created_at_utc,
      'wallet_adjustments.created_at',
    );
  }
  const compOrder: Record<string, unknown> = {};
  if (isPlainObject(row.compensation_order_raw)) {
    for (const k of ['partner', 'shop_offer_id', 'shop_name', 'order_number']) {
      if (row.compensation_order_raw[k] !== undefined) {
        compOrder[k] = row.compensation_order_raw[k];
      }
    }
  } else {
    if (row.compensation_order_partner !== null) {
      compOrder.partner = row.compensation_order_partner;
    }
    if (row.compensation_order_shop_offer_id !== null) {
      compOrder.shop_offer_id = Number(row.compensation_order_shop_offer_id);
    }
    if (row.compensation_order_shop_name !== null) {
      compOrder.shop_name = row.compensation_order_shop_name;
    }
    if (row.compensation_order_order_number !== null) {
      compOrder.order_number = row.compensation_order_order_number;
    }
  }
  if (Object.keys(compOrder).length > 0) {
    out.compensation_order = compOrder;
  }
  return out;
}

export class PostgresUniversalSearchAdapter extends UniversalSearchPort {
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

  private async readConversions(
    whereClause: PgSqlFragment,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const rows = await this.executor.query<ConversionSqlRow>(pgSql`
      SELECT ${CONVERSION_SELECT}
      FROM ${pgTable('conversions', this.schema)}
      WHERE (${whereClause})
        AND ${marketScopeSql(countrySet)}
      ORDER BY
        CASE
          WHEN datetime_conversion_kind IN ('string', 'text', 'number') THEN NULL
          ELSE datetime_conversion
        END DESC NULLS LAST,
        (datetime_conversion_raw #>> '{}') COLLATE "C" DESC NULLS LAST
      LIMIT ${limit}
    `);
    return rows.map(mapConversionRow);
  }

  private async readPayouts(
    whereClause: PgSqlFragment,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const rows = await this.executor.query<PayoutSqlRow>(pgSql`
      SELECT ${PAYOUT_SELECT}
      FROM ${pgTable('withdraws', this.schema)}
      WHERE (${whereClause})
        AND ${marketScopeSql(countrySet)}
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${limit}
    `);
    return rows.map(mapPayoutRow);
  }

  async findConversionsById(
    conversionId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const asNum = Number(conversionId);
    const hasInt = /^-?\d+$/.test(conversionId) && Number.isSafeInteger(asNum);
    if (!hasInt) return [];
    const predicate = pgSql`conversion_id = ${String(asNum)}::bigint AND (conversion_id_kind IS NULL OR conversion_id_kind = 'number')`;
    return this.readConversions(predicate, countrySet, limit);
  }

  async findConversionsByIds(
    conversionIds: readonly number[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const ids = conversionIds.map((n) => String(n));
    return this.readConversions(
      pgSql`conversion_id = ANY(${ids}::bigint[]) AND (conversion_id_kind IS NULL OR conversion_id_kind = 'number')`,
      countrySet,
      limit,
    );
  }

  async findConversionsOfMembers(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hexIds = validObjectIds(userIds);
    return this.readConversions(
      pgSql`user_id = ANY(${hexIds}::text[]) AND (user_id_kind IS NULL OR user_id_kind = 'objectid')`,
      countrySet,
      limit,
    );
  }

  async findConversionsByOrderKey(
    key: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    return this.readConversions(
      pgSql`${key} COLLATE "C" = ANY(order_number_keys)`,
      countrySet,
      limit,
    );
  }

  async findMemberConversionsForOrder(
    userId: string,
    orderNumber: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hex = requireObjectIdHex(userId, 'user');
    const regex = `(^|\\|)\\s*${escapeRegexLiteral(orderNumber)}\\s*(\\||$)`;
    return this.readConversions(
      pgSql`
        user_id = ${hex}
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
        AND (
          adv_sub1 ~* ${regex}
          OR adv_sub2 ~* ${regex}
          OR adv_sub3 ~* ${regex}
          OR adv_sub4 ~* ${regex}
          OR adv_sub5 ~* ${regex}
        )
      `,
      countrySet,
      limit,
    );
  }

  async findClaims(
    match: UniversalSearchClaimMatch,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const branches: PgSqlFragment[] = [];
    if (match.claimId !== undefined) {
      branches.push(pgSql`id = ${requireObjectIdHex(match.claimId, 'claim')}`);
    }
    if (match.orderNumber !== undefined) {
      const regex = `^\\s*${escapeRegexLiteral(match.orderNumber)}\\s*$`;
      branches.push(
        pgSql`order_id ~* ${regex}`,
        pgSql`order_id_legacy ~* ${regex}`,
      );
    }
    const whereClause =
      branches.length > 0 ? pgJoin(branches, ' OR ') : pgSql`FALSE`;
    const rows = await this.executor.query<ClaimSqlRow>(pgSql`
      SELECT
        id,
        order_id,
        order_id_legacy,
        status,
        user_id,
        user_id_kind,
        user_id_raw,
        ${pgRaw(utcCol('purchase_date'))},
        purchase_date_kind,
        purchase_date_raw,
        ${pgRaw(utcCol('created_at'))},
        created_at_kind,
        created_at_raw,
        offer_snapshot,
        partner_record_status,
        partner_record_conversion_ids,
        partner_record_conversion_ids_kind,
        partner_record_conversion_ids_raw
      FROM ${pgTable('mission_orders', this.schema)}
      WHERE ${whereClause}
      ORDER BY
        CASE
          WHEN created_at_kind IN ('string', 'text', 'number') THEN NULL
          ELSE created_at
        END DESC NULLS LAST,
        id COLLATE "C" ASC
      LIMIT ${limit}
    `);
    return rows.map(mapClaimRow);
  }

  async findClaimsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hexIds = validObjectIds(userIds);
    const rows = await this.executor.query<ClaimSqlRow>(pgSql`
      SELECT
        id,
        order_id,
        order_id_legacy,
        status,
        user_id,
        user_id_kind,
        user_id_raw,
        ${pgRaw(utcCol('purchase_date'))},
        purchase_date_kind,
        purchase_date_raw,
        ${pgRaw(utcCol('created_at'))},
        created_at_kind,
        created_at_raw,
        offer_snapshot,
        partner_record_status,
        partner_record_conversion_ids,
        partner_record_conversion_ids_kind,
        partner_record_conversion_ids_raw
      FROM ${pgTable('mission_orders', this.schema)}
      WHERE user_id = ANY(${hexIds}::text[])
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
      ORDER BY
        CASE
          WHEN created_at_kind IN ('string', 'text', 'number') THEN NULL
          ELSE created_at
        END DESC NULLS LAST,
        id COLLATE "C" ASC
      LIMIT ${limit}
    `);
    return rows.map(mapClaimRow);
  }

  async findTapById(
    tapId: string,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hex = requireObjectIdHex(tapId, 'tap');
    const rows = await this.executor.query<TapSqlRow>(pgSql`
      SELECT
        id,
        user_id,
        offer_id::text AS offer_id,
        partner,
        flow,
        result,
        ${pgRaw(utcCol('occurred_at'))}
      FROM ${pgTable('tracking_taps', this.schema)}
      WHERE id = ${hex}
      ORDER BY occurred_at DESC NULLS LAST
      LIMIT ${limit}
    `);
    return rows.map(mapTapRow);
  }

  async findTapsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hexIds = validObjectIds(userIds);
    const rows = await this.executor.query<TapSqlRow>(pgSql`
      SELECT
        id,
        user_id,
        offer_id::text AS offer_id,
        partner,
        flow,
        result,
        ${pgRaw(utcCol('occurred_at'))}
      FROM ${pgTable('tracking_taps', this.schema)}
      WHERE user_id = ANY(${hexIds}::text[])
      ORDER BY occurred_at DESC NULLS LAST
      LIMIT ${limit}
    `);
    return rows.map(mapTapRow);
  }

  async findPayoutById(
    payoutId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hex = requireObjectIdHex(payoutId, 'payout');
    return this.readPayouts(pgSql`id = ${hex}`, countrySet, limit);
  }

  async findPayoutsOfMembers(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hexIds = validObjectIds(userIds);
    return this.readPayouts(
      pgSql`user_id = ANY(${hexIds}::text[]) AND (user_id_kind IS NULL OR user_id_kind = 'objectid')`,
      countrySet,
      limit,
    );
  }

  async findCompensationsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const hexIds = validObjectIds(userIds);
    const rows = await this.executor.query<CompensationSqlRow>(pgSql`
      SELECT
        id,
        user_id,
        amount::text AS amount,
        currency,
        ${pgRaw(utcCol('created_at'))},
        compensation_order_partner,
        compensation_order_shop_offer_id::text AS compensation_order_shop_offer_id,
        compensation_order_shop_name,
        compensation_order_order_number,
        compensation_order_raw,
        stored_absent_keys,
        stored_null_keys
      FROM ${pgTable('wallet_adjustments', this.schema)}
      WHERE user_id = ANY(${hexIds}::text[])
        AND type = 'credit'
        AND reward_kind = 'compensation'
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${limit}
    `);
    return rows.map(mapCompensationRow);
  }
}
