import { pgSql, type PgSqlFragment } from 'src/data-access/postgres/pg-sql';
import type { CachedDestinationRow } from './involve-read.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

export const UTC_TIMESTAMP_FORMAT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** SQL expression formatting a `timestamptz` column as an ISO-8601 UTC string. */
export function utcCol(col: string, alias = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_TIMESTAMP_FORMAT}) AS ${alias}`;
}

/** SQL expression formatting a `timestamptz[]` array column in UTC preserving element order. */
export function utcArrayCol(col: string, alias = col): string {
  return `CASE WHEN ${col} IS NULL THEN NULL ELSE ARRAY(SELECT to_char(t AT TIME ZONE 'UTC', ${UTC_TIMESTAMP_FORMAT}) FROM unnest(${col}) WITH ORDINALITY AS u(t, ord) ORDER BY ord) END AS ${alias}`;
}

/** Normalizes a 24-hex ObjectId string or throws before issuing a store query. */
export function assertObjectIdHex(value: string, fieldName = 'id'): string {
  if (typeof value !== 'string' || !OBJECT_ID_HEX.test(value)) {
    throw new Error(`Invalid ObjectId for ${fieldName}: ${String(value)}`);
  }
  return value.toLowerCase();
}

export type DeeplinkSqlRow = {
  id: string;
  offer_id: string | number | null;
  offer_id_text: string | null;
  offer_id_kind: string | null;
  merchant_id: string | number | null;
  user_id: string | null;
  user_id_kind: string | null;
  deeplink: string | null;
  click_date: string[] | null;
  click_date_kind: string | null;
  click_date_scalar: string | null;
  source: string | null;
  source_kind: string | null;
  source_number: number | null;
  destination_url: string | null;
  destination_url_kind: string | null;
  destination_hash: string | null;
  destination_hash_kind: string | null;
  destination_hash_number: number | null;
  created_at: string | null;
  updated_at: string | null;
  share: unknown;
  extra: unknown;
  version: number | null;
};

export const DEEPLINK_SELECT_SQL = [
  'id',
  'offer_id',
  'offer_id_text',
  'offer_id_kind',
  'merchant_id',
  'user_id',
  'user_id_kind',
  'deeplink',
  utcArrayCol('click_date'),
  'click_date_kind',
  'click_date_scalar',
  'source',
  'source_kind',
  'source_number',
  'destination_url',
  'destination_url_kind',
  'destination_hash',
  'destination_hash_kind',
  'destination_hash_number',
  utcCol('created_at'),
  utcCol('updated_at'),
  'share',
  'extra',
  'version',
].join(', ');

export function parseIsoDateOrNull(value: unknown): Date | null {
  if (value instanceof Date) return new Date(value.getTime());
  if (typeof value === 'string' && value.length > 0) {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  return null;
}

/**
 * Projects a `deeplinks` row to the exact shape returned by Mongoose
 * `toObject()` / `cachedDestinationRow`: schema defaults (`click_date: []`,
 * `source: 'involve'`), `ObjectId` ids as 24-hex strings, `Date` instances,
 * and preserved `extra` keys in deterministic field order.
 */
export function mapDeeplinkSqlRowToCachedDestination(
  row: DeeplinkSqlRow,
): CachedDestinationRow {
  const out: Record<string, unknown> = {};

  if (row.offer_id_kind === 'number' && row.offer_id !== null) {
    out.offer_id = Number(row.offer_id);
  } else if (row.offer_id_kind === 'string' && row.offer_id_text !== null) {
    out.offer_id = row.offer_id_text;
  } else if (row.offer_id_kind === 'null') {
    out.offer_id = null;
  } else if (row.offer_id !== null) {
    out.offer_id = Number(row.offer_id);
  }

  if (row.merchant_id !== null) {
    out.merchant_id = Number(row.merchant_id);
  }

  if (row.user_id_kind === 'objectid' || row.user_id_kind === 'string') {
    out.user_id = row.user_id;
  } else if (row.user_id_kind === 'null') {
    out.user_id = null;
  } else if (row.user_id !== null) {
    out.user_id = row.user_id;
  }

  if (row.deeplink !== null) {
    out.deeplink = row.deeplink;
  }

  if (row.click_date_kind === 'array' && Array.isArray(row.click_date)) {
    out.click_date = row.click_date
      .map((ts) => parseIsoDateOrNull(ts))
      .filter((d): d is Date => d !== null);
  } else if (row.click_date_kind === 'null') {
    out.click_date = null;
  } else if (
    (row.click_date_kind === 'date' || row.click_date_kind === 'text') &&
    row.click_date_scalar !== null
  ) {
    out.click_date =
      row.click_date_kind === 'date'
        ? parseIsoDateOrNull(row.click_date_scalar)
        : row.click_date_scalar;
  } else {
    // Mongoose schema default for Deeplink.click_date is `[]` when absent.
    out.click_date = [];
  }

  if (row.source_kind === 'string' && row.source !== null) {
    out.source = row.source;
  } else if (row.source_kind === 'number' && row.source_number !== null) {
    out.source = row.source_number;
  } else if (row.source_kind === 'null') {
    out.source = null;
  } else if (row.source !== null) {
    out.source = row.source;
  } else {
    // Mongoose schema default for Deeplink.source is `'involve'` when absent.
    out.source = 'involve';
  }

  if (row.destination_url_kind === 'string' && row.destination_url !== null) {
    out.destination_url = row.destination_url;
  } else if (row.destination_url_kind === 'null') {
    out.destination_url = null;
  } else if (row.destination_url !== null) {
    out.destination_url = row.destination_url;
  }

  if (row.destination_hash_kind === 'string' && row.destination_hash !== null) {
    out.destination_hash = row.destination_hash;
  } else if (
    row.destination_hash_kind === 'number' &&
    row.destination_hash_number !== null
  ) {
    out.destination_hash = row.destination_hash_number;
  } else if (row.destination_hash_kind === 'null') {
    out.destination_hash = null;
  } else if (row.destination_hash !== null) {
    out.destination_hash = row.destination_hash;
  }

  if (row.share !== null && row.share !== undefined) {
    out.share = row.share;
  }

  out._id = row.id;

  const createdAt = parseIsoDateOrNull(row.created_at);
  if (createdAt !== null) {
    out.createdAt = createdAt;
  }
  const updatedAt = parseIsoDateOrNull(row.updated_at);
  if (updatedAt !== null) {
    out.updatedAt = updatedAt;
  }
  if (row.version !== null) {
    out.__v = row.version;
  }

  if (
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
  ) {
    for (const [key, value] of Object.entries(
      row.extra as Record<string, unknown>,
    )) {
      if (!(key in out)) {
        out[key] = value;
      }
    }
  }

  return out as CachedDestinationRow;
}

/**
 * Computes `stored_null_keys` update SQL on `offers`, removing keys that were
 * written non-null (plus `updatedAt` / `updated_at`) and adding keys written
 * explicitly as `null`.
 */
export function offerStoredNullKeysExpr(
  clearKeys: readonly string[],
  setNullKeys: readonly string[] = [],
): PgSqlFragment {
  const removeList = [...new Set([...clearKeys, 'updatedAt', 'updated_at'])];
  let expr = pgSql`ARRAY(
    SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k
    WHERE k <> ALL(${removeList}::text[])
  )`;
  for (const key of setNullKeys) {
    expr = pgSql`CASE WHEN ${key} = ANY(${expr}) THEN ${expr} ELSE array_append(${expr}, ${key}) END`;
  }
  return pgSql`NULLIF(${expr}, ARRAY[]::text[])`;
}

/**
 * Strips updated fields (plus `updatedAt` / `updated_at`) from internal PG
 * compatibility bags in `offers.extra` (`_pg_raw_overrides`,
 * `_pg_null_fields`, `_pg_source_is_null`) while preserving real extra keys.
 */
export function offerExtraCleanupExpr(
  stripKeys: readonly string[],
  clearSourceNullFlag: boolean,
): PgSqlFragment {
  const keys = [...new Set([...stripKeys, 'updatedAt', 'updated_at'])];
  const baseExpr = clearSourceNullFlag
    ? pgSql`(extra - '_pg_source_is_null')`
    : pgSql`extra`;
  return pgSql`CASE
    WHEN extra IS NULL THEN NULL
    ELSE NULLIF(
      (
        WITH base AS (SELECT ${baseExpr} AS e),
        step1 AS (
          SELECT CASE
            WHEN jsonb_typeof(e -> '_pg_raw_overrides') = 'object' THEN
              CASE
                WHEN (e -> '_pg_raw_overrides') - ${keys}::text[] = '{}'::jsonb
                  THEN e - '_pg_raw_overrides'
                ELSE jsonb_set(e, '{_pg_raw_overrides}', (e -> '_pg_raw_overrides') - ${keys}::text[], false)
              END
            ELSE e
          END AS e
          FROM base
        ),
        step2 AS (
          SELECT CASE
            WHEN jsonb_typeof(e -> '_pg_null_fields') = 'array' THEN
              CASE
                WHEN COALESCE(
                  (SELECT jsonb_agg(v) FROM jsonb_array_elements_text(e -> '_pg_null_fields') AS v WHERE v <> ALL(${keys}::text[])),
                  '[]'::jsonb
                ) = '[]'::jsonb
                  THEN e - '_pg_null_fields'
                ELSE jsonb_set(
                  e,
                  '{_pg_null_fields}',
                  (SELECT jsonb_agg(v) FROM jsonb_array_elements_text(e -> '_pg_null_fields') AS v WHERE v <> ALL(${keys}::text[])),
                  false
                )
              END
            WHEN jsonb_typeof(e -> '_pg_null_fields') = 'object' THEN
              CASE
                WHEN (e -> '_pg_null_fields') - ${keys}::text[] = '{}'::jsonb
                  THEN e - '_pg_null_fields'
                ELSE jsonb_set(e, '{_pg_null_fields}', (e -> '_pg_null_fields') - ${keys}::text[], false)
              END
            ELSE e
          END AS e
          FROM step1
        )
        SELECT e FROM step2
      ),
      '{}'::jsonb
    )
  END`;
}
