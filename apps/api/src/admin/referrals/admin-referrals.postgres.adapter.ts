import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  toPgPoolExecutor,
  type PgConnection,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from 'src/point/referral-bonus';
import {
  PG_INVITER_LINK_COLUMNS,
  pgInviterLink,
  type PgInviterLinkRow,
} from 'src/user/pg-sql';
import {
  settleReferralClaim,
  type ReferralClaimSettleDeps,
  type ReferralClaimSettleInput,
  type ReferralClaimSettlement,
} from 'src/user/referral-claim-settle';
import { REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX } from 'src/user/referral-visit-converted-index.migration';
import {
  loadOfferMaxCapIndex,
  type OfferMaxCapReader,
} from 'src/withdraw/conversion-offer-identity.util';
import { UPSIZE_MAX_CAP_FIELDS } from 'src/withdraw/upsize-max-cap';

import {
  insertPgReferralJoinPointsOutbox,
  pgMarketScopeWhere,
  pgNullableDate,
  pgNum,
  pgObjectId,
  pgStripUsersMarkersSql,
} from '../admin-3e2c-pg.helpers';
import { fromUtcIso, toIsoParam, utcCol } from '../admin-b2-pg.helpers';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  type AdminReferralsInsightPeopleRow,
  type AdminReferralsPayoutRow,
  AdminReferralsPort,
  type AdminReferralsUserRow,
} from './admin-referrals.port';
import type {
  ReferralFunnelDeadLinkRow,
  ReferralFunnelTallyRow,
} from './referral-funnel';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function toHexList(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    if (v instanceof Types.ObjectId) {
      out.push(v.toHexString().toLowerCase());
    } else if (typeof v === 'string' && v.trim()) {
      out.push(v.trim().toLowerCase());
    }
  }
  return out;
}

function compileUserFieldCond(
  field: string,
  cond: unknown,
  aliasPrefix = '',
): PgSqlFragment {
  const colMap: Readonly<Record<string, string>> = {
    _id: 'id',
    referred_by: 'referred_by',
    market: 'market',
    email: 'email',
    username: 'username',
    createdAt: 'created_at',
    created_at: 'created_at',
    referral_code: 'referral_code',
  };
  const colName = colMap[field];
  if (!colName) {
    throw new Error(`Unsupported admin referrals user filter field: ${field}`);
  }
  const col = pgRaw(`${aliasPrefix}${colName}`);

  if (cond === null) return pgSql`${col} IS NULL`;
  if (
    typeof cond === 'string' ||
    typeof cond === 'boolean' ||
    typeof cond === 'number'
  ) {
    return pgSql`${col} = ${cond}`;
  }
  if (cond instanceof Date) {
    return pgSql`${col} = ${cond.toISOString()}::timestamptz`;
  }
  if (cond instanceof Types.ObjectId) {
    return pgSql`${col} = ${cond.toHexString().toLowerCase()}`;
  }
  if (cond instanceof RegExp) {
    const op = cond.ignoreCase ? '~*' : '~';
    return pgSql`${col} ${pgRaw(op)} ${cond.source}`;
  }
  if (typeof cond !== 'object') {
    throw new Error(`Unsupported filter condition on users.${field}`);
  }

  const ops = cond as Record<string, unknown>;
  const parts: PgSqlFragment[] = [];

  if ('$regex' in ops) {
    const pattern =
      ops.$regex instanceof RegExp ? ops.$regex.source : String(ops.$regex);
    const ignoreCase =
      (ops.$regex instanceof RegExp && ops.$regex.ignoreCase) ||
      (typeof ops.$options === 'string' && ops.$options.includes('i'));
    const op = ignoreCase ? '~*' : '~';
    parts.push(pgSql`${col} ${pgRaw(op)} ${pattern}`);
  }
  if ('$exists' in ops) {
    if (ops.$exists === true) {
      parts.push(pgSql`${col} IS NOT NULL`);
      if (field === 'referred_by') {
        parts.push(pgSql`${pgRaw(`${aliasPrefix}referred_by_raw`)} IS NULL`);
      }
    } else if (ops.$exists === false) {
      parts.push(pgSql`${col} IS NULL`);
    }
  }
  if ('$nin' in ops) {
    const arr = Array.isArray(ops.$nin) ? ops.$nin : [];
    const strings = arr.filter((v): v is string => typeof v === 'string');
    const hasNull = arr.includes(null);
    if (hasNull) parts.push(pgSql`${col} IS NOT NULL`);
    if (strings.length > 0) {
      parts.push(
        hasNull
          ? pgSql`NOT (${col} = ANY(${strings}::text[]))`
          : pgSql`(${col} IS NULL OR NOT (${col} = ANY(${strings}::text[])))`,
      );
    }
  }
  if ('$in' in ops) {
    const arr = Array.isArray(ops.$in) ? ops.$in : [];
    const strings =
      field === '_id'
        ? toHexList(arr)
        : arr.filter((v): v is string => typeof v === 'string');
    const allowNull = arr.includes(null);
    if (strings.length === 0 && !allowNull) {
      parts.push(pgSql`FALSE`);
    } else if (strings.length === 0 && allowNull) {
      parts.push(pgSql`${col} IS NULL`);
    } else if (allowNull) {
      parts.push(pgSql`(${col} = ANY(${strings}::text[]) OR ${col} IS NULL)`);
    } else {
      parts.push(pgSql`${col} = ANY(${strings}::text[])`);
    }
  }
  if ('$gte' in ops) {
    const val =
      ops.$gte instanceof Date ? ops.$gte.toISOString() : String(ops.$gte);
    parts.push(pgSql`${col} >= ${val}::timestamptz`);
  }
  if ('$gt' in ops) {
    const val =
      ops.$gt instanceof Date ? ops.$gt.toISOString() : String(ops.$gt);
    parts.push(pgSql`${col} > ${val}::timestamptz`);
  }
  if ('$lte' in ops) {
    const val =
      ops.$lte instanceof Date ? ops.$lte.toISOString() : String(ops.$lte);
    parts.push(pgSql`${col} <= ${val}::timestamptz`);
  }
  if ('$lt' in ops) {
    const val =
      ops.$lt instanceof Date ? ops.$lt.toISOString() : String(ops.$lt);
    parts.push(pgSql`${col} < ${val}::timestamptz`);
  }

  if (parts.length === 0) {
    throw new Error(
      `Unsupported operators on users.${field}: ${Object.keys(ops).join(',')}`,
    );
  }
  return pgJoin(parts, ' AND ');
}

function compileUserFilter(
  filter: Record<string, unknown>,
  aliasPrefix = '',
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [pgSql`TRUE`];
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (key === '$or') {
      const branches = Array.isArray(value) ? value : [];
      if (branches.length === 0) clauses.push(pgSql`FALSE`);
      else {
        clauses.push(
          pgSql`(${pgJoin(
            branches.map((b) =>
              compileUserFilter(b as Record<string, unknown>, aliasPrefix),
            ),
            ' OR ',
          )})`,
        );
      }
      continue;
    }
    if (key === '$and') {
      const items = Array.isArray(value) ? value : [];
      for (const item of items) {
        clauses.push(
          compileUserFilter(item as Record<string, unknown>, aliasPrefix),
        );
      }
      continue;
    }
    clauses.push(compileUserFieldCond(key, value, aliasPrefix));
  }
  return pgJoin(clauses, ' AND ');
}

function compileDateRange(colName: string, range: unknown): PgSqlFragment {
  const col = pgRaw(colName);
  if (range === null) return pgSql`${col} IS NULL`;
  if (range instanceof Date)
    return pgSql`${col} = ${range.toISOString()}::timestamptz`;
  if (typeof range === 'string') return pgSql`${col} = ${range}`;
  if (typeof range !== 'object' || range === null) {
    throw new Error(`Unsupported range condition on ${colName}`);
  }
  const ops = range as Record<string, unknown>;
  const parts: PgSqlFragment[] = [];
  if ('$gte' in ops) {
    const v =
      ops.$gte instanceof Date ? ops.$gte.toISOString() : String(ops.$gte);
    parts.push(
      ops.$gte instanceof Date
        ? pgSql`${col} >= ${v}::timestamptz`
        : pgSql`${col} >= ${v}`,
    );
  }
  if ('$lte' in ops) {
    const v =
      ops.$lte instanceof Date ? ops.$lte.toISOString() : String(ops.$lte);
    parts.push(
      ops.$lte instanceof Date
        ? pgSql`${col} <= ${v}::timestamptz`
        : pgSql`${col} <= ${v}`,
    );
  }
  if ('$gt' in ops) {
    const v = ops.$gt instanceof Date ? ops.$gt.toISOString() : String(ops.$gt);
    parts.push(
      ops.$gt instanceof Date
        ? pgSql`${col} > ${v}::timestamptz`
        : pgSql`${col} > ${v}`,
    );
  }
  if ('$lt' in ops) {
    const v = ops.$lt instanceof Date ? ops.$lt.toISOString() : String(ops.$lt);
    parts.push(
      ops.$lt instanceof Date
        ? pgSql`${col} < ${v}::timestamptz`
        : pgSql`${col} < ${v}`,
    );
  }
  if (parts.length === 0) return pgSql`TRUE`;
  return pgJoin(parts, ' AND ');
}

function compilePayoutFilter(filter: Record<string, unknown>): PgSqlFragment {
  const clauses: PgSqlFragment[] = [pgSql`TRUE`];
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (key === '$or') {
      const branches = Array.isArray(value) ? value : [];
      if (branches.length === 0) clauses.push(pgSql`FALSE`);
      else {
        clauses.push(
          pgSql`(${pgJoin(
            branches.map((b) =>
              compilePayoutFilter(b as Record<string, unknown>),
            ),
            ' OR ',
          )})`,
        );
      }
      continue;
    }
    if (key === '$and') {
      const items = Array.isArray(value) ? value : [];
      for (const item of items) {
        clauses.push(compilePayoutFilter(item as Record<string, unknown>));
      }
      continue;
    }
    if (key === 'source_conversion_id') {
      clauses.push(pgSql`source_conversion_id = ${Number(value)}::bigint`);
      continue;
    }
    if (key === 'referrer_id' || key === 'referee_id') {
      const col = pgRaw(key);
      if (value instanceof Types.ObjectId || typeof value === 'string') {
        const hex =
          value instanceof Types.ObjectId
            ? value.toHexString().toLowerCase()
            : value.toLowerCase();
        clauses.push(pgSql`${col} = ${hex}`);
      } else {
        throw new Error(`Unsupported payout filter on ${key}`);
      }
      continue;
    }
    if (key === 'paid_at') {
      clauses.push(compileDateRange('paid_at', value));
      continue;
    }
    if (key === 'createdAt' || key === 'created_at') {
      clauses.push(compileDateRange('created_at', value));
      continue;
    }
    throw new Error(`Unsupported payout ledger filter field: ${key}`);
  }
  return pgJoin(clauses, ' AND ');
}

function parseSelectTokens(select?: string): Set<string> | null {
  if (!select || !select.trim()) return null;
  return new Set(
    select
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link AdminReferralsPort}, backed by
 * `users` (`0005`), `conversions` (`0006`), `offers` (`0033`),
 * `fee_rates` (`0034`), `quest_outbox` (`0048`), `referralpayouts` (`0057`),
 * `referralfunneldays` (`0058`), `referrallinkopens` (`0058`),
 * `referralvisits` (`0058`), and `referralclaims` (`0058`).
 */
export class PostgresAdminReferralsAdapter extends AdminReferralsPort {
  private readonly connection: PgConnection;
  private readonly db: PgQueryExecutor;
  private readonly schema?: string;
  private readonly usersTable: PgRawSql;
  private readonly payoutsTable: PgRawSql;
  private readonly funnelDaysTable: PgRawSql;
  private readonly linkOpensTable: PgRawSql;
  private readonly visitsTable: PgRawSql;
  private readonly claimsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly outboxTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.db = toPgExecutor(connection);
    this.schema = schema;
    this.usersTable = pgTable('users', schema);
    this.payoutsTable = pgTable('referralpayouts', schema);
    this.funnelDaysTable = pgTable('referralfunneldays', schema);
    this.linkOpensTable = pgTable('referrallinkopens', schema);
    this.visitsTable = pgTable('referralvisits', schema);
    this.claimsTable = pgTable('referralclaims', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.offersTable = pgTable('offers', schema);
    this.outboxTable = pgTable('quest_outbox', schema);
  }

  private async withStatementTimeout<T>(
    maxTimeMS: number | undefined,
    fn: (exec: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    if (
      maxTimeMS !== undefined &&
      maxTimeMS > 0 &&
      typeof (this.connection as Partial<Pick<Pool, 'connect'>>).connect ===
        'function'
    ) {
      const poolExec: PgPoolExecutor = toPgPoolExecutor(
        this.connection as PgPoolConnection,
      );
      return poolExec.runWithStatementTimeout(`${Math.round(maxTimeMS)}ms`, fn);
    }
    return fn(this.db);
  }

  hasUnpaidDeps(): boolean {
    return true;
  }

  async readUnpaidBonusInputs() {
    const [feeRow, markedRows] = await Promise.all([
      this.db.queryOne<{
        id: string;
        system: string | number | null;
        max_cap: string | number | null;
        referral_bonus_percent: string | number | null;
        global_max_cap_mode: string | null;
        global_max_cap_percent: string | number | null;
        global_max_cap_amount: string | number | null;
        global_max_cap_currency: string | null;
      }>(pgSql`
        SELECT id, system, max_cap, referral_bonus_percent,
               global_max_cap_mode, global_max_cap_percent,
               global_max_cap_amount, global_max_cap_currency
        FROM ${this.feeRatesTable}
        LIMIT 1
      `),
      this.db.query<{
        id: string;
        conversion_id: string | number;
        user_id: string | null;
        payout: string | number;
        datetime_conversion: string;
        referral_bonus_dispatch_status: string | null;
        referral_bonus_dispatch_outcome: string | null;
        referral_bonus_dispatch_next_attempt_at: string | null;
        referral_bonus_dispatch_percent: string | number | null;
        created_at: string | null;
        updated_at: string | null;
        conversion_status: string;
        offer_id: string | number;
        source: string | null;
        catalog_offer_id: string | number | null;
        catalog_offer_source: string | null;
        attribution_source: string | null;
        catalog_max_cap: string | number | null;
        upsize_window_matched: boolean | null;
        upsize_max_cap_snapshot: string | number | null;
        terms_fee_percent: string | number | null;
        terms_max_cap: string | number | null;
        locked_cashback: string | number | null;
        stored_null_keys: string[] | null;
        stored_absent_keys: string[] | null;
      }>(pgSql`
        SELECT id,
               conversion_id,
               user_id,
               payout,
               ${utcCol('datetime_conversion')},
               referral_bonus_dispatch_status,
               referral_bonus_dispatch_outcome,
               ${utcCol('referral_bonus_dispatch_next_attempt_at')},
               referral_bonus_dispatch_percent,
               ${utcCol('created_at')},
               ${utcCol('updated_at')},
               conversion_status,
               offer_id,
               source,
               catalog_offer_id,
               catalog_offer_source,
               attribution_source,
               catalog_max_cap,
               upsize_window_matched,
               upsize_max_cap_snapshot,
               terms_fee_percent,
               terms_max_cap,
               locked_cashback,
               stored_null_keys,
               stored_absent_keys
        FROM ${this.conversionsTable}
        WHERE referral_bonus_dispatch_status IS NOT NULL
           OR 'referral_bonus_dispatch_status' = ANY(coalesce(stored_null_keys, ARRAY[]::text[]))
      `),
    ]);

    const fee: Record<string, unknown> | null = feeRow
      ? {
          _id: new Types.ObjectId(feeRow.id),
          ...(pgNum(feeRow.system) !== undefined
            ? { system: pgNum(feeRow.system) }
            : {}),
          ...(pgNum(feeRow.max_cap) !== undefined
            ? { max_cap: pgNum(feeRow.max_cap) }
            : {}),
          ...(pgNum(feeRow.referral_bonus_percent) !== undefined
            ? { referral_bonus_percent: pgNum(feeRow.referral_bonus_percent) }
            : {}),
          ...(feeRow.global_max_cap_mode !== null
            ? { global_max_cap_mode: feeRow.global_max_cap_mode }
            : {}),
          ...(pgNum(feeRow.global_max_cap_percent) !== undefined
            ? { global_max_cap_percent: pgNum(feeRow.global_max_cap_percent) }
            : {}),
          ...(pgNum(feeRow.global_max_cap_amount) !== undefined
            ? { global_max_cap_amount: pgNum(feeRow.global_max_cap_amount) }
            : {}),
          ...(feeRow.global_max_cap_currency !== null
            ? { global_max_cap_currency: feeRow.global_max_cap_currency }
            : {}),
        }
      : null;

    const livePercentRaw = fee?.referral_bonus_percent;
    const livePercent =
      typeof livePercentRaw === 'number' && Number.isFinite(livePercentRaw)
        ? livePercentRaw
        : REFERRAL_BONUS_DEFAULT_PERCENT;

    const markedDocs: Record<string, unknown>[] = markedRows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const doc: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
        conversion_id: Number(row.conversion_id),
        payout: Number(row.payout),
        datetime_conversion: fromUtcIso(row.datetime_conversion),
        conversion_status: row.conversion_status,
        offer_id: Number(row.offer_id),
      };
      const uid = pgObjectId(row.user_id);
      if (uid) doc.user_id = uid;
      if (row.referral_bonus_dispatch_status !== null) {
        doc.referral_bonus_dispatch_status = row.referral_bonus_dispatch_status;
      } else if (nulls.has('referral_bonus_dispatch_status')) {
        doc.referral_bonus_dispatch_status = null;
      }
      if (row.referral_bonus_dispatch_outcome !== null) {
        doc.referral_bonus_dispatch_outcome =
          row.referral_bonus_dispatch_outcome;
      }
      if (row.referral_bonus_dispatch_next_attempt_at !== null) {
        doc.referral_bonus_dispatch_next_attempt_at = fromUtcIso(
          row.referral_bonus_dispatch_next_attempt_at,
        );
      }
      const dispatchPct = pgNum(row.referral_bonus_dispatch_percent);
      if (dispatchPct !== undefined) {
        doc.referral_bonus_dispatch_percent = dispatchPct;
      }
      if (row.created_at !== null) doc.createdAt = fromUtcIso(row.created_at);
      if (row.updated_at !== null) doc.updatedAt = fromUtcIso(row.updated_at);
      if (row.source !== null) doc.source = row.source;
      const catalogOfferId = pgNum(row.catalog_offer_id);
      if (catalogOfferId !== undefined) doc.catalog_offer_id = catalogOfferId;
      if (row.catalog_offer_source !== null) {
        doc.catalog_offer_source = row.catalog_offer_source;
      }
      if (row.attribution_source !== null) {
        doc.attribution_source = row.attribution_source;
      }
      const catalogMaxCap = pgNum(row.catalog_max_cap);
      if (catalogMaxCap !== undefined) doc.catalog_max_cap = catalogMaxCap;
      if (row.upsize_window_matched !== null) {
        doc.upsize_window_matched = row.upsize_window_matched;
      }
      const upsizeMaxCap = pgNum(row.upsize_max_cap_snapshot);
      if (upsizeMaxCap !== undefined) {
        doc.upsize_max_cap_snapshot = upsizeMaxCap;
      }
      const termsFee = pgNum(row.terms_fee_percent);
      if (termsFee !== undefined) doc.terms_fee_percent = termsFee;
      const termsCap = pgNum(row.terms_max_cap);
      if (termsCap !== undefined) doc.terms_max_cap = termsCap;
      const lockedCashback = pgNum(row.locked_cashback);
      if (lockedCashback !== undefined) doc.locked_cashback = lockedCashback;
      return doc;
    });

    const offerReader: OfferMaxCapReader = {
      find: (filter) => ({
        lean: async () => {
          const inList =
            (filter.offer_id as { $in?: number[] } | undefined)?.$in ?? [];
          if (inList.length === 0) return [];
          const offers = await this.db.query<{
            offer_id: string | number;
            source: string | null;
            max_cap: string | number | null;
            upsize_start_date: string | null;
            upsize_end_date: string | null;
            upsize_start_time: string | null;
            upsize_end_time: string | null;
            upsize_special_commission: string | number | null;
            upsize_max_cap: string | number | null;
            upsize_all_product_types: boolean | null;
            upsize_product_types: unknown;
          }>(pgSql`
            SELECT offer_id,
                   source,
                   max_cap,
                   upsize_start_date,
                   upsize_end_date,
                   upsize_start_time,
                   upsize_end_time,
                   upsize_special_commission,
                   upsize_max_cap,
                   upsize_all_product_types,
                   upsize_product_types
            FROM ${this.offersTable}
            WHERE offer_id = ANY(${inList}::bigint[])
          `);
          return offers.map((o) => {
            const out: Record<string, unknown> = {
              offer_id: Number(o.offer_id),
              ...(o.source !== null ? { source: o.source } : {}),
              ...(pgNum(o.max_cap) !== undefined
                ? { max_cap: pgNum(o.max_cap) }
                : {}),
              ...(o.upsize_start_date !== null
                ? { upsize_start_date: o.upsize_start_date }
                : {}),
              ...(o.upsize_end_date !== null
                ? { upsize_end_date: o.upsize_end_date }
                : {}),
              ...(o.upsize_start_time !== null
                ? { upsize_start_time: o.upsize_start_time }
                : {}),
              ...(o.upsize_end_time !== null
                ? { upsize_end_time: o.upsize_end_time }
                : {}),
              ...(pgNum(o.upsize_special_commission) !== undefined
                ? {
                    upsize_special_commission: pgNum(
                      o.upsize_special_commission,
                    ),
                  }
                : {}),
              ...(pgNum(o.upsize_max_cap) !== undefined
                ? { upsize_max_cap: pgNum(o.upsize_max_cap) }
                : {}),
              ...(o.upsize_all_product_types !== null
                ? { upsize_all_product_types: o.upsize_all_product_types }
                : {}),
              ...(o.upsize_product_types !== null
                ? { upsize_product_types: o.upsize_product_types }
                : {}),
            };
            // Preserve reference check against UPSIZE_MAX_CAP_FIELDS
            void UPSIZE_MAX_CAP_FIELDS;
            return out;
          });
        },
      }),
    };

    const offerMaxCaps = await loadOfferMaxCapIndex(offerReader, markedDocs);
    return { fee, livePercent, markedDocs, offerMaxCaps };
  }

  async findUsersWithInviterByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    const hexIds = toHexList(ids);
    if (hexIds.length === 0) return [];
    const rows = await this.db.query<{
      id: string;
      username: string | null;
      referred_by: string | null;
    }>(pgSql`
      SELECT id, username, referred_by
      FROM ${this.usersTable}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      ...(r.username !== null ? { username: r.username } : {}),
      ...(r.referred_by !== null ? { referred_by: r.referred_by } : {}),
    }));
  }

  async findUserUsernamesByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    const hexIds = toHexList(ids);
    if (hexIds.length === 0) return [];
    const rows = await this.db.query<{
      id: string;
      username: string | null;
    }>(pgSql`
      SELECT id, username
      FROM ${this.usersTable}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      ...(r.username !== null ? { username: r.username } : {}),
    }));
  }

  hasFunnelDeps(): boolean {
    return true;
  }

  async readFunnelAggregates(input: {
    dayFilter: Record<string, unknown>;
    openedWindow: Record<string, unknown>;
    minOpens: number;
    deadLimit: number;
    deadPercentExpression: Record<string, unknown>;
  }): Promise<{
    tally: ReferralFunnelTallyRow[];
    deadLinks: ReferralFunnelDeadLinkRow[];
    holdingRows: Array<{ visitors?: number; nextDeletion?: Date | null }>;
  }> {
    const dayWhere = input.dayFilter.day
      ? compileDateRange('day', input.dayFilter.day)
      : pgSql`TRUE`;
    const openedWhere =
      input.openedWindow.createdAt || input.openedWindow.created_at
        ? compileDateRange(
            'created_at',
            input.openedWindow.createdAt ?? input.openedWindow.created_at,
          )
        : pgSql`TRUE`;

    const [tallyRows, deadRows, holdingSql] = await Promise.all([
      this.db.query<{ device: string; step: string; count: number }>(pgSql`
        SELECT device, step, SUM(count)::int AS count
        FROM ${this.funnelDaysTable}
        WHERE ${dayWhere}
        GROUP BY device, step
      `),
      this.db.query<{
        referral_code: string;
        opened: number;
        shown: number;
      }>(pgSql`
        SELECT referral_code,
               COUNT(*)::int AS opened,
               SUM(CASE WHEN resolved THEN 1 ELSE 0 END)::int AS shown
        FROM ${this.linkOpensTable}
        WHERE ${openedWhere}
        GROUP BY referral_code
        HAVING COUNT(*) >= ${input.minOpens}
           AND SUM(CASE WHEN resolved THEN 1 ELSE 0 END) < COUNT(*)
        ORDER BY (
          (COUNT(*) - SUM(CASE WHEN resolved THEN 1 ELSE 0 END))::double precision / COUNT(*)::double precision
        ) DESC,
        COUNT(*) DESC,
        referral_code COLLATE "C" ASC
        LIMIT ${input.deadLimit}
      `),
      this.db.queryOne<{
        visitors: number;
        next_deletion: string | null;
      }>(pgSql`
        SELECT COUNT(*)::int AS visitors,
               ${utcCol('MIN(expires_at)', 'next_deletion')}
        FROM ${this.visitsTable}
        WHERE expires_at IS NOT NULL
      `),
    ]);

    const tally: ReferralFunnelTallyRow[] = tallyRows.map((r) => ({
      device: r.device,
      step: r.step,
      count: Number(r.count),
    }));
    const deadLinks: ReferralFunnelDeadLinkRow[] = deadRows.map((r) => ({
      referralCode: r.referral_code,
      opened: Number(r.opened),
      shown: Number(r.shown),
    }));
    const visitors = Number(holdingSql?.visitors ?? 0);
    const holdingRows =
      visitors > 0
        ? [
            {
              visitors,
              nextDeletion: pgNullableDate(holdingSql?.next_deletion),
            },
          ]
        : [];
    return { tally, deadLinks, holdingRows };
  }

  async findFriendsPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ users: AdminReferralsUserRow[]; total: number }> {
    const where = compileUserFilter(input.filter);
    const [rows, countRow] = await Promise.all([
      this.db.query<{
        id: string;
        email: string | null;
        username: string | null;
        referred_by: string | null;
        referral_code: string | null;
        created_at: string | null;
      }>(pgSql`
        SELECT id,
               email,
               username,
               referred_by,
               referral_code,
               ${utcCol('created_at')}
        FROM ${this.usersTable}
        WHERE ${where}
        ORDER BY created_at DESC NULLS LAST, id DESC
        LIMIT ${input.limit}
        OFFSET ${input.skip}
      `),
      this.db.queryOne<{ total: number }>(pgSql`
        SELECT COUNT(*)::int AS total
        FROM ${this.usersTable}
        WHERE ${where}
      `),
    ]);

    return {
      users: rows.map((r) => ({
        _id: new Types.ObjectId(r.id),
        ...(r.email !== null ? { email: r.email } : {}),
        ...(r.username !== null ? { username: r.username } : {}),
        ...(r.referred_by !== null ? { referred_by: r.referred_by } : {}),
        ...(r.referral_code !== null ? { referral_code: r.referral_code } : {}),
        ...(r.created_at !== null
          ? { createdAt: fromUtcIso(r.created_at) }
          : {}),
      })),
      total: Number(countRow?.total ?? 0),
    };
  }

  async findReferrersInScope(
    referrerIds: readonly string[],
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<AdminReferralsUserRow[]> {
    const hexIds = toHexList(referrerIds);
    if (hexIds.length === 0) return [];
    const rows = await this.db.query<{
      id: string;
      email: string | null;
      username: string | null;
    }>(pgSql`
      SELECT id, email, username
      FROM ${this.usersTable}
      WHERE id = ANY(${hexIds}::text[])
        AND ${pgMarketScopeWhere(countrySet)}
    `);
    return rows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      ...(r.email !== null ? { email: r.email } : {}),
      ...(r.username !== null ? { username: r.username } : {}),
    }));
  }

  async findCandidateFriendIdsInScope(
    filter: Record<string, unknown>,
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Array<{ _id?: unknown }>> {
    const where = compileUserFilter(filter);
    const rows = await this.db.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.usersTable}
      WHERE ${where}
        AND ${pgMarketScopeWhere(countrySet)}
    `);
    return rows.map((r) => ({ _id: new Types.ObjectId(r.id) }));
  }

  async findPayoutsByReferees(
    refereeIds: readonly Types.ObjectId[],
    fields: string,
  ): Promise<Record<string, unknown>[]> {
    const hexIds = toHexList(refereeIds);
    if (hexIds.length === 0) return [];
    const selected = parseSelectTokens(fields);
    const rows = await this.db.query<{
      id: string;
      referrer_id: string;
      referee_id: string;
      source_conversion_id: string | number;
      source_payout_key: string;
      source_amount: string | number;
      source_net_cashback: string | number | null;
      percent: string | number;
      bonus_amount: string | number;
      idempotency_key: string;
      voided_at: string | null;
      paid_at: string | null;
      created_at: string | null;
    }>(pgSql`
      SELECT id,
             referrer_id,
             referee_id,
             source_conversion_id,
             source_payout_key,
             source_amount,
             source_net_cashback,
             percent,
             bonus_amount,
             idempotency_key,
             ${utcCol('voided_at')},
             ${utcCol('paid_at')},
             ${utcCol('created_at')}
      FROM ${this.payoutsTable}
      WHERE referee_id = ANY(${hexIds}::text[])
    `);
    return rows.map((r) => projectPayoutRow(r, selected));
  }

  async findUserById(
    userId: Types.ObjectId,
    select?: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<{
      id: string;
      email: string | null;
      username: string | null;
      market: string | null;
      country: string | null;
      referred_by: string | null;
      referral_code: string | null;
      created_at: string | null;
      updated_at: string | null;
    }>(pgSql`
      SELECT id, email, username, market, country, referred_by, referral_code,
             ${utcCol('created_at')}, ${utcCol('updated_at')}
      FROM ${this.usersTable}
      WHERE id = ${userId.toHexString().toLowerCase()}
      LIMIT 1
    `);
    if (!row) return null;
    const selected = parseSelectTokens(select);
    const full: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
      ...(row.email !== null ? { email: row.email } : {}),
      ...(row.username !== null ? { username: row.username } : {}),
      ...(row.market !== null ? { market: row.market } : {}),
      ...(row.country !== null ? { country: row.country } : {}),
      ...(row.referred_by !== null ? { referred_by: row.referred_by } : {}),
      ...(row.referral_code !== null
        ? { referral_code: row.referral_code }
        : {}),
      ...(row.created_at !== null
        ? { createdAt: fromUtcIso(row.created_at) }
        : {}),
      ...(row.updated_at !== null
        ? { updatedAt: fromUtcIso(row.updated_at) }
        : {}),
    };
    if (!selected) return full;
    const projected: Record<string, unknown> = { _id: full._id };
    for (const field of selected) {
      if (field in full) projected[field] = full[field];
    }
    return projected;
  }

  async findUserUsernameByIdCatching(
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    if (!OBJECT_ID_HEX.test(userId)) return null;
    try {
      const row = await this.db.queryOne<{
        id: string;
        username: string | null;
      }>(pgSql`
        SELECT id, username
        FROM ${this.usersTable}
        WHERE id = ${userId.toLowerCase()}
        LIMIT 1
      `);
      if (!row) return null;
      return {
        _id: new Types.ObjectId(row.id),
        ...(row.username !== null ? { username: row.username } : {}),
      };
    } catch {
      return null;
    }
  }

  async findUserUsernameInScopeCatching(
    userId: string,
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Record<string, unknown> | null> {
    if (!OBJECT_ID_HEX.test(userId)) return null;
    try {
      const row = await this.db.queryOne<{
        id: string;
        username: string | null;
      }>(pgSql`
        SELECT id, username
        FROM ${this.usersTable}
        WHERE id = ${userId.toLowerCase()}
          AND ${pgMarketScopeWhere(countrySet)}
        LIMIT 1
      `);
      if (!row) return null;
      return {
        _id: new Types.ObjectId(row.id),
        ...(row.username !== null ? { username: row.username } : {}),
      };
    } catch {
      return null;
    }
  }

  hasClaimsDep(): boolean {
    return true;
  }

  async findReferralClaimsPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ rows: Record<string, unknown>[]; total: number }> {
    const statusCond = input.filter.status;
    let where = pgSql`TRUE`;
    if (typeof statusCond === 'string') {
      where = pgSql`status = ${statusCond}`;
    } else if (
      typeof statusCond === 'object' &&
      statusCond !== null &&
      Array.isArray((statusCond as { $in?: unknown }).$in)
    ) {
      const list = (statusCond as { $in: string[] }).$in;
      where =
        list.length === 0 ? pgSql`FALSE` : pgSql`status = ANY(${list}::text[])`;
    }

    const [rows, countRow] = await Promise.all([
      this.db.query<{
        id: string;
        claimant_id: string | null;
        named_by: string | null;
        evidence: string | null;
        masked: string | null;
        referral_code: string | null;
        inviter_id: string;
        status: string;
        decided_by: string | null;
        decided_at: string | null;
        decided_reason: string | null;
        created_at: string | null;
        updated_at: string | null;
      }>(pgSql`
        SELECT id, claimant_id, named_by, evidence, masked, referral_code,
               inviter_id, status, decided_by,
               ${utcCol('decided_at')},
               decided_reason,
               ${utcCol('created_at')},
               ${utcCol('updated_at')}
        FROM ${this.claimsTable}
        WHERE ${where}
        ORDER BY created_at ASC NULLS LAST, id ASC
        LIMIT ${input.limit}
        OFFSET ${input.skip}
      `),
      this.db.queryOne<{ total: number }>(pgSql`
        SELECT COUNT(*)::int AS total
        FROM ${this.claimsTable}
        WHERE ${where}
      `),
    ]);

    return {
      rows: rows.map((r) => ({
        _id: new Types.ObjectId(r.id),
        ...(r.claimant_id !== null
          ? { claimant_id: new Types.ObjectId(r.claimant_id) }
          : {}),
        ...(r.named_by !== null ? { named_by: r.named_by } : {}),
        ...(r.evidence !== null ? { evidence: r.evidence } : {}),
        ...(r.masked !== null ? { masked: r.masked } : {}),
        ...(r.referral_code !== null ? { referral_code: r.referral_code } : {}),
        inviter_id: new Types.ObjectId(r.inviter_id),
        status: r.status,
        ...(r.decided_by !== null ? { decided_by: r.decided_by } : {}),
        ...(r.decided_at !== null
          ? { decided_at: fromUtcIso(r.decided_at) }
          : {}),
        ...(r.decided_reason !== null
          ? { decided_reason: r.decided_reason }
          : {}),
        ...(r.created_at !== null
          ? { createdAt: fromUtcIso(r.created_at) }
          : {}),
        ...(r.updated_at !== null
          ? { updatedAt: fromUtcIso(r.updated_at) }
          : {}),
      })),
      total: Number(countRow?.total ?? 0),
    };
  }

  async findClaimPartiesByIds(
    ids: readonly unknown[],
  ): Promise<Record<string, unknown>[]> {
    const hexIds = toHexList(ids);
    if (hexIds.length === 0) return [];
    const rows = await this.db.query<{
      id: string;
      username: string | null;
      referral_code: string | null;
    }>(pgSql`
      SELECT id, username, referral_code
      FROM ${this.usersTable}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      ...(r.username !== null ? { username: r.username } : {}),
      ...(r.referral_code !== null ? { referral_code: r.referral_code } : {}),
    }));
  }

  settleClaim(
    input: ReferralClaimSettleInput,
    warn: (message: string) => void,
  ): Promise<ReferralClaimSettlement> {
    const claimModel: ReferralClaimSettleDeps['claimModel'] = {
      findOne: (filter) => ({
        lean: () => ({
          exec: async () => {
            const idHex = toHexList([filter._id])[0];
            if (!idHex) return null;
            const row = await this.db.queryOne<{
              id: string;
              claimant_id: string | null;
              inviter_id: string;
              status: string;
            }>(pgSql`
              SELECT id, claimant_id, inviter_id, status
              FROM ${this.claimsTable}
              WHERE id = ${idHex}
              LIMIT 1
            `);
            if (!row) return null;
            return {
              _id: new Types.ObjectId(row.id),
              ...(row.claimant_id !== null
                ? { claimant_id: new Types.ObjectId(row.claimant_id) }
                : {}),
              inviter_id: new Types.ObjectId(row.inviter_id),
              status: row.status,
            };
          },
        }),
      }),
      updateOne: async (filter, update) => {
        const idHex = toHexList([filter._id])[0];
        if (!idHex) return { matchedCount: 0 };
        const set = (update.$set ?? {}) as Record<string, unknown>;
        const unset = (update.$unset ?? {}) as Record<string, unknown>;

        const sets: PgSqlFragment[] = [pgSql`updated_at = now()`];
        if ('status' in set) sets.push(pgSql`status = ${String(set.status)}`);
        if ('claimant_id' in set) {
          sets.push(
            pgSql`claimant_id = ${toHexList([set.claimant_id])[0] ?? null}`,
          );
        }
        if ('decided_at' in set) {
          sets.push(
            pgSql`decided_at = ${toIsoParam(set.decided_at as Date)}::timestamptz`,
          );
        }
        if ('decided_by' in set) {
          sets.push(pgSql`decided_by = ${String(set.decided_by)}`);
        }
        if ('decided_reason' in set) {
          sets.push(pgSql`decided_reason = ${String(set.decided_reason)}`);
        }
        if ('decided_at' in unset) sets.push(pgSql`decided_at = NULL`);
        if ('decided_by' in unset) sets.push(pgSql`decided_by = NULL`);
        if ('decided_reason' in unset) sets.push(pgSql`decided_reason = NULL`);
        if ('claimant_id' in unset) sets.push(pgSql`claimant_id = NULL`);

        const wheres: PgSqlFragment[] = [pgSql`id = ${idHex}`];
        if ('status' in filter)
          wheres.push(pgSql`status = ${String(filter.status)}`);
        if ('decided_at' in filter && filter.decided_at instanceof Date) {
          wheres.push(
            pgSql`decided_at = ${filter.decided_at.toISOString()}::timestamptz`,
          );
        }
        if ('decided_by' in filter) {
          wheres.push(pgSql`decided_by = ${String(filter.decided_by)}`);
        }

        const matchedCount = await this.db.execute(pgSql`
          UPDATE ${this.claimsTable}
          SET ${pgJoin(sets, ', ')}
          WHERE ${pgJoin(wheres, ' AND ')}
        `);
        return { matchedCount };
      },
    };

    // The member collection as `recordInviterIfUnset` uses it on MongoDB:
    // one hop of the loop walk, the inviter write and its take-back.
    const userModel: ReferralClaimSettleDeps['userModel'] = {
      findById: (id) => ({
        select: () => ({
          lean: () => ({
            exec: async () => {
              const idHex = toHexList([id])[0];
              if (!idHex || !OBJECT_ID_HEX.test(idHex)) return null;
              // The merge pointer too: without it a loop through a merged
              // account reads as clear (#4336 L3).
              const row = await this.db.queryOne<PgInviterLinkRow>(pgSql`
                SELECT ${PG_INVITER_LINK_COLUMNS}
                FROM ${this.usersTable}
                WHERE id = ${idHex}
                LIMIT 1
              `);
              return row ? pgInviterLink(row) : null;
            },
          }),
        }),
      }),
      updateOne: async (filter, update) => {
        const idHex = toHexList([filter._id])[0];
        if (!idHex) return { modifiedCount: 0 };
        const set = update.$set as Record<string, unknown> | undefined;
        const unset = update.$unset as Record<string, unknown> | undefined;
        const strip = pgStripUsersMarkersSql([
          'referred_by',
          'updatedAt',
          'updated_at',
        ]);

        // The write: this inviter, only while the friend has none.
        if (!unset && typeof set?.referred_by === 'string') {
          const modifiedCount = await this.db.execute(pgSql`
            UPDATE ${this.usersTable}
            SET referred_by = ${set.referred_by.toLowerCase()},
                referred_by_kind = NULL,
                referred_by_raw = NULL,
                updated_at = now(),
                ${strip}
            WHERE id = ${idHex}
              AND (referred_by IS NULL OR referred_by = '')
              AND referred_by_raw IS NULL
          `);
          return { modifiedCount };
        }

        // The take-back once the re-walk found a loop: only while the friend
        // still names this inviter, so it never removes one somebody else
        // recorded. Matching nothing here left the inviter in place while
        // the claim read as refused (#2608).
        if (
          !set &&
          unset &&
          'referred_by' in unset &&
          typeof filter.referred_by === 'string'
        ) {
          const modifiedCount = await this.db.execute(pgSql`
            UPDATE ${this.usersTable}
            SET referred_by = NULL,
                referred_by_kind = NULL,
                referred_by_raw = NULL,
                updated_at = now(),
                ${strip}
            WHERE id = ${idHex}
              AND referred_by = ${filter.referred_by.toLowerCase()}
              AND referred_by_raw IS NULL
          `);
          return { modifiedCount };
        }

        // Any other shape would silently match nothing: refuse it instead.
        throw new Error('Unsupported member update in referral claim settle');
      },
    };

    const questOutboxModel: ReferralClaimSettleDeps['questOutboxModel'] = {
      updateOne: async (_filter, update) => {
        const doc = (update.$setOnInsert ?? {}) as {
          aggregate_id: string;
          occurred_at: Date;
          payload: { referrer_id: string };
        };
        await insertPgReferralJoinPointsOutbox(
          this.db,
          this.outboxTable,
          new Types.ObjectId(doc.aggregate_id),
          new Types.ObjectId(doc.payload.referrer_id),
          doc.occurred_at,
        );
        return {};
      },
    };

    return settleReferralClaim(
      { claimModel, userModel, questOutboxModel, warn },
      input,
    );
  }

  hasVisitDep(): boolean {
    return true;
  }

  async findConvertedVisitsForFriend(
    friendId: Types.ObjectId,
    select?: string,
  ): Promise<Record<string, unknown>[]> {
    const selected = parseSelectTokens(select);
    const rows = await this.db.query<PgVisitRow>(pgSql`
      SELECT ${VISIT_COLUMNS}
      FROM ${this.visitsTable}
      WHERE converted_user_id = ${friendId.toHexString().toLowerCase()}
    `);
    return rows.map((r) => projectVisitRow(r, selected));
  }

  async isInviteCodeJourneysIndexReady(): Promise<boolean> {
    const row = this.schema
      ? await this.db.queryOne<{ indexname: string }>(pgSql`
          SELECT indexname
          FROM pg_indexes
          WHERE schemaname = ${this.schema}
            AND tablename = 'referralvisits'
            AND indexname = ${REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX}
          LIMIT 1
        `)
      : await this.db.queryOne<{ indexname: string }>(pgSql`
          SELECT indexname
          FROM pg_indexes
          WHERE schemaname = current_schema()
            AND tablename = 'referralvisits'
            AND indexname = ${REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX}
          LIMIT 1
        `);
    return row !== null;
  }

  async findInviteCodeJourneyVisits(input: {
    filter: Record<string, unknown>;
    select: string;
    sort: Record<string, 1 | -1>;
    hint: string;
    limit: number;
  }): Promise<Record<string, unknown>[]> {
    const selected = parseSelectTokens(input.select);
    const codeCond = input.filter.referral_code;
    const codes =
      typeof codeCond === 'string'
        ? [codeCond]
        : Array.isArray((codeCond as { $in?: unknown } | undefined)?.$in)
          ? (codeCond as { $in: string[] }).$in
          : [];
    if (codes.length === 0) return [];

    const convertedCond = input.filter.converted_at as
      { $gte?: Date } | undefined;
    const sinceIso =
      convertedCond?.$gte instanceof Date
        ? convertedCond.$gte.toISOString()
        : null;

    const rows = await this.db.query<PgVisitRow>(
      sinceIso
        ? pgSql`
            SELECT ${VISIT_COLUMNS}
            FROM ${this.visitsTable}
            WHERE referral_code = ANY(${codes}::text[])
              AND converted_at IS NOT NULL
              AND converted_at >= ${sinceIso}::timestamptz
            ORDER BY converted_at DESC, id DESC
            LIMIT ${input.limit}
          `
        : pgSql`
            SELECT ${VISIT_COLUMNS}
            FROM ${this.visitsTable}
            WHERE referral_code = ANY(${codes}::text[])
              AND converted_at IS NOT NULL
            ORDER BY converted_at DESC, id DESC
            LIMIT ${input.limit}
          `,
    );
    return rows.map((r) => projectVisitRow(r, selected));
  }

  async findInviterCodeById(
    id: string,
  ): Promise<{ referral_code?: string } | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const row = await this.db.queryOne<{ referral_code: string | null }>(pgSql`
      SELECT referral_code
      FROM ${this.usersTable}
      WHERE id = ${id.toLowerCase()}
      LIMIT 1
    `);
    if (!row) return null;
    return row.referral_code !== null
      ? { referral_code: row.referral_code }
      : {};
  }

  async findInviterIdByCode(code: string): Promise<{ _id?: unknown } | null> {
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.usersTable}
      WHERE referral_code = ${code}
      LIMIT 1
    `);
    return row ? { _id: new Types.ObjectId(row.id) } : null;
  }

  async findFriendsByIdsWithMarketScope(
    ids: readonly unknown[],
    marketScope: Record<string, unknown>,
  ): Promise<Array<{ _id?: unknown; createdAt?: unknown }>> {
    const hexIds = toHexList(ids);
    if (hexIds.length === 0) return [];
    const where = compileUserFilter(marketScope);
    const rows = await this.db.query<{
      id: string;
      created_at: string | null;
    }>(pgSql`
      SELECT id, ${utcCol('created_at')}
      FROM ${this.usersTable}
      WHERE id = ANY(${hexIds}::text[])
        AND ${where}
    `);
    return rows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      ...(r.created_at !== null ? { createdAt: fromUtcIso(r.created_at) } : {}),
    }));
  }

  async findFriendsForSummary(input: {
    inviterIdHex: string;
    market: string;
    countrySet: AdminGeoAccess['countrySet'];
  }): Promise<Array<{ _id?: unknown }>> {
    const rows = await this.db.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.usersTable}
      WHERE referred_by = ${input.inviterIdHex}
        AND market = ${input.market}
        AND ${pgMarketScopeWhere(input.countrySet)}
    `);
    return rows.map((r) => ({ _id: new Types.ObjectId(r.id) }));
  }

  async readInsightsData(input: {
    listMarket: string;
    withinWindow: Record<string, unknown>;
    paidWindow: Record<string, unknown>;
    purchaseStatuses: readonly string[];
  }): Promise<{
    people: AdminReferralsInsightPeopleRow[];
    payouts: Record<string, unknown>[];
  }> {
    const withinWhere = compileUserFilter(input.withinWindow, 'u.');
    const paidWhere = compilePayoutFilter(input.paidWindow);
    const statuses = [...input.purchaseStatuses];

    const [peopleRow, payoutRows] = await Promise.all([
      this.db.queryOne<{
        friends_joined: number;
        friends_shopped: number;
        inviters: number;
      }>(pgSql`
        SELECT
          COUNT(*)::int AS friends_joined,
          COUNT(*) FILTER (
            WHERE EXISTS (
              SELECT 1
              FROM ${this.conversionsTable} c
              WHERE c.user_id = u.id
                AND c.conversion_status = ANY(${statuses}::text[])
            )
          )::int AS friends_shopped,
          COUNT(DISTINCT u.referred_by)::int AS inviters
        FROM ${this.usersTable} u
        WHERE u.referred_by IS NOT NULL
          AND u.referred_by <> ''
          AND u.referred_by_raw IS NULL
          AND u.market = ${input.listMarket}
          AND ${withinWhere}
      `),
      this.db.query<{
        id: string;
        referrer_id: string;
        referee_id: string;
        source_conversion_id: string | number;
        source_payout_key: string;
        source_amount: string | number;
        source_net_cashback: string | number | null;
        percent: string | number;
        bonus_amount: string | number;
        idempotency_key: string;
        voided_at: string | null;
        paid_at: string | null;
        created_at: string | null;
      }>(pgSql`
        SELECT id,
               referrer_id,
               referee_id,
               source_conversion_id,
               source_payout_key,
               source_amount,
               source_net_cashback,
               percent,
               bonus_amount,
               idempotency_key,
               ${utcCol('voided_at')},
               ${utcCol('paid_at')},
               ${utcCol('created_at')}
        FROM ${this.payoutsTable}
        WHERE ${paidWhere}
      `),
    ]);

    const people: AdminReferralsInsightPeopleRow[] =
      peopleRow && Number(peopleRow.friends_joined) > 0
        ? [
            {
              friends_joined: Number(peopleRow.friends_joined),
              friends_shopped: Number(peopleRow.friends_shopped),
              inviters: Number(peopleRow.inviters),
            },
          ]
        : [];
    const selected = parseSelectTokens(
      'idempotency_key bonus_amount voided_at createdAt paid_at',
    );
    return {
      people,
      payouts: payoutRows.map((r) => projectPayoutRow(r, selected)),
    };
  }

  async findPayoutLedgerPage(input: {
    filter: Record<string, unknown>;
    select: string;
    skip: number;
    limit: number;
  }): Promise<{ rows: AdminReferralsPayoutRow[]; total: number }> {
    const where = compilePayoutFilter(input.filter);
    const selected = parseSelectTokens(input.select);
    const [rows, countRow] = await Promise.all([
      this.db.query<{
        id: string;
        referrer_id: string;
        referee_id: string;
        source_conversion_id: string | number;
        source_payout_key: string;
        source_amount: string | number;
        source_net_cashback: string | number | null;
        percent: string | number;
        bonus_amount: string | number;
        idempotency_key: string;
        voided_at: string | null;
        paid_at: string | null;
        created_at: string | null;
      }>(pgSql`
        SELECT id,
               referrer_id,
               referee_id,
               source_conversion_id,
               source_payout_key,
               source_amount,
               source_net_cashback,
               percent,
               bonus_amount,
               idempotency_key,
               ${utcCol('voided_at')},
               ${utcCol('paid_at')},
               ${utcCol('created_at')}
        FROM ${this.payoutsTable}
        WHERE ${where}
        ORDER BY created_at DESC NULLS LAST, id DESC
        LIMIT ${input.limit}
        OFFSET ${input.skip}
      `),
      this.db.queryOne<{ total: number }>(pgSql`
        SELECT COUNT(*)::int AS total
        FROM ${this.payoutsTable}
        WHERE ${where}
      `),
    ]);
    return {
      rows: rows.map(
        (r) => projectPayoutRow(r, selected) as AdminReferralsPayoutRow,
      ),
      total: Number(countRow?.total ?? 0),
    };
  }

  async findPayoutLedgerAll(input: {
    filter: Record<string, unknown>;
    select: string;
    maxTimeMS: number;
    sortDesc?: boolean;
  }): Promise<AdminReferralsPayoutRow[]> {
    const where = compilePayoutFilter(input.filter);
    const selected = parseSelectTokens(input.select);
    const orderBy = input.sortDesc
      ? pgRaw('created_at DESC NULLS LAST, id DESC')
      : pgRaw('id ASC');
    const rows = await this.withStatementTimeout(input.maxTimeMS, (exec) =>
      exec.query<{
        id: string;
        referrer_id: string;
        referee_id: string;
        source_conversion_id: string | number;
        source_payout_key: string;
        source_amount: string | number;
        source_net_cashback: string | number | null;
        percent: string | number;
        bonus_amount: string | number;
        idempotency_key: string;
        voided_at: string | null;
        paid_at: string | null;
        created_at: string | null;
      }>(pgSql`
        SELECT id,
               referrer_id,
               referee_id,
               source_conversion_id,
               source_payout_key,
               source_amount,
               source_net_cashback,
               percent,
               bonus_amount,
               idempotency_key,
               ${utcCol('voided_at')},
               ${utcCol('paid_at')},
               ${utcCol('created_at')}
        FROM ${this.payoutsTable}
        WHERE ${where}
        ORDER BY ${orderBy}
      `),
    );
    return rows.map(
      (r) => projectPayoutRow(r, selected) as AdminReferralsPayoutRow,
    );
  }

  async findConversionBonusRowsByKeys(
    keys: readonly string[],
    maxTimeMS?: number,
  ): Promise<Record<string, unknown>[]> {
    const unique = [...new Set(keys.filter((k) => typeof k === 'string'))];
    if (unique.length === 0) return [];
    const rows = await this.withStatementTimeout(maxTimeMS, (exec) =>
      exec.query<{
        id: string;
        referral_bonus_payout_key: string | null;
        conversion_status: string;
        referral_bonus_settled_at: string | null;
        currency: string;
        referral_bonus_reversal_open_at: string | null;
        referral_bonus_reversal_final_at: string | null;
      }>(pgSql`
        SELECT id,
               referral_bonus_payout_key,
               conversion_status,
               ${utcCol('referral_bonus_settled_at')},
               currency,
               ${utcCol('referral_bonus_reversal_open_at')},
               ${utcCol('referral_bonus_reversal_final_at')}
        FROM ${this.conversionsTable}
        WHERE referral_bonus_payout_key = ANY(${unique}::text[])
          AND referral_bonus_payout_key IS NOT NULL
          AND referral_bonus_payout_key_raw IS NULL
      `),
    );
    return rows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      ...(r.referral_bonus_payout_key !== null
        ? { referral_bonus_payout_key: r.referral_bonus_payout_key }
        : {}),
      conversion_status: r.conversion_status,
      ...(r.referral_bonus_settled_at !== null
        ? { referral_bonus_settled_at: fromUtcIso(r.referral_bonus_settled_at) }
        : {}),
      currency: r.currency,
      ...(r.referral_bonus_reversal_open_at !== null
        ? {
            referral_bonus_reversal_open_at: fromUtcIso(
              r.referral_bonus_reversal_open_at,
            ),
          }
        : {}),
      ...(r.referral_bonus_reversal_final_at !== null
        ? {
            referral_bonus_reversal_final_at: fromUtcIso(
              r.referral_bonus_reversal_final_at,
            ),
          }
        : {}),
    }));
  }
}

type PgVisitRow = {
  id: string;
  view_id: string;
  referral_code: string;
  link_shape: string | null;
  device: string;
  consent_granted: boolean;
  steps_reached: string[];
  trail: unknown;
  first_seen_at: string;
  last_seen_at: string;
  converted_user_id: string | null;
  converted_at: string | null;
};

const VISIT_COLUMNS = pgSql`
  id,
  view_id,
  referral_code,
  link_shape,
  device,
  consent_granted,
  steps_reached,
  trail,
  ${utcCol('first_seen_at')},
  ${utcCol('last_seen_at')},
  converted_user_id,
  ${utcCol('converted_at')}
`;

function projectVisitRow(
  row: PgVisitRow,
  selected: Set<string> | null,
): Record<string, unknown> {
  const full: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    view_id: row.view_id,
    referral_code: row.referral_code,
    ...(row.link_shape !== null ? { link_shape: row.link_shape } : {}),
    device: row.device,
    consent_granted: row.consent_granted,
    steps_reached: row.steps_reached,
    trail: row.trail,
    first_seen_at: fromUtcIso(row.first_seen_at),
    last_seen_at: fromUtcIso(row.last_seen_at),
    ...(row.converted_user_id !== null
      ? { converted_user_id: new Types.ObjectId(row.converted_user_id) }
      : {}),
    ...(row.converted_at !== null
      ? { converted_at: fromUtcIso(row.converted_at) }
      : {}),
  };
  if (!selected) return full;
  const out: Record<string, unknown> = { _id: full._id };
  for (const field of selected) {
    if (field in full) out[field] = full[field];
  }
  return out;
}

function projectPayoutRow(
  row: {
    id: string;
    referrer_id: string;
    referee_id: string;
    source_conversion_id: string | number;
    source_payout_key: string;
    source_amount: string | number;
    source_net_cashback: string | number | null;
    percent: string | number;
    bonus_amount: string | number;
    idempotency_key: string;
    voided_at: string | null;
    paid_at: string | null;
    created_at: string | null;
  },
  selected: Set<string> | null,
): Record<string, unknown> {
  const full: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    referrer_id: new Types.ObjectId(row.referrer_id),
    referee_id: new Types.ObjectId(row.referee_id),
    source_conversion_id: Number(row.source_conversion_id),
    source_payout_key: row.source_payout_key,
    source_amount: Number(row.source_amount),
    ...(pgNum(row.source_net_cashback) !== undefined
      ? { source_net_cashback: pgNum(row.source_net_cashback) }
      : {}),
    percent: Number(row.percent),
    bonus_amount: Number(row.bonus_amount),
    idempotency_key: row.idempotency_key,
    ...(row.voided_at !== null ? { voided_at: fromUtcIso(row.voided_at) } : {}),
    ...(row.paid_at !== null ? { paid_at: fromUtcIso(row.paid_at) } : {}),
    ...(row.created_at !== null
      ? { createdAt: fromUtcIso(row.created_at) }
      : {}),
  };
  if (!selected) return full;
  const out: Record<string, unknown> = { _id: full._id };
  for (const field of selected) {
    if (field in full) out[field] = full[field];
  }
  return out;
}
