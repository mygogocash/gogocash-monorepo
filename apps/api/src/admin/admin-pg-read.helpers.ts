import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { isCashbackLockEnabled } from 'src/withdraw/cashback-lock';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';
import { upsizeMaxCapEnforceFromEnv } from 'src/withdraw/upsize-max-cap';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { DEFAULT_MARKET } from 'src/utils/market';

import { isHqCountrySet, type AdminCountrySet } from './scope/admin-geo-scope';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

export function utcCol(col: string, alias = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

export function toUtcDate(value: unknown, label: string): Date {
  if (value instanceof Date) return value;
  if (typeof value !== 'string') {
    throw new Error(`Invalid UTC timestamp for ${label}: ${String(value)}`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp for ${label}: ${value}`);
  }
  return parsed;
}

export function requireObjectIdHex(value: unknown, label = 'id'): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  throw Object.assign(
    new Error(`Invalid ObjectId hex for ${label}: ${String(value)}`),
    { name: 'BSONError' },
  );
}

/**
 * PostgreSQL equivalent of `marketScopeFilter(countrySet)` from
 * `admin-geo-scope.ts`:
 * - `'all'` -> `null` (no clause)
 * - `[]` -> `FALSE` (fail-closed)
 * - list with `'TH'` -> `(col = ANY(codes) OR col IS NULL)`
 * - list without `'TH'` -> `col = ANY(codes)`
 */
export function marketScopeSql(
  countrySet: AdminCountrySet,
  column = 'market',
): PgSqlFragment | null {
  if (isHqCountrySet(countrySet)) return null;
  const codes = [...countrySet];
  if (codes.length === 0) return pgSql`FALSE`;
  const colRef = pgRaw(column);
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(${colRef} = ANY(${codes}::text[]) OR ${colRef} IS NULL)`;
  }
  return pgSql`${colRef} = ANY(${codes}::text[])`;
}

/**
 * Decodes a nullable timestamp stored alongside `_kind` / `_raw` markers.
 */
export function decodeStampedOrMarkerDate(
  utcText: string | null,
  kind: string | null,
  raw: unknown,
  label: string,
): unknown {
  if (kind === 'null') return null;
  if (kind === 'text' || kind === 'string') return raw;
  if (kind === 'number') return raw;
  if (utcText !== null) return toUtcDate(utcText, label);
  return undefined;
}

const VALID_UPSIZE_BOUND_SQL = (
  dateCol: string,
  timeCol: string,
  fallback: string,
) =>
  pgRaw(`(
    CASE
      WHEN btrim(COALESCE(${dateCol}, '')) ~ '^\\d{4}-\\d{2}-\\d{2}$'
       AND COALESCE(NULLIF(btrim(${timeCol}), ''), '${fallback}') ~ '^(\\d{1,2}):(\\d{2})(?::(\\d{2}))?$'
       AND (split_part(btrim(${dateCol}), '-', 2)::int BETWEEN 1 AND 12)
       AND (split_part(btrim(${dateCol}), '-', 3)::int BETWEEN 1 AND (
         CASE
           WHEN split_part(btrim(${dateCol}), '-', 2)::int IN (4, 6, 9, 11) THEN 30
           WHEN split_part(btrim(${dateCol}), '-', 2)::int = 2 THEN
             CASE
               WHEN (split_part(btrim(${dateCol}), '-', 1)::int % 400 = 0
                 OR (split_part(btrim(${dateCol}), '-', 1)::int % 4 = 0
                   AND split_part(btrim(${dateCol}), '-', 1)::int % 100 <> 0))
               THEN 29 ELSE 28
             END
           ELSE 31
         END
       ))
       AND (split_part(COALESCE(NULLIF(btrim(${timeCol}), ''), '${fallback}'), ':', 1)::int BETWEEN 0 AND 23)
       AND (split_part(COALESCE(NULLIF(btrim(${timeCol}), ''), '${fallback}'), ':', 2)::int BETWEEN 0 AND 59)
       AND (COALESCE(NULLIF(split_part(COALESCE(NULLIF(btrim(${timeCol}), ''), '${fallback}'), ':', 3), ''), '0')::int BETWEEN 0 AND 59)
      THEN (
        btrim(${dateCol}) || ' ' ||
        lpad(split_part(COALESCE(NULLIF(btrim(${timeCol}), ''), '${fallback}'), ':', 1), 2, '0') || ':' ||
        split_part(COALESCE(NULLIF(btrim(${timeCol}), ''), '${fallback}'), ':', 2) || ':' ||
        COALESCE(NULLIF(split_part(COALESCE(NULLIF(btrim(${timeCol}), ''), '${fallback}'), ':', 3), ''), '00') ||
        '+07:00'
      )::timestamptz
      ELSE NULL
    END
  )`);

/**
 * Shared SQL expression matching `numericMongoField` on `conversions.payout`.
 */
export const CONVERSION_PAYOUT_NUMERIC_SQL: PgRawSql = pgRaw(`(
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

export function conversionOfferJoinSql(offersTable: PgRawSql): PgSqlFragment {
  return pgSql`LEFT JOIN LATERAL (
    SELECT
      o.max_cap,
      o.max_cap_kind,
      o.stored_null_keys,
      o.upsize_max_cap,
      o.upsize_max_cap_kind,
      o.upsize_start_date,
      o.upsize_end_date,
      o.upsize_start_time,
      o.upsize_end_time
    FROM ${offersTable} o
    WHERE COALESCE(o.source, 'involve') = COALESCE(c.catalog_offer_source, COALESCE(c.source, 'involve'))
      AND o.offer_id = COALESCE(c.catalog_offer_id, c.offer_id)
    ORDER BY o.seq ASC NULLS LAST, o.id COLLATE "C" ASC
    LIMIT 1
  ) o ON TRUE`;
}

/**
 * PostgreSQL twin of `buildConversionPayoutStages` (`src/withdraw/conversion-payout-stages.ts`),
 * computing `payoutNew` as a `double precision` (or `NULL` when a manual order lacks
 * `catalog_max_cap` and fails closed). Assumes conversion alias `c` and offer alias `o`.
 */
export function buildPgConversionPayoutNewSql(args: {
  feeSystemPercent: number;
  feeMaxCap: number;
  maxCapEnforceFrom?: Date;
  upsizeEnforceFrom?: Date | null;
  cashbackLockEnabled?: boolean;
  now?: Date;
  coercePayoutNumeric?: boolean;
}): PgSqlFragment {
  const safeFeeSystem = Number.isFinite(args.feeSystemPercent)
    ? args.feeSystemPercent
    : Number.NaN;
  const feeCapFinite = Number.isFinite(args.feeMaxCap);
  const safeGlobalCap = feeCapFinite ? args.feeMaxCap : null;
  const offCap = feeCapFinite ? args.feeMaxCap : 0;
  const maxCapEnforceFromIso = (
    args.maxCapEnforceFrom ??
    resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM)
  ).toISOString();
  const upsizeEnforceFrom =
    'upsizeEnforceFrom' in args
      ? (args.upsizeEnforceFrom ?? null)
      : upsizeMaxCapEnforceFromEnv();
  const upsizeEnforceFromIso = upsizeEnforceFrom
    ? upsizeEnforceFrom.toISOString()
    : null;
  const lockEnabled = args.cashbackLockEnabled ?? isCashbackLockEnabled();
  const nowIso = (args.now ?? new Date()).toISOString();

  const payoutValSql = args.coercePayoutNumeric
    ? CONVERSION_PAYOUT_NUMERIC_SQL
    : pgRaw(`(c.payout::double precision)`);

  const dtValidSql = pgRaw(`(
    CASE
      WHEN c.datetime_conversion IS NOT NULL
        AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
        AND NOT ('datetime_conversion' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
        AND (c.datetime_conversion_kind IS NULL OR c.datetime_conversion_kind = 'date')
        AND c.datetime_conversion_raw IS NULL
      THEN c.datetime_conversion
      WHEN c.datetime_conversion_kind IN ('string', 'text')
        AND (c.datetime_conversion_raw #>> '{}') ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}'
      THEN (c.datetime_conversion_raw #>> '{}')::timestamptz
      ELSE NULL
    END
  )`);

  const createdValidSql = pgRaw(`(
    CASE
      WHEN c.created_at IS NOT NULL
        AND NOT ('created_at' = ANY(COALESCE(c.stored_absent_keys, '{}'::text[])))
        AND NOT ('created_at' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
        AND (c.created_at_kind IS NULL OR c.created_at_kind = 'date')
        AND c.created_at_raw IS NULL
      THEN c.created_at
      ELSE NULL
    END
  )`);

  const baseCapSql = pgSql`(
    CASE
      WHEN o.max_cap IS NOT NULL
        AND NOT ('max_cap' = ANY(COALESCE(o.stored_null_keys, '{}'::text[])))
        AND (o.max_cap_kind IS NULL OR o.max_cap_kind IN ('number', 'int', 'long', 'double', 'decimal'))
      THEN CASE WHEN o.max_cap::double precision > 0 THEN o.max_cap::double precision ELSE ${offCap}::double precision END
      ELSE ${safeGlobalCap}::double precision
    END
  )`;

  const upsizeStartSql = VALID_UPSIZE_BOUND_SQL(
    'o.upsize_start_date',
    'o.upsize_start_time',
    '00:00:00',
  );
  const upsizeEndSql = VALID_UPSIZE_BOUND_SQL(
    'o.upsize_end_date',
    'o.upsize_end_time',
    '23:59:59',
  );

  const liveUpsizeCapSql =
    upsizeEnforceFromIso === null
      ? pgSql`NULL::double precision`
      : pgSql`(
          CASE
            WHEN o.upsize_max_cap IS NOT NULL
              AND NOT ('upsize_max_cap' = ANY(COALESCE(o.stored_null_keys, '{}'::text[])))
              AND (o.upsize_max_cap_kind IS NULL OR o.upsize_max_cap_kind IN ('number', 'int', 'long', 'double', 'decimal'))
              AND o.upsize_max_cap::double precision > 0
              AND ${dtValidSql} IS NOT NULL
              AND ${dtValidSql} >= ${upsizeEnforceFromIso}::timestamptz
              AND (${upsizeStartSql} IS NULL OR ${dtValidSql} >= ${upsizeStartSql})
              AND (${upsizeEndSql} IS NULL OR ${dtValidSql} <= ${upsizeEndSql})
            THEN o.upsize_max_cap::double precision
            ELSE NULL::double precision
          END
        )`;

  const resolvedMaxCapSql = pgSql`(
    CASE
      WHEN c.catalog_offer_source = 'manual' OR c.attribution_source = 'shop_detail_manual'
      THEN
        CASE
          WHEN c.catalog_max_cap IS NOT NULL AND NOT ('catalog_max_cap' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
          THEN CASE WHEN c.catalog_max_cap::double precision > 0 THEN c.catalog_max_cap::double precision ELSE ${offCap}::double precision END
          ELSE NULL::double precision
        END
      WHEN ${upsizeEnforceFromIso !== null}
      THEN
        COALESCE(
          CASE
            WHEN c.upsize_window_matched IS TRUE THEN
              CASE WHEN c.upsize_max_cap_snapshot IS NOT NULL AND c.upsize_max_cap_snapshot::double precision > 0
                THEN c.upsize_max_cap_snapshot::double precision ELSE NULL::double precision END
            WHEN c.upsize_window_matched IS FALSE THEN NULL::double precision
            ELSE ${liveUpsizeCapSql}
          END,
          ${baseCapSql}
        )
      ELSE ${baseCapSql}
    END
  )`;

  const savedTermsPayoutSql = pgSql`(
    (trunc(round(((
      CASE
        WHEN c.terms_max_cap IS NOT NULL AND NOT ('terms_max_cap' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
        THEN LEAST(
          (${payoutValSql} - (${payoutValSql} * c.terms_fee_percent::double precision) / 100.0),
          CASE WHEN c.terms_max_cap::double precision > 0 THEN c.terms_max_cap::double precision ELSE ${offCap}::double precision END
        )
        ELSE (${payoutValSql} - (${payoutValSql} * c.terms_fee_percent::double precision) / 100.0)
      END
    )::double precision * 100.0)::numeric, 6)))::double precision / 100.0
  )`;

  const livePayoutSql = pgSql`(
    CASE
      WHEN COALESCE(${dtValidSql}, ${createdValidSql}, ${nowIso}::timestamptz) < ${maxCapEnforceFromIso}::timestamptz
      THEN (${payoutValSql} - (${payoutValSql} * ${Number.isFinite(safeFeeSystem) ? safeFeeSystem : 0}::double precision) / 100.0)
      WHEN ${resolvedMaxCapSql} IS NULL
      THEN NULL::double precision
      WHEN (${payoutValSql} - (${payoutValSql} * ${Number.isFinite(safeFeeSystem) ? safeFeeSystem : 0}::double precision) / 100.0) > ${resolvedMaxCapSql}
      THEN ${resolvedMaxCapSql}
      ELSE (${payoutValSql} - (${payoutValSql} * ${Number.isFinite(safeFeeSystem) ? safeFeeSystem : 0}::double precision) / 100.0)
    END
  )`;

  const purchasePayoutSql = pgSql`(
    CASE
      WHEN c.terms_fee_percent IS NOT NULL AND NOT ('terms_fee_percent' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
      THEN ${savedTermsPayoutSql}
      ELSE ${livePayoutSql}
    END
  )`;

  return pgSql`(
    CASE
      WHEN c.quest_synthetic_reward IS TRUE
        OR c.offer_name IN (${QUEST_REWARD_OFFER_NAME}, ${REFERRAL_BONUS_OFFER_NAME})
      THEN ${payoutValSql}
      WHEN ${lockEnabled}
        AND c.locked_cashback IS NOT NULL
        AND NOT ('locked_cashback' = ANY(COALESCE(c.stored_null_keys, '{}'::text[])))
        AND (c.locked_cashback_kind IS NULL OR c.locked_cashback_kind IN ('number', 'int', 'long', 'double', 'decimal'))
        AND c.locked_cashback::double precision >= 0
      THEN c.locked_cashback::double precision
      ELSE ${purchasePayoutSql}
    END
  )`;
}
