import { Injectable } from '@nestjs/common';
import { ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES } from '@gogocash/contracts';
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
import { AWAITING_PAYOUT_DETAILS } from 'src/withdraw/withdraw-status';

import {
  buildPgConversionPayoutNewSql,
  CONVERSION_PAYOUT_NUMERIC_SQL,
  conversionOfferJoinSql,
  marketScopeSql,
  toUtcDate,
  utcCol,
} from '../admin-pg-read.helpers';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import {
  DASHBOARD_CURRENCY,
  DashboardMoneyPort,
  FINANCIAL_INCLUDED_STATUSES,
  type AwaitingPayoutDetailsRow,
  type ConversionCurrencyRow,
  type ConversionInsights,
  type ConversionTotalsRow,
  type CurrencyShareRow,
  type StoredWalletFee,
  type WalletFee,
  type WithdrawalStatusRow,
} from './dashboard-money.port';
import { MS_DAY, type DashboardRangeWindow } from './dashboard-range';

const SHARE_READ_MAX_TIME_MS = 3_000;
const AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS = 3_000;

function numericWithdrawColExpr(
  colName: string,
  hasKindCol: boolean,
): PgRawSql {
  const kindGuard = hasKindCol
    ? `${colName}_kind IS NULL OR ${colName}_kind IN ('number', 'int', 'long', 'double', 'decimal')`
    : `${colName}_raw IS NULL`;
  const kindRawExpr = hasKindCol
    ? `WHEN ${colName}_kind IN ('string', 'text')
        AND (${colName}_raw #>> '{}') ~ '^\\s*[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?\\s*$'
        THEN btrim(${colName}_raw #>> '{}')::double precision
       WHEN ${colName}_kind IN ('bool', 'boolean')
        THEN CASE WHEN ${colName}_raw = 'true'::jsonb THEN 1::double precision ELSE 0::double precision END`
    : `WHEN jsonb_typeof(${colName}_raw) = 'string'
        AND (${colName}_raw #>> '{}') ~ '^\\s*[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?\\s*$'
        THEN btrim(${colName}_raw #>> '{}')::double precision
       WHEN jsonb_typeof(${colName}_raw) = 'boolean'
        THEN CASE WHEN ${colName}_raw = 'true'::jsonb THEN 1::double precision ELSE 0::double precision END`;
  return pgRaw(`(
    CASE
      WHEN '${colName}' = ANY(COALESCE(stored_null_keys, '{}'::text[])) THEN 0::double precision
      WHEN ${kindGuard} THEN ${colName}::double precision
      ${kindRawExpr}
      ELSE 0::double precision
    END
  )`);
}

const VALID_DATETIME_CONVERSION_SQL = pgRaw(`(
  c.datetime_conversion IS NOT NULL
  AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
  AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
  AND (c.datetime_conversion_kind IS NULL OR c.datetime_conversion_kind = 'date')
  AND c.datetime_conversion_raw IS NULL
)`);

const COMMERCIAL_SCOPE_SQL = pgRaw(`(
  c.quest_synthetic_reward IS DISTINCT FROM TRUE
  AND c.offer_name IS DISTINCT FROM 'reward_conversion_quest'
)`);

const CURRENCY_KEY_SQL = pgRaw(`(
  CASE
    WHEN 'currency' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[]))
      OR 'currency' = ANY(COALESCE(c.stored_null_keys, '{}'::text[]))
      OR c.currency IS NULL
    THEN ''
    ELSE upper(regexp_replace(c.currency, '^\\s+|\\s+$', '', 'g'))
  END
)`);

const STATUS_LOWER_SQL = pgRaw(`(
  CASE
    WHEN 'conversion_status' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[]))
      OR 'conversion_status' = ANY(COALESCE(c.stored_null_keys, '{}'::text[]))
      OR c.conversion_status IS NULL
      OR c.conversion_status_raw IS NOT NULL
    THEN NULL
    ELSE lower(regexp_replace(c.conversion_status, '^\\s+|\\s+$', '', 'g'))
  END
)`);

const ELIGIBLE_STATUS_PREDICATE = pgSql`${STATUS_LOWER_SQL} = ANY(${[...FINANCIAL_INCLUDED_STATUSES]}::text[])`;
const THB_ELIGIBLE_PREDICATE = pgSql`(${CURRENCY_KEY_SQL} = ${DASHBOARD_CURRENCY} AND ${ELIGIBLE_STATUS_PREDICATE})`;

const PAYOUT_NUM_SQL = pgRaw(`(
  CASE
    WHEN 'payout' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])) THEN 0::double precision
    WHEN c.payout_kind IS NULL OR c.payout_kind IN ('number', 'int', 'long', 'double', 'decimal')
      THEN c.payout::double precision
    WHEN c.payout_kind IN ('bool', 'boolean')
      THEN CASE WHEN c.payout_raw = 'true'::jsonb THEN 1::double precision ELSE 0::double precision END
    WHEN c.payout_kind IN ('string', 'text')
      AND (c.payout_raw #>> '{}') ~ '^\\s*[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?\\s*$'
      THEN btrim(c.payout_raw #>> '{}')::double precision
    WHEN c.payout_kind = 'date'
      THEN (EXTRACT(EPOCH FROM (c.payout_raw #>> '{}')::timestamptz) * 1000.0)::double precision
    ELSE 0::double precision
  END
)`);

const SALE_NUM_SQL = pgRaw(`(
  CASE
    WHEN 'sale_amount' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])) THEN 0::double precision
    WHEN c.sale_amount_kind IS NULL OR c.sale_amount_kind IN ('number', 'int', 'long', 'double', 'decimal')
      THEN c.sale_amount::double precision
    WHEN c.sale_amount_kind IN ('bool', 'boolean')
      THEN CASE WHEN c.sale_amount_raw = 'true'::jsonb THEN 1::double precision ELSE 0::double precision END
    WHEN c.sale_amount_kind IN ('string', 'text')
      AND (c.sale_amount_raw #>> '{}') ~ '^\\s*[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?\\s*$'
      THEN btrim(c.sale_amount_raw #>> '{}')::double precision
    WHEN c.sale_amount_kind = 'date'
      THEN (EXTRACT(EPOCH FROM (c.sale_amount_raw #>> '{}')::timestamptz) * 1000.0)::double precision
    ELSE 0::double precision
  END
)`);

function cutMinorPg(expr: PgRawSql): PgRawSql {
  return pgRaw(
    `(trunc(round(((${expr.sqlText})::double precision * 100.0)::numeric, 6)))::bigint`,
  );
}

const NETWORK_ID_SQL = pgRaw(`lower(COALESCE(c.source, 'involve'))`);
const PROVIDER_ACCT_SQL = pgRaw(
  `COALESCE(c.provider_account, c.network_account, 'default')`,
);

type FeeRateSqlRow = {
  system: string | number | null;
  system_stored: boolean | null;
  system_kind: string | null;
  max_cap: string | number | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
};

type TotalsSqlRow = {
  count: number;
  total_payout_minor: string;
  total_sale_minor: string;
};

type CurrencySqlRow = {
  currency_key: string;
  conversions: number;
  gmv_minor: string;
  payout_minor: string;
};

type TopOfferSqlRow = {
  network_id: string;
  provider_account: string;
  offer_id: string;
  offer_id_absent: boolean;
  conversions: number;
  gmv_minor: string;
  payout_minor: string;
  latest_offer_name: string | null;
  latest_merchant_id: string | null;
  latest_merchant_absent: boolean;
  latest_catalog_offer_id: string | null;
  latest_catalog_offer_source: string | null;
  offer_logo_desktop: string | null;
  offer_logo_mobile: string | null;
  offer_logo_circle: string | null;
  offer_logo: string | null;
  offer_banner: string | null;
  offer_banner_mobile: string | null;
  has_offer: boolean;
};

type NetworkBreakdownSqlRow = {
  network_id: string;
  offer_ids: Array<{ offerId?: unknown; providerAccount: unknown }>;
  conversions: number;
  gmv_minor: string;
  payout_minor: string;
};

type TimeSeriesSqlRow = {
  day: string;
  count: number;
  total_payout_minor: string;
  total_sale_minor: string;
};

type WithdrawStatusSqlRow = {
  status_key: string;
  count: number;
  total_minor: string;
  net_minor: string;
  fee_minor: string;
  oldest_text: string | null;
  newest_text: string | null;
  oldest_utc: string | null;
  newest_utc: string | null;
  pending_under_24h: number;
  pending_24_to_48h: number;
  pending_over_48h: number;
};

@Injectable()
export class PostgresDashboardMoneyAdapter extends DashboardMoneyPort {
  private readonly executor: PgPoolExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.conversionsTable = pgTable('conversions', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async walletFee(): Promise<StoredWalletFee | null | undefined> {
    const row = await this.executor.queryOne<FeeRateSqlRow>(pgSql`
      SELECT
        system,
        system_stored,
        system_kind,
        max_cap,
        max_cap_stored,
        max_cap_kind
      FROM ${this.feeRatesTable}
      ORDER BY row_id ASC, id COLLATE "C" ASC
      LIMIT 1
    `);
    if (!row) return null;
    const system =
      (row.system_kind === 'number' || row.system_stored === true) &&
      row.system !== null &&
      row.system_kind !== 'null' &&
      row.system_kind !== 'text'
        ? Number(row.system)
        : null;
    const max_cap =
      (row.max_cap_kind === 'number' || row.max_cap_stored === true) &&
      row.max_cap !== null &&
      row.max_cap_kind !== 'null' &&
      row.max_cap_kind !== 'text'
        ? Number(row.max_cap)
        : null;
    return { system, max_cap };
  }

  conversionTotals(
    countrySet: AdminCountrySet,
  ): Promise<ConversionTotalsRow[]> {
    const scopeParts: PgSqlFragment[] = [pgSql`${COMMERCIAL_SCOPE_SQL}`];
    const mkt = marketScopeSql(countrySet, 'c.market');
    if (mkt) scopeParts.push(mkt);
    const scopeWhere = pgJoin(scopeParts, ' AND ');

    return this.executor
      .query<TotalsSqlRow>(
        pgSql`
        SELECT
          COUNT(*)::int AS count,
          SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS total_payout_minor,
          SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS total_sale_minor
        FROM ${this.conversionsTable} c
        WHERE ${scopeWhere}
        HAVING COUNT(*) > 0
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: null,
          count: r.count,
          totalPayout: Number(r.total_payout_minor) / 100,
          totalSaleAmount: Number(r.total_sale_minor) / 100,
        })),
      );
  }

  conversionInsights(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
  ): Promise<ConversionInsights[]> {
    const currFrom = window.current.from.toISOString();
    const currTo = window.current.to.toISOString();
    const priorFrom = window.prior?.from.toISOString() ?? null;
    const priorTo = window.prior?.to.toISOString() ?? null;

    const scopeParts: PgSqlFragment[] = [
      pgSql`${COMMERCIAL_SCOPE_SQL}`,
      pgSql`${VALID_DATETIME_CONVERSION_SQL}`,
    ];
    const mkt = marketScopeSql(countrySet, 'c.market');
    if (mkt) scopeParts.push(mkt);
    const baseWhere = pgJoin(scopeParts, ' AND ');
    const currentWhere = pgSql`${baseWhere} AND c.datetime_conversion >= ${currFrom}::timestamptz AND c.datetime_conversion <= ${currTo}::timestamptz`;
    const priorWhere =
      priorFrom && priorTo
        ? pgSql`${baseWhere} AND c.datetime_conversion >= ${priorFrom}::timestamptz AND c.datetime_conversion <= ${priorTo}::timestamptz`
        : null;

    const queryTotals = (whereClause: PgSqlFragment | null) =>
      whereClause === null
        ? Promise.resolve([])
        : this.executor
            .query<TotalsSqlRow>(
              pgSql`
              SELECT
                COUNT(*)::int AS count,
                SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS total_payout_minor,
                SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS total_sale_minor
              FROM ${this.conversionsTable} c
              WHERE ${whereClause}
              HAVING COUNT(*) > 0
            `,
            )
            .then((rows) =>
              rows.map((r) => ({
                _id: null,
                count: r.count,
                totalPayout: Number(r.total_payout_minor) / 100,
                totalSaleAmount: Number(r.total_sale_minor) / 100,
              })),
            );

    const queryCurrencyBreakdown = (whereClause: PgSqlFragment | null) =>
      whereClause === null
        ? Promise.resolve([] as ConversionCurrencyRow[])
        : this.executor
            .query<CurrencySqlRow>(
              pgSql`
              SELECT
                ${CURRENCY_KEY_SQL} COLLATE "C" AS currency_key,
                COUNT(*)::int AS conversions,
                SUM(CASE WHEN ${ELIGIBLE_STATUS_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS gmv_minor,
                SUM(CASE WHEN ${ELIGIBLE_STATUS_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS payout_minor
              FROM ${this.conversionsTable} c
              WHERE ${whereClause}
              GROUP BY 1
              ORDER BY conversions DESC, currency_key ASC
            `,
            )
            .then((rows) =>
              rows.map((r) => ({
                _id: r.currency_key,
                conversions: r.conversions,
                gmv: Number(r.gmv_minor) / 100,
                payout: Number(r.payout_minor) / 100,
              })),
            );

    const byStatusPromise = this.executor.query<{
      _id: string;
      count: number;
    }>(pgSql`
      SELECT
        CASE
          WHEN ${STATUS_LOWER_SQL} = 'paid' THEN 'approved'
          WHEN ${STATUS_LOWER_SQL} IS NULL THEN 'unknown'
          ELSE ${STATUS_LOWER_SQL}
        END AS _id,
        COUNT(*)::int AS count
      FROM ${this.conversionsTable} c
      WHERE ${currentWhere}
      GROUP BY 1
    `);

    const topOfferCurrenciesPromise = this.executor
      .query<{
        network_id: string;
        provider_account: string;
        offer_id: string;
        offer_id_absent: boolean;
        currency: string;
        conversions: number;
        gmv_minor: string;
        payout_minor: string;
      }>(
        pgSql`
        SELECT
          ${NETWORK_ID_SQL} AS network_id,
          ${PROVIDER_ACCT_SQL} AS provider_account,
          c.offer_id,
          ('offer_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[]))) AS offer_id_absent,
          ${CURRENCY_KEY_SQL} AS currency,
          COUNT(*)::int AS conversions,
          SUM(CASE WHEN ${ELIGIBLE_STATUS_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS gmv_minor,
          SUM(CASE WHEN ${ELIGIBLE_STATUS_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS payout_minor
        FROM ${this.conversionsTable} c
        WHERE ${currentWhere}
        GROUP BY 1, 2, 3, 4, 5
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: {
            networkId: r.network_id,
            providerAccount: r.provider_account,
            ...(r.offer_id_absent ? {} : { offerId: Number(r.offer_id) }),
            currency: r.currency,
          },
          conversions: r.conversions,
          gmv: Number(r.gmv_minor) / 100,
          payout: Number(r.payout_minor) / 100,
        })),
      );

    const networkCurrenciesPromise = this.executor
      .query<{
        network_id: string;
        currency: string;
        conversions: number;
        gmv_minor: string;
        payout_minor: string;
      }>(
        pgSql`
        SELECT
          ${NETWORK_ID_SQL} AS network_id,
          ${CURRENCY_KEY_SQL} AS currency,
          COUNT(*)::int AS conversions,
          SUM(CASE WHEN ${ELIGIBLE_STATUS_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS gmv_minor,
          SUM(CASE WHEN ${ELIGIBLE_STATUS_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS payout_minor
        FROM ${this.conversionsTable} c
        WHERE ${currentWhere}
        GROUP BY 1, 2
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: { networkId: r.network_id, currency: r.currency },
          conversions: r.conversions,
          gmv: Number(r.gmv_minor) / 100,
          payout: Number(r.payout_minor) / 100,
        })),
      );

    const dataQualityPromise = this.executor
      .query<{
        latest_utc: string | null;
        attributed_count: number;
      }>(
        pgSql`
        SELECT
          ${pgRaw(utcCol('MAX(c.datetime_conversion)', 'latest_utc'))},
          COUNT(*) FILTER (
            WHERE c.user_id IS NOT NULL
              AND (c.user_id_kind IS NULL OR c.user_id_kind = 'objectid')
              AND NOT ('user_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
              AND NOT ('user_id' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
          )::int AS attributed_count
        FROM ${this.conversionsTable} c
        WHERE ${currentWhere}
        HAVING COUNT(*) > 0
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: null,
          latestConversionAt: toUtcDate(
            r.latest_utc,
            'dataQuality.latestConversionAt',
          ),
          attributedCount: r.attributed_count,
        })),
      );

    const topOffersPromise = this.executor
      .query<TopOfferSqlRow>(
        pgSql`
        WITH grouped AS (
          SELECT
            ${NETWORK_ID_SQL} COLLATE "C" AS network_id,
            ${PROVIDER_ACCT_SQL} COLLATE "C" AS provider_account,
            c.offer_id,
            bool_and('offer_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[]))) AS offer_id_absent,
            COUNT(*)::int AS conversions,
            SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS gmv_minor,
            SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS payout_minor
          FROM ${this.conversionsTable} c
          WHERE ${currentWhere}
          GROUP BY 1, 2, 3
          ORDER BY conversions DESC, network_id ASC, provider_account ASC, c.offer_id ASC NULLS FIRST
          LIMIT 8
        )
        SELECT
          g.network_id,
          g.provider_account,
          g.offer_id,
          g.offer_id_absent,
          g.conversions,
          g.gmv_minor,
          g.payout_minor,
          lat.offer_name AS latest_offer_name,
          lat.merchant_id AS latest_merchant_id,
          lat.merchant_absent AS latest_merchant_absent,
          lat.catalog_offer_id AS latest_catalog_offer_id,
          lat.catalog_offer_source AS latest_catalog_offer_source,
          off.logo_desktop AS offer_logo_desktop,
          off.logo_mobile AS offer_logo_mobile,
          off.logo_circle AS offer_logo_circle,
          off.logo AS offer_logo,
          off.banner AS offer_banner,
          off.banner_mobile AS offer_banner_mobile,
          (off.id IS NOT NULL) AS has_offer
        FROM grouped g
        LEFT JOIN LATERAL (
          SELECT
            CASE
              WHEN 'offer_name' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[]))
                OR 'offer_name' = ANY(COALESCE(c.stored_null_keys, '{}'::text[]))
              THEN NULL
              ELSE c.offer_name
            END AS offer_name,
            c.merchant_id,
            ('merchant_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[]))) AS merchant_absent,
            c.catalog_offer_id,
            c.catalog_offer_source
          FROM ${this.conversionsTable} c
          WHERE ${currentWhere}
            AND ${NETWORK_ID_SQL} = g.network_id
            AND ${PROVIDER_ACCT_SQL} = g.provider_account
            AND c.offer_id IS NOT DISTINCT FROM g.offer_id
          ORDER BY c.datetime_conversion DESC, c.id COLLATE "C" DESC
          LIMIT 1
        ) lat ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            o.id,
            o.logo_desktop,
            o.logo_mobile,
            o.logo_circle,
            o.logo,
            o.banner,
            o.banner_mobile
          FROM ${this.offersTable} o
          WHERE COALESCE(o.source, 'involve') = COALESCE(lat.catalog_offer_source, g.network_id)
            AND o.offer_id = COALESCE(lat.catalog_offer_id, g.offer_id)
          ORDER BY o.seq ASC NULLS LAST, o.id COLLATE "C" ASC
          LIMIT 1
        ) off ON TRUE
        ORDER BY g.conversions DESC, g.network_id ASC, g.provider_account ASC, g.offer_id ASC NULLS FIRST
      `,
      )
      .then((rows) =>
        rows.map((r) => {
          const latest: Record<string, unknown> = {};
          if (r.latest_offer_name !== null) {
            latest.offerName = r.latest_offer_name;
          }
          if (!r.latest_merchant_absent && r.latest_merchant_id !== null) {
            latest.merchantId = Number(r.latest_merchant_id);
          }
          if (r.latest_catalog_offer_id !== null) {
            latest.catalogOfferId = Number(r.latest_catalog_offer_id);
          }
          if (r.latest_catalog_offer_source !== null) {
            latest.catalogOfferSource = r.latest_catalog_offer_source;
          }
          const offerLogo: Record<string, unknown> = {};
          if (r.offer_logo_desktop !== null) {
            offerLogo.logo_desktop = r.offer_logo_desktop;
          }
          if (r.offer_logo_mobile !== null) {
            offerLogo.logo_mobile = r.offer_logo_mobile;
          }
          if (r.offer_logo_circle !== null) {
            offerLogo.logo_circle = r.offer_logo_circle;
          }
          if (r.offer_logo !== null) offerLogo.logo = r.offer_logo;
          if (r.offer_banner !== null) offerLogo.banner = r.offer_banner;
          if (r.offer_banner_mobile !== null) {
            offerLogo.banner_mobile = r.offer_banner_mobile;
          }
          return {
            _id: {
              networkId: r.network_id,
              providerAccount: r.provider_account,
              ...(r.offer_id_absent ? {} : { offerId: Number(r.offer_id) }),
            },
            latest,
            conversions: r.conversions,
            gmv: Number(r.gmv_minor) / 100,
            payout: Number(r.payout_minor) / 100,
            offer: r.has_offer ? [offerLogo] : [],
          };
        }),
      );

    const networkBreakdownPromise = this.executor
      .query<NetworkBreakdownSqlRow>(
        pgSql`
        SELECT
          ${NETWORK_ID_SQL} COLLATE "C" AS network_id,
          COALESCE(
            jsonb_agg(
              DISTINCT (
                CASE
                  WHEN 'offer_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[]))
                  THEN jsonb_build_object('providerAccount', ${PROVIDER_ACCT_SQL})
                  ELSE jsonb_build_object('offerId', c.offer_id, 'providerAccount', ${PROVIDER_ACCT_SQL})
                END
              )
            ),
            '[]'::jsonb
          ) AS offer_ids,
          COUNT(*)::int AS conversions,
          SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS gmv_minor,
          SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS payout_minor
        FROM ${this.conversionsTable} c
        WHERE ${currentWhere}
        GROUP BY 1
        ORDER BY conversions DESC, network_id ASC
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: r.network_id,
          offerIds: r.offer_ids.map((item) => ({
            ...(item.offerId !== undefined
              ? { offerId: Number(item.offerId) }
              : {}),
            providerAccount: item.providerAccount,
          })),
          conversions: r.conversions,
          gmv: Number(r.gmv_minor) / 100,
          payout: Number(r.payout_minor) / 100,
        })),
      );

    const timeSeriesPromise = this.executor
      .query<TimeSeriesSqlRow>(
        pgSql`
        SELECT
          to_char(c.datetime_conversion AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') COLLATE "C" AS day,
          COUNT(*)::int AS count,
          SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(PAYOUT_NUM_SQL)} ELSE 0 END)::bigint AS total_payout_minor,
          SUM(CASE WHEN ${THB_ELIGIBLE_PREDICATE} THEN ${cutMinorPg(SALE_NUM_SQL)} ELSE 0 END)::bigint AS total_sale_minor
        FROM ${this.conversionsTable} c
        WHERE ${currentWhere}
        GROUP BY 1
        ORDER BY day ASC
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: r.day,
          count: r.count,
          totalPayout: Number(r.total_payout_minor) / 100,
          totalSaleAmount: Number(r.total_sale_minor) / 100,
        })),
      );

    return Promise.all([
      queryTotals(currentWhere),
      queryTotals(priorWhere),
      byStatusPromise,
      queryCurrencyBreakdown(currentWhere),
      queryCurrencyBreakdown(priorWhere),
      topOfferCurrenciesPromise,
      networkCurrenciesPromise,
      dataQualityPromise,
      topOffersPromise,
      networkBreakdownPromise,
      timeSeriesPromise,
    ]).then(
      ([
        currentTotals,
        priorTotals,
        byStatus,
        currencyBreakdown,
        priorCurrencyBreakdown,
        topOfferCurrencies,
        networkCurrencies,
        dataQuality,
        topOffers,
        networkBreakdown,
        timeSeries,
      ]) => [
        {
          currentTotals,
          priorTotals,
          byStatus,
          currencyBreakdown,
          priorCurrencyBreakdown,
          topOfferCurrencies,
          networkCurrencies,
          dataQuality,
          topOffers,
          networkBreakdown,
          timeSeries,
        },
      ],
    );
  }

  withdrawalsByStatus(
    now: Date,
    countrySet: AdminCountrySet,
  ): Promise<WithdrawalStatusRow[]> {
    const oneDayAgoIso = new Date(now.getTime() - MS_DAY).toISOString();
    const twoDaysAgoIso = new Date(now.getTime() - 2 * MS_DAY).toISOString();

    const scopeParts: PgSqlFragment[] = [
      pgSql`(w.currency = ${DASHBOARD_CURRENCY} AND w.currency_raw IS NULL AND NOT ('currency' = ANY(COALESCE(w.stored_absent_keys, '{}'::text[]))) AND NOT ('currency' = ANY(COALESCE(w.stored_null_keys, '{}'::text[]))))`,
    ];
    const mkt = marketScopeSql(countrySet, 'w.market');
    if (mkt) scopeParts.push(mkt);
    const scopeWhere = pgJoin(scopeParts, ' AND ');

    const statusLower = pgRaw(`(
      CASE
        WHEN 'status' = ANY(COALESCE(w.stored_absent_keys, '{}'::text[]))
          OR 'status' = ANY(COALESCE(w.stored_null_keys, '{}'::text[]))
          OR w.status IS NULL
          OR w.status_raw IS NOT NULL
        THEN 'unknown'
        ELSE lower(w.status)
      END
    )`);
    const validCreatedAt = pgRaw(`(
      w.created_at IS NOT NULL
      AND NOT ('created_at' = ANY(COALESCE(w.stored_absent_keys, '{}'::text[])))
      AND NOT ('created_at' = ANY(COALESCE(w.stored_null_keys, '{}'::text[])))
      AND (w.created_at_kind IS NULL OR w.created_at_kind = 'date')
      AND w.created_at_raw IS NULL
    )`);
    const totalMinor = cutMinorPg(
      numericWithdrawColExpr('amount_total', false),
    );
    const netMinor = cutMinorPg(numericWithdrawColExpr('amount_net', true));

    return this.executor
      .query<WithdrawStatusSqlRow>(
        pgSql`
        SELECT
          ${statusLower} AS status_key,
          COUNT(*)::int AS count,
          SUM(${totalMinor})::bigint AS total_minor,
          SUM(${netMinor})::bigint AS net_minor,
          SUM(GREATEST(${totalMinor} - ${netMinor}, 0))::bigint AS fee_minor,
          MIN(
            CASE
              WHEN w.created_at_kind IN ('string', 'text') THEN (w.created_at_raw #>> '{}') COLLATE "C"
              ELSE NULL
            END
          ) AS oldest_text,
          MAX(
            CASE
              WHEN w.created_at_kind IN ('string', 'text') THEN (w.created_at_raw #>> '{}') COLLATE "C"
              ELSE NULL
            END
          ) AS newest_text,
          ${pgRaw(utcCol(`MIN(CASE WHEN ${validCreatedAt.sqlText} THEN w.created_at ELSE NULL END)`, 'oldest_utc'))},
          ${pgRaw(utcCol(`MAX(CASE WHEN ${validCreatedAt.sqlText} THEN w.created_at ELSE NULL END)`, 'newest_utc'))},
          COUNT(*) FILTER (
            WHERE ${statusLower} = 'pending'
              AND ${validCreatedAt}
              AND w.created_at >= ${oneDayAgoIso}::timestamptz
          )::int AS pending_under_24h,
          COUNT(*) FILTER (
            WHERE ${statusLower} = 'pending'
              AND ${validCreatedAt}
              AND w.created_at >= ${twoDaysAgoIso}::timestamptz
              AND w.created_at < ${oneDayAgoIso}::timestamptz
          )::int AS pending_24_to_48h,
          COUNT(*) FILTER (
            WHERE ${statusLower} = 'pending'
              AND (
                w.created_at_kind IN ('string', 'text')
                OR (${validCreatedAt} AND w.created_at < ${twoDaysAgoIso}::timestamptz)
              )
          )::int AS pending_over_48h
        FROM ${this.withdrawsTable} w
        WHERE ${scopeWhere}
        GROUP BY 1
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: r.status_key,
          count: r.count,
          totalAmount: Number(r.total_minor) / 100,
          netAmount: Number(r.net_minor) / 100,
          feeAmount: Number(r.fee_minor) / 100,
          oldestAt:
            r.oldest_text !== null
              ? r.oldest_text
              : r.oldest_utc !== null
                ? toUtcDate(r.oldest_utc, 'withdrawalsByStatus.oldestAt')
                : null,
          newestAt:
            r.newest_utc !== null
              ? toUtcDate(r.newest_utc, 'withdrawalsByStatus.newestAt')
              : r.newest_text,
          pendingUnder24h: r.pending_under_24h,
          pending24To48h: r.pending_24_to_48h,
          pendingOver48h: r.pending_over_48h,
        })),
      );
  }

  awaitingPayoutDetails(
    countrySet: AdminCountrySet,
  ): Promise<AwaitingPayoutDetailsRow[]> {
    const scopeParts: PgSqlFragment[] = [
      pgSql`w.status = ${AWAITING_PAYOUT_DETAILS}`,
      pgSql`w.status_raw IS NULL`,
      pgSql`(w.parent_withdraw_id IS NULL OR 'parent_withdraw_id' = ANY(COALESCE(w.stored_null_keys, '{}'::text[])) OR 'parent_withdraw_id' = ANY(COALESCE(w.stored_absent_keys, '{}'::text[])))`,
      pgSql`w.mycashback_voided_at IS NULL`,
    ];
    const mkt = marketScopeSql(countrySet, 'w.market');
    if (mkt) scopeParts.push(mkt);
    const scopeWhere = pgJoin(scopeParts, ' AND ');
    const unsentStatuses = [...ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES];

    const currencyKey = pgRaw(`(
      CASE
        WHEN 'currency' = ANY(COALESCE(w.stored_absent_keys, '{}'::text[]))
          OR 'currency' = ANY(COALESCE(w.stored_null_keys, '{}'::text[]))
          OR w.currency IS NULL
        THEN ''
        ELSE upper(regexp_replace(w.currency, '^\\s+|\\s+$', '', 'g'))
      END
    )`);
    const totalMinor = cutMinorPg(
      numericWithdrawColExpr('amount_total', false),
    );
    const halfTotalMinor = pgRaw(
      `(trunc(round(((CASE WHEN h.amount_total_raw IS NULL THEN h.amount_total::double precision ELSE 0::double precision END) * 100.0)::numeric, 6)))::bigint`,
    );

    return this.executor
      .runWithStatementTimeout(
        String(AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS),
        (txExec) =>
          txExec.query<{ _id: string; count: number; minor: string }>(pgSql`
            SELECT
              ${currencyKey} COLLATE "C" AS _id,
              COUNT(*)::int AS count,
              SUM(${totalMinor} + COALESCE(halves.minor, 0))::bigint AS minor
            FROM ${this.withdrawsTable} w
            LEFT JOIN LATERAL (
              SELECT COALESCE(SUM(${halfTotalMinor}), 0)::bigint AS minor
              FROM ${this.withdrawsTable} h
              WHERE h.parent_withdraw_id = w.id
                AND h.mycashback_voided_at IS NULL
                AND h.status_raw IS NULL
                AND lower(regexp_replace(COALESCE(h.status, ''), '^\\s+|\\s+$', '', 'g')) = ANY(${unsentStatuses}::text[])
            ) halves ON TRUE
            WHERE ${scopeWhere}
            GROUP BY 1
            ORDER BY count DESC, _id ASC
          `),
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: r._id,
          count: r.count,
          minor: Number(r.minor),
        })),
      );
  }

  currencyShare(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
    fee: WalletFee,
  ): Promise<CurrencyShareRow[]> {
    const earliestFrom = (
      window.prior?.from ?? window.current.from
    ).toISOString();
    const currFrom = window.current.from.toISOString();
    const currTo = window.current.to.toISOString();

    const scopeParts: PgSqlFragment[] = [
      pgSql`${COMMERCIAL_SCOPE_SQL}`,
      pgSql`${VALID_DATETIME_CONVERSION_SQL}`,
      pgSql`c.datetime_conversion >= ${earliestFrom}::timestamptz`,
      pgSql`c.datetime_conversion <= ${currTo}::timestamptz`,
      ELIGIBLE_STATUS_PREDICATE,
    ];
    if (window.prior) {
      const priorTo = window.prior.to.toISOString();
      scopeParts.push(
        pgSql`(c.datetime_conversion >= ${currFrom}::timestamptz OR c.datetime_conversion <= ${priorTo}::timestamptz)`,
      );
    }
    const mkt = marketScopeSql(countrySet, 'c.market');
    if (mkt) scopeParts.push(mkt);
    const scopeWhere = pgJoin(scopeParts, ' AND ');

    const payoutNewSql = buildPgConversionPayoutNewSql({
      feeSystemPercent: fee.system,
      feeMaxCap: fee.max_cap,
      coercePayoutNumeric: true,
    });
    const heldByWalletSql = pgRaw(`(
      (c.user_id IS NOT NULL
        AND (c.user_id_kind IS NULL OR c.user_id_kind = 'objectid')
        AND NOT ('user_id' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
        AND NOT ('user_id' = ANY(COALESCE(c.stored_null_keys, '{}'::text[]))))
      OR (
        c.aff_sub1 IS NOT NULL
        AND char_length(c.aff_sub1) = 32
        AND c.aff_sub1 ~ '^user_id:[0-9a-f]{24}$'
      )
    )`);
    const periodSql = window.prior
      ? pgSql`CASE WHEN c.datetime_conversion >= ${currFrom}::timestamptz THEN 'current' ELSE 'prior' END`
      : pgSql`'current'`;

    return this.executor
      .runWithStatementTimeout(String(SHARE_READ_MAX_TIME_MS), (txExec) =>
        txExec.query<{
          period: 'current' | 'prior';
          currency: string;
          commission_minor: string;
          member_cashback_minor: string;
        }>(pgSql`
          WITH priced AS (
            SELECT
              ${periodSql} AS period,
              ${CURRENCY_KEY_SQL} AS currency,
              ${CONVERSION_PAYOUT_NUMERIC_SQL} AS payout_num,
              (${payoutNewSql})::double precision AS payout_new,
              ${heldByWalletSql} AS held
            FROM ${this.conversionsTable} c
            ${conversionOfferJoinSql(this.offersTable)}
            WHERE ${scopeWhere}
          )
          SELECT
            period,
            currency,
            SUM(trunc(round((payout_num * 100.0)::numeric, 6))::bigint)::bigint AS commission_minor,
            SUM(
              CASE
                WHEN held AND payout_new IS NOT NULL AND payout_new > 0
                THEN trunc(round((payout_new * 100.0)::numeric, 6))::bigint
                ELSE 0::bigint
              END
            )::bigint AS member_cashback_minor
          FROM priced
          GROUP BY 1, 2
        `),
      )
      .then((rows) =>
        rows.map((r) => ({
          _id: { period: r.period, currency: r.currency },
          commission: Number(r.commission_minor),
          memberCashback: Number(r.member_cashback_minor),
        })),
      );
  }
}
