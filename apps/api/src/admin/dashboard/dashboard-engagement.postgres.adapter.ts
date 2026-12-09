import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PURCHASE_CREDIT_ACTIONS } from 'src/point/purchase-balance-only';

import { toUtcDate, utcCol } from '../admin-pg-read.helpers';
import {
  DashboardEngagementPort,
  type CatalogueHealth,
  type ClickInsights,
  type DashboardEngagementWindow,
  type FavouriteOfferRow,
  type OfferMedia,
  type QuestBucket,
  type QuestCounts,
  type RewardCategory,
  type RewardInsights,
} from './dashboard-engagement.port';

type QuestAggRow = {
  total: number;
  live: number;
  scheduled: number;
  ended: number;
  overlapping: number;
};

type ClickSeriesRow = { _id: string; clicks: number };
type ClickSummarySqlRow = {
  clicks: number;
  unique_users: number;
  latest_click_at: string;
};
type TopClickOfferSqlRow = {
  source: string;
  offer_id: string | null;
  offer_id_kind: string | null;
  offer_id_text: string | null;
  merchant_id: string | null;
  clicks: number;
  offer_name: string | null;
};

type CatalogueHealthSqlRow = {
  total: number;
  live: number;
  disabled: number;
  missing_banner: number;
  missing_tracking_link: number;
  missing_commission: number;
  mintable_offers: number;
  missing_merchant_domains: number;
};

type SourceCountRow = { _id: string; total: number; live: number };
type CategoryCountRow = { _id: string; total: number; live: number };
type MediaSqlRow = {
  logo_desktop: string | null;
  logo_mobile: string | null;
  logo_circle: string | null;
  logo: string | null;
  banner: string | null;
  banner_mobile: string | null;
  stored_null_keys: string[] | null;
};

type TopFavouriteSqlRow = {
  offer_id: string | null;
  offer_id_kind: string | null;
  offer_id_present: boolean | null;
  favorites: number;
  offer_name: string | null;
};

type RewardSummarySqlRow = {
  events: number;
  points_issued: number;
  unique_earners: number;
};
type RewardCategorySqlRow = {
  category: RewardCategory;
  events: number;
  points_issued: number;
};
type RewardRevokedSqlRow = { events: number; points: number };

const VALID_START_DATE_SQL = pgRaw(
  `(start_date IS NOT NULL AND start_date_kind IS DISTINCT FROM 'text' AND start_date_kind IS DISTINCT FROM 'null')`,
);
const VALID_END_DATE_SQL = pgRaw(
  `(end_date IS NOT NULL AND end_date_kind IS DISTINCT FROM 'text' AND end_date_kind IS DISTINCT FROM 'null')`,
);
const VALID_CREATED_AT_SQL = pgRaw(
  `(created_at IS NOT NULL AND created_at_kind IS DISTINCT FROM 'text' AND created_at_kind IS DISTINCT FROM 'null')`,
);
const LIVE_OFFER_SQL = pgRaw(`(disabled IS DISTINCT FROM TRUE)`);
const MINTABLE_OFFER_SQL = pgRaw(
  `(disabled IS DISTINCT FROM TRUE
    AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
    AND partner_availability IS DISTINCT FROM 'unavailable'
    AND cashback_allowed IS DISTINCT FROM FALSE)`,
);

const MEDIA_KEYS = [
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'logo',
  'banner',
  'banner_mobile',
] as const;

function toBucket(n: number): QuestBucket {
  return n > 0 ? [{ n }] : [];
}

function mapMediaRow(row: MediaSqlRow): OfferMedia {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: OfferMedia = {};
  for (const key of MEDIA_KEYS) {
    const val = row[key];
    if (val !== null && val !== undefined) {
      out[key] = val;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  }
  return out;
}

function decodeOfferOrMerchantId(
  numStr: string | null,
  kind?: string | null,
  textVal?: string | null,
): unknown {
  if (kind === 'string') return textVal ?? '';
  if (kind === 'null') return null;
  if (numStr !== null && numStr !== undefined) return Number(numStr);
  return undefined;
}

/**
 * PostgreSQL adapter for {@link DashboardEngagementPort} backed by `quests`,
 * `deeplinks`, `offers`, `favorite_offers`, and `points`.
 */
@Injectable()
export class PostgresDashboardEngagementAdapter extends DashboardEngagementPort {
  private readonly executor: PgPoolExecutor;
  private readonly questsTable;
  private readonly deeplinksTable;
  private readonly offersTable;
  private readonly favOffersTable;
  private readonly pointsTable;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.questsTable = pgTable('quests', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.offersTable = pgTable('offers', schema);
    this.favOffersTable = pgTable('favorite_offers', schema);
    this.pointsTable = pgTable('points', schema);
  }

  questCounts(
    now: Date,
    window: DashboardEngagementWindow,
  ): Promise<QuestCounts[]> {
    const nowIso = now.toISOString();
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();

    return this.executor
      .query<QuestAggRow>(
        pgSql`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (
            WHERE ${VALID_START_DATE_SQL}
              AND ${VALID_END_DATE_SQL}
              AND start_date <= ${nowIso}::timestamptz
              AND end_date >= ${nowIso}::timestamptz
          )::int AS live,
          COUNT(*) FILTER (
            WHERE ${VALID_START_DATE_SQL}
              AND start_date > ${nowIso}::timestamptz
          )::int AS scheduled,
          COUNT(*) FILTER (
            WHERE ${VALID_END_DATE_SQL}
              AND end_date < ${nowIso}::timestamptz
          )::int AS ended,
          COUNT(*) FILTER (
            WHERE ${VALID_START_DATE_SQL}
              AND ${VALID_END_DATE_SQL}
              AND start_date <= ${toIso}::timestamptz
              AND end_date >= ${fromIso}::timestamptz
          )::int AS overlapping
        FROM ${this.questsTable}
      `,
      )
      .then((rows) => {
        const r = rows[0] ?? {
          total: 0,
          live: 0,
          scheduled: 0,
          ended: 0,
          overlapping: 0,
        };
        return [
          {
            total: toBucket(r.total),
            live: toBucket(r.live),
            scheduled: toBucket(r.scheduled),
            ended: toBucket(r.ended),
            overlapping: toBucket(r.overlapping),
          },
        ];
      });
  }

  clickInsights(window: DashboardEngagementWindow): Promise<ClickInsights[]> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();

    return Promise.all([
      this.executor.query<ClickSeriesRow>(pgSql`
        SELECT
          to_char(dt AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') COLLATE "C" AS _id,
          COUNT(*)::int AS clicks
        FROM ${this.deeplinksTable} d
        CROSS JOIN LATERAL unnest(d.click_date) AS dt
        WHERE d.click_date_kind = 'array'
          AND dt >= ${fromIso}::timestamptz
          AND dt <= ${toIso}::timestamptz
        GROUP BY 1
        ORDER BY _id ASC
      `),
      this.executor.query<ClickSummarySqlRow>(pgSql`
        SELECT
          COUNT(*)::int AS clicks,
          COUNT(DISTINCT (
            CASE
              WHEN d.user_id_kind = 'null' THEN '__null__'
              WHEN d.user_id IS NOT NULL THEN COALESCE(d.user_id_kind, 'objectid') || ':' || d.user_id
              ELSE NULL
            END
          ))::int AS unique_users,
          ${pgRaw(utcCol('MAX(dt)', 'latest_click_at'))}
        FROM ${this.deeplinksTable} d
        CROSS JOIN LATERAL unnest(d.click_date) AS dt
        WHERE d.click_date_kind = 'array'
          AND dt >= ${fromIso}::timestamptz
          AND dt <= ${toIso}::timestamptz
        HAVING COUNT(*) > 0
      `),
      this.executor.query<TopClickOfferSqlRow>(pgSql`
        WITH grouped AS (
          SELECT
            CASE
              WHEN d.source_kind = 'string' AND d.source IS NOT NULL THEN lower(d.source)
              ELSE 'involve'
            END AS source,
            d.offer_id,
            d.offer_id_kind,
            d.offer_id_text,
            d.merchant_id,
            COUNT(*)::int AS clicks
          FROM ${this.deeplinksTable} d
          CROSS JOIN LATERAL unnest(d.click_date) AS dt
          WHERE d.click_date_kind = 'array'
            AND dt >= ${fromIso}::timestamptz
            AND dt <= ${toIso}::timestamptz
          GROUP BY 1, 2, 3, 4, 5
          ORDER BY clicks DESC, d.offer_id ASC NULLS FIRST
          LIMIT 8
        )
        SELECT
          g.source,
          g.offer_id::text AS offer_id,
          g.offer_id_kind,
          g.offer_id_text,
          g.merchant_id::text AS merchant_id,
          g.clicks,
          (
            SELECT COALESCE(o.offer_name_display, o.offer_name)
            FROM ${this.offersTable} o
            WHERE (CASE WHEN o.source_kind = 'null' OR o.source IS NULL THEN 'involve' ELSE lower(o.source) END) = g.source
              AND g.offer_id_kind IS DISTINCT FROM 'string'
              AND g.offer_id IS NOT NULL
              AND o.offer_id_kind IS DISTINCT FROM 'string'
              AND o.offer_id = g.offer_id
            ORDER BY o.id COLLATE "C" ASC
            LIMIT 1
          ) AS offer_name
        FROM grouped g
        ORDER BY g.clicks DESC, g.offer_id ASC NULLS FIRST
      `),
    ]).then(([timeSeries, summaryRows, topRows]) => [
      {
        timeSeries,
        summary: summaryRows.map((s) => ({
          clicks: s.clicks,
          uniqueUsers: s.unique_users,
          latestClickAt: toUtcDate(s.latest_click_at, 'click.latestClickAt'),
        })),
        topOffers: topRows.map((r) => {
          const idObj: {
            source: string;
            offerId?: unknown;
            merchantId?: unknown;
          } = {
            source: r.source,
          };
          const oid = decodeOfferOrMerchantId(
            r.offer_id,
            r.offer_id_kind,
            r.offer_id_text,
          );
          if (oid !== undefined) idObj.offerId = oid;
          const mid = decodeOfferOrMerchantId(r.merchant_id);
          if (mid !== undefined) idObj.merchantId = mid;
          return {
            _id: idObj,
            clicks: r.clicks,
            offerName: r.offer_name ?? 'Unknown offer',
          };
        }),
      },
    ]);
  }

  catalogueHealth(): Promise<CatalogueHealth[]> {
    return Promise.all([
      this.executor.query<CatalogueHealthSqlRow>(pgSql`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE ${LIVE_OFFER_SQL})::int AS live,
          COUNT(*) FILTER (WHERE disabled IS TRUE)::int AS disabled,
          COUNT(*) FILTER (
            WHERE ${LIVE_OFFER_SQL} AND (banner IS NULL OR char_length(banner) = 0)
          )::int AS missing_banner,
          COUNT(*) FILTER (
            WHERE ${LIVE_OFFER_SQL} AND (tracking_link IS NULL OR char_length(tracking_link) = 0)
          )::int AS missing_tracking_link,
          COUNT(*) FILTER (
            WHERE ${LIVE_OFFER_SQL}
              AND (
                commission_store IS NULL
                OR commission_store_kind IN ('text', 'string', 'null')
              )
          )::int AS missing_commission,
          COUNT(*) FILTER (WHERE ${MINTABLE_OFFER_SQL})::int AS mintable_offers,
          COUNT(*) FILTER (
            WHERE ${MINTABLE_OFFER_SQL}
              AND NOT EXISTS (
                SELECT 1
                FROM unnest(COALESCE(merchant_domains, '{}'::text[])) AS dom
                WHERE btrim(dom) <> ''
              )
          )::int AS missing_merchant_domains
        FROM ${this.offersTable}
        HAVING COUNT(*) > 0
      `),
      this.executor.query<SourceCountRow>(pgSql`
        SELECT
          (CASE
            WHEN source_kind = 'null' OR source IS NULL THEN 'involve'
            ELSE lower(source)
          END) COLLATE "C" AS _id,
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE ${LIVE_OFFER_SQL})::int AS live
        FROM ${this.offersTable}
        GROUP BY 1
        ORDER BY live DESC, _id ASC
      `),
      this.executor.query<CategoryCountRow>(pgSql`
        SELECT
          COALESCE(categories, 'Uncategorized') COLLATE "C" AS _id,
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE ${LIVE_OFFER_SQL})::int AS live
        FROM ${this.offersTable}
        GROUP BY 1
        ORDER BY live DESC, _id ASC
        LIMIT 8
      `),
      this.executor.query<MediaSqlRow>(pgSql`
        SELECT
          logo_desktop,
          logo_mobile,
          logo_circle,
          logo,
          banner,
          banner_mobile,
          stored_null_keys
        FROM ${this.offersTable}
        WHERE ${LIVE_OFFER_SQL}
      `),
    ]).then(([healthRows, sources, categories, mediaRows]) => [
      {
        health: healthRows.map((h) => ({
          _id: null,
          total: h.total,
          live: h.live,
          disabled: h.disabled,
          missingBanner: h.missing_banner,
          missingTrackingLink: h.missing_tracking_link,
          missingCommission: h.missing_commission,
          mintableOffers: h.mintable_offers,
          missingMerchantDomains: h.missing_merchant_domains,
        })),
        sources,
        categories,
        media: mediaRows.map(mapMediaRow),
      },
    ]);
  }

  topFavourites(
    window: DashboardEngagementWindow,
  ): Promise<FavouriteOfferRow[]> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();

    return this.executor
      .query<TopFavouriteSqlRow>(
        pgSql`
        WITH grouped AS (
          SELECT
            (CASE
              WHEN f.offer_id_present IS FALSE OR f.offer_id_kind = 'null' OR f.offer_id IS NULL THEN NULL
              ELSE f.offer_id
            END) COLLATE "C" AS offer_id,
            (CASE
              WHEN f.offer_id_present IS FALSE OR f.offer_id_kind = 'null' OR f.offer_id IS NULL THEN 'null'
              ELSE COALESCE(f.offer_id_kind, 'objectid')
            END) COLLATE "C" AS offer_id_kind,
            bool_and(COALESCE(f.offer_id_present, TRUE)) AS offer_id_present,
            COUNT(*)::int AS favorites
          FROM ${this.favOffersTable} f
          WHERE ${VALID_CREATED_AT_SQL}
            AND f.created_at >= ${fromIso}::timestamptz
            AND f.created_at <= ${toIso}::timestamptz
          GROUP BY 1, 2
          ORDER BY favorites DESC, offer_id ASC NULLS FIRST, offer_id_kind ASC
          LIMIT 8
        )
        SELECT
          g.offer_id,
          g.offer_id_kind,
          g.offer_id_present,
          g.favorites,
          CASE
            WHEN g.offer_id_kind = 'objectid' AND g.offer_id IS NOT NULL THEN COALESCE(o.offer_name_display, o.offer_name)
            ELSE NULL
          END AS offer_name
        FROM grouped g
        LEFT JOIN ${this.offersTable} o
          ON g.offer_id_kind = 'objectid'
         AND o.id = g.offer_id
        ORDER BY g.favorites DESC, g.offer_id ASC NULLS FIRST, g.offer_id_kind ASC
      `,
      )
      .then((rows) =>
        rows.map((r) => ({
          offerId:
            r.offer_id_present === false || r.offer_id_kind === 'null'
              ? null
              : r.offer_id,
          favorites: r.favorites,
          offerName: r.offer_name ?? 'Unknown offer',
        })),
      );
  }

  rewardInsights(window: DashboardEngagementWindow): Promise<RewardInsights[]> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();
    const purchaseActions = [...PURCHASE_CREDIT_ACTIONS];

    const pointExpr = pgRaw(`(
      CASE
        WHEN point_kind IS NULL OR point_kind IN ('number', 'int', 'long', 'double', 'decimal') THEN point
        WHEN point_kind = 'boolean' THEN CASE WHEN point_raw = 'true'::jsonb THEN 1::double precision ELSE 0::double precision END
        WHEN point_kind = 'string' AND (point_raw #>> '{}') ~ '^\\s*[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?\\s*$'
          THEN btrim(point_raw #>> '{}')::double precision
        WHEN point_kind = 'date'
          THEN (EXTRACT(EPOCH FROM (point_raw #>> '{}')::timestamptz) * 1000.0)::double precision
        ELSE 0::double precision
      END
    )`);

    const typeIsAdd = pgSql`type = 'add' AND type_raw IS NULL`;
    const typeIsRemove = pgSql`type = 'remove' AND type_raw IS NULL`;

    return Promise.all([
      this.executor.query<RewardSummarySqlRow>(pgSql`
        SELECT
          COUNT(*)::int AS events,
          SUM(${pointExpr})::double precision AS points_issued,
          COUNT(DISTINCT (
            CASE
              WHEN 'user_id' = ANY(COALESCE(stored_null_keys, '{}'::text[])) THEN '__null__'
              WHEN user_id_kind = 'objectid' THEN 'objectid:' || user_id
              WHEN user_id_kind = 'string' THEN 'string:' || user_id
              ELSE COALESCE(user_id_kind, '') || ':' || COALESCE(user_id, '')
            END
          ))::int AS unique_earners
        FROM ${this.pointsTable}
        WHERE ${VALID_CREATED_AT_SQL}
          AND created_at >= ${fromIso}::timestamptz
          AND created_at <= ${toIso}::timestamptz
          AND ${typeIsAdd}
        HAVING COUNT(*) > 0
      `),
      this.executor.query<RewardCategorySqlRow>(pgSql`
        SELECT
          (CASE
            WHEN action = ANY(${purchaseActions}::text[]) THEN 'purchase'
            WHEN action LIKE 'reward\\_quest\\_social:%' ESCAPE '\\' THEN 'social'
            ELSE 'other'
          END) COLLATE "C" AS category,
          COUNT(*)::int AS events,
          SUM(${pointExpr})::double precision AS points_issued
        FROM ${this.pointsTable}
        WHERE ${VALID_CREATED_AT_SQL}
          AND created_at >= ${fromIso}::timestamptz
          AND created_at <= ${toIso}::timestamptz
          AND ${typeIsAdd}
        GROUP BY 1
        ORDER BY events DESC, category ASC
      `),
      this.executor.query<RewardRevokedSqlRow>(pgSql`
        SELECT
          COUNT(*)::int AS events,
          SUM(${pointExpr})::double precision AS points
        FROM ${this.pointsTable}
        WHERE ${VALID_CREATED_AT_SQL}
          AND created_at >= ${fromIso}::timestamptz
          AND created_at <= ${toIso}::timestamptz
          AND ${typeIsRemove}
        HAVING COUNT(*) > 0
      `),
    ]).then(([summaryRows, categoryRows, revokedRows]) => [
      {
        summary: summaryRows.map((s) => ({
          events: s.events,
          pointsIssued: s.points_issued,
          uniqueEarners: s.unique_earners,
        })),
        byCategory: categoryRows.map((c) => ({
          _id: c.category,
          events: c.events,
          pointsIssued: c.points_issued,
        })),
        revoked: revokedRows.map((r) => ({
          _id: null,
          events: r.events,
          points: r.points,
        })),
      },
    ]);
  }
}
