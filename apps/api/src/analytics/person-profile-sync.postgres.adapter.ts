import { purposeCodeAliases } from '@gogocash/analytics-schema';
import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  PersonProfileSyncPort,
  type AggregatedProfileRow,
} from './person-profile-sync.port';

const PRODUCT_ANALYTICS_ALIASES = purposeCodeAliases('product_analytics');
const APPROVED_STATUSES = ['approved', 'paid'] as const;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

type ProfilePgRow = {
  user_id: string;
  approved_conversion_count_90d: number;
  approved_cashback_90d: string | number;
  last_approved_conversion_at: string;
  lifetime_points: string | number;
  region: string | null;
  region_present: boolean;
  locale: string | null;
  locale_present: boolean;
};

/**
 * PostgreSQL adapter for {@link PersonProfileSyncPort} backed by
 * `conversions` (`0006` + `0055`), `points` (`0003` + `0055`), `users`
 * (`0005` + `0043` + `0055`), and `pdpa_consents` (`0049` + `0055`),
 * using parameterized queries via `pg-sql.ts`.
 */
export class PostgresPersonProfileSyncAdapter extends PersonProfileSyncPort {
  private readonly db: PgQueryExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly pointsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly consentsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.conversionsTable = pgTable('conversions', schema);
    this.pointsTable = pgTable('points', schema);
    this.usersTable = pgTable('users', schema);
    this.consentsTable = pgTable('pdpa_consents', schema);
  }

  async activeProfiles(since: Date): Promise<AggregatedProfileRow[]> {
    const aliases = [...PRODUCT_ANALYTICS_ALIASES];
    const approvedStatuses = [...APPROVED_STATUSES];
    const maxConvUtc = pgRaw(
      utcCol('MAX(c.datetime_conversion)', 'last_approved_conversion_at'),
    );

    const rows = await this.db.query<ProfilePgRow>(pgSql`
      WITH agg AS (
        SELECT
          c.user_id,
          COUNT(*)::int AS approved_conversion_count_90d,
          SUM(
            CASE
              WHEN (c.payout_kind IS NULL OR c.payout_kind = 'number')
                AND c.payout_raw IS NULL
                AND NOT ('payout' = ANY(COALESCE(c.stored_null_keys, '{}')))
                AND NOT ('payout' = ANY(COALESCE(c.stored_absent_keys, '{}')))
                THEN COALESCE(c.payout, 0::numeric)
              ELSE 0::numeric
            END
          ) AS approved_cashback_90d,
          ${maxConvUtc}
        FROM ${this.conversionsTable} c
        WHERE c.user_id IS NOT NULL
          AND c.user_id ~ '^[0-9a-f]{24}$'
          AND (c.user_id_kind IS NULL OR c.user_id_kind = 'objectid')
          AND c.user_id_raw IS NULL
          AND c.conversion_status = ANY(${approvedStatuses}::text[])
          AND c.conversion_status_raw IS NULL
          AND NOT ('conversion_status' = ANY(COALESCE(c.stored_null_keys, '{}')))
          AND NOT ('conversion_status' = ANY(COALESCE(c.stored_absent_keys, '{}')))
          AND (c.datetime_conversion_kind IS NULL OR c.datetime_conversion_kind = 'date')
          AND c.datetime_conversion_raw IS NULL
          AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_null_keys, '{}')))
          AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_absent_keys, '{}')))
          AND c.datetime_conversion >= ${since.toISOString()}::timestamptz
        GROUP BY c.user_id
      )
      SELECT
        agg.user_id,
        agg.approved_conversion_count_90d,
        agg.approved_cashback_90d::text AS approved_cashback_90d,
        agg.last_approved_conversion_at,
        COALESCE(pts.total_points, 0) AS lifetime_points,
        CASE
          WHEN u.id IS NOT NULL
            AND (u.country_kind IS NULL OR u.country_kind = 'string')
            AND u.country_raw IS NULL
            AND NOT ('country' = ANY(COALESCE(u.stored_null_keys, '{}')))
            THEN u.country
          ELSE NULL
        END AS region,
        (
          u.id IS NOT NULL
          AND (u.country_kind IS NULL OR u.country_kind = 'string')
          AND u.country_raw IS NULL
          AND NOT ('country' = ANY(COALESCE(u.stored_null_keys, '{}')))
          AND u.country IS NOT NULL
        ) AS region_present,
        CASE
          WHEN u.id IS NOT NULL
            AND (u.locale_kind IS NULL OR u.locale_kind = 'string')
            AND u.locale_raw IS NULL
            AND NOT ('locale' = ANY(COALESCE(u.stored_null_keys, '{}')))
            THEN u.locale
          ELSE NULL
        END AS locale,
        (
          u.id IS NOT NULL
          AND (u.locale_kind IS NULL OR u.locale_kind = 'string')
          AND u.locale_raw IS NULL
          AND NOT ('locale' = ANY(COALESCE(u.stored_null_keys, '{}')))
          AND u.locale IS NOT NULL
        ) AS locale_present
      FROM agg
      LEFT JOIN ${this.usersTable} u
        ON u.id = agg.user_id
      LEFT JOIN LATERAL (
        SELECT
          COALESCE(
            SUM(
              CASE
                WHEN p.point = 'Infinity'::double precision
                  OR p.point = '-Infinity'::double precision
                  THEN 0
                ELSE p.point
              END
            ),
            0
          ) AS total_points
        FROM ${this.pointsTable} p
        WHERE p.user_id = agg.user_id
          AND p.user_id_kind = 'objectid'
          AND p.type = 'add'
          AND p.type_raw IS NULL
          AND (p.point_kind IS NULL OR p.point_kind = 'number')
          AND p.point_raw IS NULL
      ) pts ON TRUE
      CROSS JOIN LATERAL (
        SELECT c.purposes
        FROM ${this.consentsTable} c
        WHERE c.user_id = agg.user_id
          AND COALESCE(c.extra->>'user_id_kind', 'objectid') = 'objectid'
          AND c.method IS DISTINCT FROM 'ACCOUNT_LINK'
        ORDER BY c.created_at DESC NULLS LAST, c.id DESC
        LIMIT 1
      ) lc
      WHERE (
        u.id IS NULL
        OR (
          u.disabled IS NOT TRUE
          AND u.anonymized_at IS NULL
          AND u.anonymized_at_raw IS NULL
        )
      )
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(lc.purposes) AS purpose
        WHERE (purpose->>'purposeCode') = ANY(${aliases}::text[])
          AND (purpose->'granted') = 'true'::jsonb
      )
    `);

    return rows.map((row) => {
      const out: AggregatedProfileRow = {
        _id: new Types.ObjectId(row.user_id),
        approved_conversion_count_90d: Number(
          row.approved_conversion_count_90d,
        ),
        approved_cashback_90d: Number(row.approved_cashback_90d),
        last_approved_conversion_at: new Date(row.last_approved_conversion_at),
        lifetime_points: Number(row.lifetime_points),
      };
      if (row.region_present && row.region !== null) {
        out.region = row.region;
      }
      if (row.locale_present && row.locale !== null) {
        out.locale = row.locale;
      }
      return out;
    });
  }
}
