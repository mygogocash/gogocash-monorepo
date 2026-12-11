import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const HEX_24 = /^[0-9a-f]{24}$/i;
const SAFE_SQL_IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * Formats a `timestamptz` column in UTC ISO-8601 text to prevent session or
 * process timezone drift (`to_char(<col> AT TIME ZONE 'UTC', ...) AS <alias>`).
 */
export function utcColSql(col: string, alias: string = col): string {
  const cleanAlias = alias.includes('.') ? alias.split('.').pop()! : alias;
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${cleanAlias}`;
}

/** Parses a UTC ISO-8601 string selected via `utcColSql` (or returns `undefined`). */
export function fromUtcIso(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp: ${String(value)}`);
  }
  return parsed;
}

/** Builds a Mongoose-compatible `CastError` instance for PG adapter parity. */
export function castError(
  kind: 'Number' | 'ObjectId' | 'Boolean' | 'Date',
  path: string,
  value: unknown,
): Error {
  const err = new Error(
    `Cast to ${kind} failed for value "${String(value)}" at path "${path}"`,
  ) as Error & { kind: string; path: string; value: unknown };
  err.name = 'CastError';
  err.kind = kind;
  err.path = path;
  err.value = value;
  return err;
}

/** Returns `true` for plain JSON-like record objects (excluding Date/RegExp/ObjectId/Array). */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp) &&
    !(value instanceof Types.ObjectId)
  );
}

/** Converts a numeric/exact_decimal Postgres value to a finite JS number when present. */
export function decodeNumericValue(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return value;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Converts a stored 24-hex ObjectId string (or raw string) to `Types.ObjectId` when valid. */
export function decodeObjectIdValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && HEX_24.test(value)) {
    return new Types.ObjectId(value.toLowerCase());
  }
  return value;
}

/**
 * Decodes serialized JSON values inside `extra` or `raw`, restoring tagged
 * `__pgType` Dates/ObjectIds (and optionally `{ $oid }` wrappers).
 */
export function decodeJsonExtraValue(
  value: unknown,
  options: { decodeExtendedOid?: boolean } = {},
): unknown {
  if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    '__pgType' in value
  ) {
    const typed = value as { __pgType?: unknown; value?: unknown };
    if (typed.__pgType === 'Date' && typeof typed.value === 'string') {
      return new Date(typed.value);
    }
    if (typed.__pgType === 'ObjectId' && typeof typed.value === 'string') {
      return new Types.ObjectId(typed.value);
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => decodeJsonExtraValue(item, options));
  }
  if (isPlainObject(value)) {
    if (options.decodeExtendedOid) {
      const keys = Object.keys(value);
      if (
        keys.length === 1 &&
        keys[0] === '$oid' &&
        typeof value.$oid === 'string' &&
        HEX_24.test(value.$oid)
      ) {
        return new Types.ObjectId(value.$oid);
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = decodeJsonExtraValue(v, options);
    }
    return out;
  }
  return value;
}

/** Encodes `Date` and `Types.ObjectId` values with `__pgType` tags for JSONB storage. */
export function encodeJsonExtraValue(value: unknown): unknown {
  if (value instanceof Date) {
    return { __pgType: 'Date', value: value.toISOString() };
  }
  if (value instanceof Types.ObjectId) {
    return { __pgType: 'ObjectId', value: value.toHexString() };
  }
  if (Array.isArray(value)) {
    return value.map((item) => encodeJsonExtraValue(item));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = encodeJsonExtraValue(v);
      }
    }
    return out;
  }
  return value;
}

/** Decodes a Postgres date column paired with `_kind` and `_raw` compat markers. */
export function decodeDateColumn(
  utcIso: string | null | undefined,
  rawKind: string | null | undefined,
  rawJson: unknown,
): Date | string | number | null | undefined {
  if (rawKind === 'null') return null;
  if (rawKind === 'string' && typeof rawJson === 'string') return rawJson;
  if (rawKind === 'number' && typeof rawJson === 'number') return rawJson;
  if (utcIso) return fromUtcIso(utcIso) ?? null;
  return undefined;
}

/**
 * Assigns a decoded Postgres column onto a Mongoose-shaped output record while
 * honoring `stored_absent_keys` and `stored_null_keys` compatibility markers.
 */
export function applyCompatField(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
  options: {
    nulls: ReadonlySet<string>;
    absent?: ReadonlySet<string>;
    explicitNull?: boolean;
  },
): void {
  if (options.absent?.has(key)) return;
  if (options.nulls.has(key) || options.explicitNull) {
    out[key] = null;
    return;
  }
  if (value !== undefined && value !== null) {
    out[key] = value;
  }
}

/**
 * Builds a parameterized Postgres `NULLIF(..., '{}'::text[])` expression that
 * removes and/or idempotently appends keys on a compat key array column
 * (`stored_null_keys` or `stored_absent_keys`).
 */
export function pgPatchTextArrayKeysSql(
  colIdent: string,
  removeKeys: readonly string[],
  addKeys: readonly string[] = [],
): PgSqlFragment {
  if (!SAFE_SQL_IDENT.test(colIdent)) {
    throw new Error(`Invalid SQL text[] identifier: ${colIdent}`);
  }
  let base: PgSqlFragment = pgSql`COALESCE(${pgRaw(colIdent)}, '{}'::text[])`;
  for (const key of dedupeStrings(removeKeys)) {
    base = pgSql`array_remove(${base}, ${key})`;
  }
  const uniqueAdds = dedupeStrings(addKeys);
  if (uniqueAdds.length === 0) {
    return pgSql`NULLIF(${base}, '{}'::text[])`;
  }
  const merged = pgSql`ARRAY(
    SELECT elem
    FROM unnest((${base}) || ${uniqueAdds}::text[]) WITH ORDINALITY AS t(elem, ord)
    GROUP BY elem
    ORDER BY MIN(ord)
  )`;
  return pgSql`NULLIF(${merged}, '{}'::text[])`;
}

/** SQL projection shape shared across admin `users` lookup helpers. */
export type StoredUserCompatSqlRow = {
  id: string;
  id_firebase: string;
  email: string | null;
  username: string | null;
  username_kind: string | null;
  username_raw: unknown;
  address?: string | null;
  country: string | null;
  market: string | null;
  locale: string | null;
  disabled: boolean | null;
  disabled_text: string | null;
  wallet_frozen: boolean | null;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  withdraw_lock_seq?: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  stored_null_keys: string[] | null;
  extra: unknown;
};

/** Decodes a Postgres `users` compat row for admin conversion/withdraw checks. */
export function decodeStoredUserCompatRow(
  row: StoredUserCompatSqlRow,
  options: { includeAddress?: boolean; includeWithdrawLockSeq?: boolean } = {},
): Record<string, unknown> {
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    id_firebase: row.id_firebase,
  };

  if (nulls.has('username')) {
    out.username = null;
  } else if (
    row.username_kind === 'number' &&
    row.username_raw !== null &&
    row.username_raw !== undefined
  ) {
    out.username = row.username_raw;
  } else if (row.username !== null) {
    out.username = row.username;
  }

  applyCompatField(out, 'email', row.email, { nulls });
  if (options.includeAddress) {
    applyCompatField(out, 'address', row.address, { nulls });
  }
  applyCompatField(out, 'country', row.country, { nulls });
  applyCompatField(out, 'market', row.market, { nulls });
  applyCompatField(out, 'locale', row.locale, { nulls });
  applyCompatField(
    out,
    'disabled',
    row.disabled_text !== null ? row.disabled_text : row.disabled,
    { nulls },
  );
  applyCompatField(out, 'wallet_frozen', row.wallet_frozen, { nulls });
  applyCompatField(
    out,
    'merged_into_user_id',
    row.merged_into_user_id !== null
      ? decodeObjectIdValue(row.merged_into_user_id)
      : row.merged_into_user_id_raw !== null &&
          row.merged_into_user_id_raw !== undefined
        ? row.merged_into_user_id_raw
        : undefined,
    { nulls },
  );
  if (options.includeWithdrawLockSeq) {
    applyCompatField(
      out,
      'withdraw_lock_seq',
      decodeNumericValue(row.withdraw_lock_seq),
      { nulls },
    );
  }
  applyCompatField(
    out,
    'createdAt',
    decodeDateColumn(row.created_at, row.created_at_kind, row.created_at_raw),
    { nulls },
  );
  applyCompatField(out, 'updatedAt', fromUtcIso(row.updated_at), { nulls });

  if (isPlainObject(row.extra)) {
    for (const [k, v] of Object.entries(row.extra)) {
      if (!(k in out)) {
        out[k] = decodeJsonExtraValue(v);
      }
    }
  }
  return out;
}

/**
 * Losslessly deduplicates string parameter arrays before `= ANY($1::text[])`
 * Postgres queries, with optional normalization and regex filtering.
 */
export function dedupeStrings(
  values: readonly string[],
  options: { lowercase?: boolean; pattern?: RegExp } = {},
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (options.pattern && !options.pattern.test(raw)) continue;
    const normalized = options.lowercase ? raw.toLowerCase() : raw;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}
