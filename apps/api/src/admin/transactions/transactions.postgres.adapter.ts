import { Types } from 'mongoose';

import { ADMIN_FLAG_SOURCE } from 'src/common/transaction-flag-source';
import {
  PgSqlFragment,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  TransactionsPort,
  type ConversionPeopleRow,
  type MyCashbackAccountRow,
  type TransactionFlagEvent,
  type TransactionIdRow,
  type TransactionKind,
  type TransactionMarketRow,
  type TransactionRow,
  type TransactionsFilter,
  type WithdrawalPeopleRow,
} from './transactions.port';

const HEX_24 = /^[0-9a-f]{24}$/i;
const STREAM_BATCH_SIZE = 250;

type Row = Record<string, unknown>;

type TableMeta = {
  table: PgRawSql;
  kind: TransactionKind;
  cols: ReadonlySet<string>;
};

const CONVERSION_COLS = new Set([
  'conversion_id',
  'offer_id',
  'offer_name',
  'market',
  'merchant_id',
  'source',
  'aff_sub1',
  'user_id',
  'conversion_status',
  'datetime_conversion',
  'currency',
  'sale_amount',
  'payout',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'createdAt',
  'updatedAt',
]);

const WITHDRAWAL_COLS = new Set([
  'user_id',
  'account_name',
  'bank_name',
  'amount_total',
  'amount_net',
  'percent_fee',
  'status',
  'method',
  'conversion_id',
  'currency',
  'market',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'rejection_code',
  'createdAt',
  'updatedAt',
]);

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function decodeWithMarkers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeWithMarkers);
  if (isPlainObject(value)) {
    if (typeof value.$oid === 'string' && Object.keys(value).length === 1) {
      return new Types.ObjectId(value.$oid);
    }
    if (typeof value.$date === 'string' && Object.keys(value).length === 1) {
      return new Date(value.$date);
    }
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, decodeWithMarkers(v)]),
    );
  }
  return value;
}

function readExtra(extra: unknown): Row {
  return isPlainObject(extra) ? extra : {};
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/**
 * Translates PCRE-style `\s` / `\S` inside JS/Mongo regex patterns into explicit
 * ASCII-whitespace character classes so PostgreSQL matches Mongo PCRE identically
 * even for U+00A0 / U+2028 / U+3000 / U+FEFF.
 */
function toPostgresRegexPattern(pattern: string): string {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] === '\\' && i + 1 < pattern.length) {
      const next = pattern[i + 1];
      if (next === 's') {
        out += '[ \\t\\n\\r\\f\\v]';
        i += 1;
        continue;
      }
      if (next === 'S') {
        out += '[^ \\t\\n\\r\\f\\v]';
        i += 1;
        continue;
      }
      out += '\\' + next;
      i += 1;
      continue;
    }
    out += pattern[i];
  }
  return out;
}

type ColumnBinding = {
  sqlCol: string;
  type: 'id' | 'text' | 'boolean' | 'number' | 'date';
  absentKey: string;
  nullColumn?: string;
  kindColumn?: string;
  rawColumn?: string;
};

const CONVERSION_BINDINGS: Record<string, ColumnBinding> = {
  _id: { sqlCol: 'id', type: 'id', absentKey: '_id', kindColumn: 'id_kind' },
  user_id: {
    sqlCol: 'user_id',
    type: 'id',
    absentKey: 'user_id',
    kindColumn: 'user_id_kind',
    rawColumn: 'user_id_raw',
  },
  market: { sqlCol: 'market', type: 'text', absentKey: 'market' },
  conversion_status: {
    sqlCol: 'conversion_status',
    type: 'text',
    absentKey: 'conversion_status',
    rawColumn: 'conversion_status_raw',
  },
  offer_name: { sqlCol: 'offer_name', type: 'text', absentKey: 'offer_name' },
  aff_sub1: { sqlCol: 'aff_sub1', type: 'text', absentKey: 'aff_sub1' },
  datetime_conversion: {
    sqlCol: 'datetime_conversion',
    type: 'date',
    absentKey: 'datetime_conversion',
    kindColumn: 'datetime_conversion_kind',
    rawColumn: 'datetime_conversion_raw',
  },
  createdAt: {
    sqlCol: 'created_at',
    type: 'date',
    absentKey: 'createdAt',
    kindColumn: 'created_at_kind',
    rawColumn: 'created_at_raw',
  },
  flagged: {
    sqlCol: 'flagged',
    type: 'boolean',
    absentKey: 'flagged',
    kindColumn: 'flagged_kind',
    rawColumn: 'flagged_raw',
  },
};

const WITHDRAWAL_BINDINGS: Record<string, ColumnBinding> = {
  _id: { sqlCol: 'id', type: 'id', absentKey: '_id', kindColumn: 'id_kind' },
  user_id: {
    sqlCol: 'user_id',
    type: 'id',
    absentKey: 'user_id',
    kindColumn: 'user_id_kind',
    rawColumn: 'user_id_raw',
  },
  market: {
    sqlCol: 'market',
    type: 'text',
    absentKey: 'market',
    nullColumn: 'market_is_null',
  },
  status: {
    sqlCol: 'status',
    type: 'text',
    absentKey: 'status',
    kindColumn: 'status_kind',
    rawColumn: 'status_raw',
  },
  account_name: {
    sqlCol: 'account_name',
    type: 'text',
    absentKey: 'account_name',
  },
  bank_name: { sqlCol: 'bank_name', type: 'text', absentKey: 'bank_name' },
  createdAt: {
    sqlCol: 'created_at',
    type: 'date',
    absentKey: 'createdAt',
    kindColumn: 'created_at_kind',
    rawColumn: 'created_at_raw',
  },
  flagged: {
    sqlCol: 'flagged',
    type: 'boolean',
    absentKey: 'flagged',
    kindColumn: 'flagged_kind',
    rawColumn: 'flagged_raw',
  },
};

function isPresentExpr(b: ColumnBinding): PgSqlFragment {
  const key = b.absentKey;
  return pgSql`NOT COALESCE(${key} = ANY(COALESCE(stored_absent_keys, '{}')), false)`;
}

function isAbsentExpr(b: ColumnBinding): PgSqlFragment {
  const key = b.absentKey;
  return pgSql`COALESCE(${key} = ANY(COALESCE(stored_absent_keys, '{}')), false)`;
}

function isStoredNullExpr(b: ColumnBinding): PgSqlFragment {
  const parts: PgSqlFragment[] = [
    pgSql`COALESCE(${b.absentKey} = ANY(COALESCE(stored_null_keys, '{}')), false)`,
  ];
  if (b.nullColumn) {
    parts.push(pgSql`${pgRaw(b.nullColumn)} IS TRUE`);
  }
  if (b.kindColumn) {
    parts.push(pgSql`(${pgRaw(b.kindColumn)} = 'null') IS TRUE`);
  }
  return pgSql`(${pgJoin(parts, ' OR ')})`;
}

function notRawExpr(b: ColumnBinding): PgSqlFragment {
  const parts: PgSqlFragment[] = [
    pgSql`(extra -> '__raw_fields' IS NULL OR NOT COALESCE(extra -> '__raw_fields' ? ${b.absentKey}, false))`,
  ];
  if (b.rawColumn) {
    parts.push(pgSql`${pgRaw(b.rawColumn)} IS NULL`);
  }
  return pgSql`(${pgJoin(parts, ' AND ')})`;
}

function regexMatchCol(
  col: PgRawSql,
  re: RegExp | string,
  opts?: string,
): PgSqlFragment {
  const source = re instanceof RegExp ? re.source : re;
  const flags = re instanceof RegExp ? re.flags : (opts ?? '');
  const pgPat = toPostgresRegexPattern(source);
  const op = flags.includes('i') ? '~*' : '~';
  return pgSql`(${col} IS NOT NULL AND ${col} ${pgRaw(op)} ${pgPat})`;
}

function compileScalarMatch(b: ColumnBinding, val: unknown): PgSqlFragment {
  const col = pgRaw(b.sqlCol);
  if (val === null) {
    // In MongoDB `{ field: null }` matches both stored null and missing.
    return pgSql`(${isAbsentExpr(b)} OR ${isStoredNullExpr(b)})`;
  }
  if (val instanceof RegExp) {
    if (b.type !== 'text') return pgSql`false`;
    return pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${regexMatchCol(col, val)})`;
  }
  if (b.type === 'id') {
    if (val instanceof Types.ObjectId) {
      const hex = val.toHexString().toLowerCase();
      if (b.kindColumn) {
        return pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${col} = ${hex} AND (${pgRaw(b.kindColumn)} IS NULL OR ${pgRaw(b.kindColumn)} = 'objectid'))`;
      }
      return pgSql`(${isPresentExpr(b)} AND ${col} = ${hex})`;
    }
    if (typeof val === 'string') {
      if (b.kindColumn) {
        return pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${col} = ${val} AND ${pgRaw(b.kindColumn)} = 'string')`;
      }
      return pgSql`(${isPresentExpr(b)} AND ${col} = ${val})`;
    }
    return pgSql`false`;
  }
  if (b.type === 'text') {
    if (typeof val !== 'string') return pgSql`false`;
    return pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${col} COLLATE "C" = ${val})`;
  }
  if (b.type === 'boolean') {
    if (typeof val !== 'boolean') return pgSql`false`;
    return pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${col} = ${val})`;
  }
  if (b.type === 'date') {
    if (!(val instanceof Date)) return pgSql`false`;
    return pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${col} = ${val.toISOString()}::timestamptz)`;
  }
  if (b.type === 'number') {
    if (typeof val !== 'number' || !Number.isFinite(val)) return pgSql`false`;
    return pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${col} = ${val})`;
  }
  return pgSql`false`;
}

function compileFieldPredicate(
  bindings: Record<string, ColumnBinding>,
  field: string,
  cond: unknown,
): PgSqlFragment {
  const b = bindings[field];
  if (!b) {
    throw new Error(
      `Unsupported filter field in PostgresTransactionsAdapter: ${field}`,
    );
  }
  if (
    cond === null ||
    cond instanceof Types.ObjectId ||
    cond instanceof Date ||
    cond instanceof RegExp ||
    typeof cond !== 'object' ||
    Array.isArray(cond)
  ) {
    return compileScalarMatch(b, cond);
  }

  const ops = cond as Row;
  const parts: PgSqlFragment[] = [];
  const col = pgRaw(b.sqlCol);

  if ('$regex' in ops) {
    const rawRegex = ops.$regex;
    const opts = typeof ops.$options === 'string' ? ops.$options : '';
    if (b.type !== 'text') {
      parts.push(pgSql`false`);
    } else if (rawRegex instanceof RegExp || typeof rawRegex === 'string') {
      parts.push(
        pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${regexMatchCol(col, rawRegex, opts)})`,
      );
    } else {
      parts.push(pgSql`false`);
    }
  }

  for (const [op, arg] of Object.entries(ops)) {
    if (op === '$regex' || op === '$options') continue;
    if (op === '$eq') {
      parts.push(compileScalarMatch(b, arg));
    } else if (op === '$ne') {
      parts.push(pgSql`NOT (${compileScalarMatch(b, arg)})`);
    } else if (op === '$in') {
      const items = Array.isArray(arg) ? arg : [];
      if (items.length === 0) parts.push(pgSql`false`);
      else {
        parts.push(
          pgSql`(${pgJoin(
            items.map((item) => compileScalarMatch(b, item)),
            ' OR ',
          )})`,
        );
      }
    } else if (op === '$nin') {
      const items = Array.isArray(arg) ? arg : [];
      if (items.length === 0) parts.push(pgSql`true`);
      else {
        parts.push(
          pgSql`NOT (${pgJoin(
            items.map((item) => compileScalarMatch(b, item)),
            ' OR ',
          )})`,
        );
      }
    } else if (op === '$exists') {
      parts.push(arg ? isPresentExpr(b) : isAbsentExpr(b));
    } else if (op === '$not') {
      if (arg instanceof RegExp) {
        if (b.type === 'text') {
          parts.push(
            pgSql`(${isAbsentExpr(b)} OR ${isStoredNullExpr(b)} OR NOT ${regexMatchCol(col, arg)})`,
          );
        }
      } else if (isPlainObject(arg)) {
        parts.push(pgSql`NOT (${compileFieldPredicate(bindings, field, arg)})`);
      } else {
        throw new Error(`Unsupported $not operand on ${field}`);
      }
    } else if (op === '$gte' || op === '$lte' || op === '$gt' || op === '$lt') {
      const sqlOp =
        op === '$gte' ? '>=' : op === '$lte' ? '<=' : op === '$gt' ? '>' : '<';
      if (b.type === 'date' && arg instanceof Date) {
        parts.push(
          pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${col} ${pgRaw(sqlOp)} ${arg.toISOString()}::timestamptz)`,
        );
      } else if (b.type === 'number' && typeof arg === 'number') {
        parts.push(
          pgSql`(${isPresentExpr(b)} AND NOT ${isStoredNullExpr(b)} AND ${notRawExpr(b)} AND ${col} ${pgRaw(sqlOp)} ${arg})`,
        );
      } else {
        parts.push(pgSql`false`);
      }
    } else {
      throw new Error(`Unsupported operator ${op} on ${field}`);
    }
  }

  return parts.length === 0 ? pgSql`true` : pgJoin(parts, ' AND ');
}

function compileFilter(
  filter: TransactionsFilter,
  bindings: Record<string, ColumnBinding>,
): PgSqlFragment {
  const entries = Object.entries(filter);
  if (entries.length === 0) return pgSql`true`;
  const parts: PgSqlFragment[] = [];

  for (const [key, value] of entries) {
    if (key === '$and') {
      const branches = Array.isArray(value) ? value : [];
      if (branches.length > 0) {
        parts.push(
          pgSql`(${pgJoin(
            branches.map((b) =>
              compileFilter(b as TransactionsFilter, bindings),
            ),
            ' AND ',
          )})`,
        );
      }
    } else if (key === '$or') {
      const branches = Array.isArray(value) ? value : [];
      if (branches.length === 0) parts.push(pgSql`false`);
      else {
        parts.push(
          pgSql`(${pgJoin(
            branches.map((b) =>
              compileFilter(b as TransactionsFilter, bindings),
            ),
            ' OR ',
          )})`,
        );
      }
    } else if (key === '$nor') {
      const branches = Array.isArray(value) ? value : [];
      if (branches.length > 0) {
        parts.push(
          pgSql`NOT (${pgJoin(
            branches.map((b) =>
              compileFilter(b as TransactionsFilter, bindings),
            ),
            ' OR ',
          )})`,
        );
      }
    } else {
      parts.push(compileFieldPredicate(bindings, key, value));
    }
  }

  return parts.length === 0 ? pgSql`true` : pgJoin(parts, ' AND ');
}

const CONVERSION_FULL_SELECT = `
  id, id_kind, conversion_id, offer_id, offer_name, market, merchant_id,
  source, source_kind, aff_sub1, user_id, user_id_kind, user_id_raw,
  conversion_status, conversion_status_raw,
  to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_iso,
  datetime_conversion_kind, datetime_conversion_raw,
  currency, sale_amount, payout,
  flagged, flagged_kind, flagged_raw,
  flag_reason, flag_reason_kind, flag_reason_raw,
  admin_flag_reason, flag_source, flag_source_kind, flag_source_raw,
  admin_flag_reason_flagged,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
  created_at_kind, created_at_raw,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
  updated_at_kind, updated_at_raw,
  stored_absent_keys, stored_null_keys, extra
`;

const WITHDRAWAL_FULL_SELECT = `
  id, id_kind, user_id, user_id_kind, user_id_raw,
  account_name, bank_name, amount_total, amount_net, percent_fee,
  status, status_kind, status_raw, method, conversion_id, currency,
  market, market_is_null,
  flagged, flagged_kind, flagged_raw,
  flag_reason, flag_reason_kind, flag_reason_raw,
  admin_flag_reason, flag_source, flag_source_kind, flag_source_raw,
  admin_flag_reason_flagged, rejection_code,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
  created_at_kind, created_at_raw,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
  updated_at_kind, updated_at_raw,
  stored_absent_keys, stored_null_keys, extra
`;

function decodeIdValue(
  colVal: string | null,
  kind: string | null,
  rawVal: unknown,
  rawFields: Row,
  field: string,
  nulls: Set<string>,
): unknown {
  if (nulls.has(field) || kind === 'null') return null;
  if (Object.prototype.hasOwnProperty.call(rawFields, field)) {
    return decodeWithMarkers(rawFields[field]);
  }
  if (kind === 'raw' && rawVal !== null && rawVal !== undefined) {
    return decodeWithMarkers(rawVal);
  }
  if (kind === 'string') return colVal;
  if (colVal !== null && HEX_24.test(colVal)) {
    return new Types.ObjectId(colVal);
  }
  return colVal;
}

export function decodeTransactionRow(
  kind: TransactionKind,
  sqlRow: Row,
): TransactionRow {
  const extra = readExtra(sqlRow.extra);
  const absents = new Set([
    ...readStringArray(sqlRow.stored_absent_keys),
    ...readStringArray(extra.__absent_keys),
  ]);
  const nulls = new Set([
    ...readStringArray(sqlRow.stored_null_keys),
    ...readStringArray(extra.__null_keys),
  ]);
  const rawFields = isPlainObject(extra.__raw_fields) ? extra.__raw_fields : {};

  const idKind = (sqlRow.id_kind as string | null) ?? null;
  const out: Row = {
    _id:
      idKind === 'string'
        ? String(sqlRow.id)
        : new Types.ObjectId(String(sqlRow.id)),
  };

  const assignField = (
    field: string,
    colVal: unknown,
    opt?: {
      type?: 'number' | 'date' | 'id';
      kindCol?: string;
      rawCol?: string;
      isNullCol?: string;
    },
  ): void => {
    if (absents.has(field)) return;
    if (
      nulls.has(field) ||
      (opt?.isNullCol && sqlRow[opt.isNullCol] === true) ||
      (opt?.kindCol && sqlRow[opt.kindCol] === 'null')
    ) {
      out[field] = null;
      return;
    }
    if (Object.prototype.hasOwnProperty.call(rawFields, field)) {
      out[field] = decodeWithMarkers(rawFields[field]);
      return;
    }
    if (
      opt?.rawCol &&
      sqlRow[opt.rawCol] !== null &&
      sqlRow[opt.rawCol] !== undefined
    ) {
      out[field] = decodeWithMarkers(sqlRow[opt.rawCol]);
      return;
    }
    if (opt?.type === 'id') {
      out[field] = decodeIdValue(
        colVal as string | null,
        (opt.kindCol ? (sqlRow[opt.kindCol] as string | null) : null) ?? null,
        opt.rawCol ? sqlRow[opt.rawCol] : null,
        rawFields,
        field,
        nulls,
      );
      return;
    }
    if (opt?.type === 'date') {
      if (typeof colVal === 'string') out[field] = new Date(colVal);
      return;
    }
    if (opt?.type === 'number') {
      if (colVal !== null && colVal !== undefined) out[field] = Number(colVal);
      return;
    }
    if (colVal !== null && colVal !== undefined) {
      out[field] = colVal;
    }
  };

  assignField('user_id', sqlRow.user_id, {
    type: 'id',
    kindCol: 'user_id_kind',
    rawCol: 'user_id_raw',
  });
  assignField('market', sqlRow.market, { isNullCol: 'market_is_null' });
  assignField('currency', sqlRow.currency);
  assignField('flagged', sqlRow.flagged, {
    kindCol: 'flagged_kind',
    rawCol: 'flagged_raw',
  });
  assignField('flag_reason', sqlRow.flag_reason, {
    kindCol: 'flag_reason_kind',
    rawCol: 'flag_reason_raw',
  });
  assignField('admin_flag_reason', sqlRow.admin_flag_reason);
  assignField('flag_source', sqlRow.flag_source, {
    kindCol: 'flag_source_kind',
    rawCol: 'flag_source_raw',
  });
  assignField('admin_flag_reason_flagged', sqlRow.admin_flag_reason_flagged);
  assignField('createdAt', sqlRow.created_at_iso, {
    type: 'date',
    kindCol: 'created_at_kind',
    rawCol: 'created_at_raw',
  });
  assignField('updatedAt', sqlRow.updated_at_iso, {
    type: 'date',
    kindCol: 'updated_at_kind',
    rawCol: 'updated_at_raw',
  });

  if (kind === 'conversion') {
    assignField('conversion_id', sqlRow.conversion_id, { type: 'number' });
    assignField('offer_id', sqlRow.offer_id, { type: 'number' });
    assignField('offer_name', sqlRow.offer_name);
    assignField('merchant_id', sqlRow.merchant_id, { type: 'number' });
    assignField('source', sqlRow.source);
    assignField('aff_sub1', sqlRow.aff_sub1);
    assignField('conversion_status', sqlRow.conversion_status, {
      rawCol: 'conversion_status_raw',
    });
    assignField('datetime_conversion', sqlRow.datetime_conversion_iso, {
      type: 'date',
      kindCol: 'datetime_conversion_kind',
      rawCol: 'datetime_conversion_raw',
    });
    assignField('sale_amount', sqlRow.sale_amount, { type: 'number' });
    assignField('payout', sqlRow.payout, { type: 'number' });
  } else {
    assignField('account_name', sqlRow.account_name);
    assignField('bank_name', sqlRow.bank_name);
    assignField('amount_total', sqlRow.amount_total, { type: 'number' });
    assignField('amount_net', sqlRow.amount_net, { type: 'number' });
    assignField('percent_fee', sqlRow.percent_fee, { type: 'number' });
    assignField('status', sqlRow.status, {
      kindCol: 'status_kind',
      rawCol: 'status_raw',
    });
    assignField('method', sqlRow.method);
    assignField('conversion_id', sqlRow.conversion_id);
    assignField('rejection_code', sqlRow.rejection_code);
  }

  if (isPlainObject(extra.__extra_props)) {
    Object.assign(out, decodeWithMarkers(extra.__extra_props));
  }

  return out;
}

const SYSTEM_FLAG_SQL_PREDICATE = pgSql`(
  flagged IS TRUE
  AND flagged_kind IS NULL
  AND flagged_raw IS NULL
  AND (
    (
      flag_source IS NOT NULL
      AND flag_source COLLATE "C" <> 'admin'
    )
    OR (
      flag_source IS NULL
      AND (flag_source_kind IS NULL OR flag_source_kind = 'null')
      AND flag_reason IS NOT NULL
      AND (flag_reason_kind IS NULL OR flag_reason_kind = 'string')
      AND flag_reason ~ '[^ \\t\\n\\r\\f\\v]'
    )
  )
)`;

/**
 * Direct-`pg` Postgres adapter for {@link TransactionsPort} (`#6405 Part 2`),
 * backed by `conversions` (`0006`+`0055`+`0059`), `withdraws` (`0007`+`0055`+`0059`),
 * `user_mycashbacks` (`0005`), and `admin_activity_events` (`0016`).
 */
export class PostgresTransactionsAdapter extends TransactionsPort {
  private readonly db: PgQueryExecutor;
  private readonly conversions: TableMeta;
  private readonly withdrawals: TableMeta;
  private readonly mycashbacks: PgRawSql;
  private readonly activityEvents: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.conversions = {
      table: pgTable('conversions', schema),
      kind: 'conversion',
      cols: CONVERSION_COLS,
    };
    this.withdrawals = {
      table: pgTable('withdraws', schema),
      kind: 'withdrawal',
      cols: WITHDRAWAL_COLS,
    };
    this.mycashbacks = pgTable('user_mycashbacks', schema);
    this.activityEvents = pgTable('admin_activity_events', schema);
  }

  private targetOf(kind: TransactionKind): {
    meta: TableMeta;
    fullSelect: string;
  } {
    return kind === 'conversion'
      ? { meta: this.conversions, fullSelect: CONVERSION_FULL_SELECT }
      : { meta: this.withdrawals, fullSelect: WITHDRAWAL_FULL_SELECT };
  }

  async listConversions(
    filter: TransactionsFilter,
    limit: number,
  ): Promise<TransactionRow[]> {
    const where = compileFilter(filter, CONVERSION_BINDINGS);
    const bounded = Math.max(0, Math.floor(limit));
    if (bounded === 0) return [];
    const rows = await this.db.query<Row>(pgSql`
      SELECT ${pgRaw(CONVERSION_FULL_SELECT)}
      FROM ${this.conversions.table}
      WHERE ${where}
      ORDER BY datetime_conversion DESC NULLS LAST, id ASC
      LIMIT ${bounded}
    `);
    return rows.map((row) => decodeTransactionRow('conversion', row));
  }

  async countConversions(filter: TransactionsFilter): Promise<number> {
    const where = compileFilter(filter, CONVERSION_BINDINGS);
    const row = await this.db.queryOne<{ total: string }>(pgSql`
      SELECT COUNT(*)::text AS total
      FROM ${this.conversions.table}
      WHERE ${where}
    `);
    return Number(row?.total ?? 0);
  }

  async listWithdrawals(
    filter: TransactionsFilter,
    limit: number,
  ): Promise<TransactionRow[]> {
    const where = compileFilter(filter, WITHDRAWAL_BINDINGS);
    const bounded = Math.max(0, Math.floor(limit));
    if (bounded === 0) return [];
    const rows = await this.db.query<Row>(pgSql`
      SELECT ${pgRaw(WITHDRAWAL_FULL_SELECT)}
      FROM ${this.withdrawals.table}
      WHERE ${where}
      ORDER BY created_at DESC NULLS LAST, id ASC
      LIMIT ${bounded}
    `);
    return rows.map((row) => decodeTransactionRow('withdrawal', row));
  }

  async countWithdrawals(filter: TransactionsFilter): Promise<number> {
    const where = compileFilter(filter, WITHDRAWAL_BINDINGS);
    const row = await this.db.queryOne<{ total: string }>(pgSql`
      SELECT COUNT(*)::text AS total
      FROM ${this.withdrawals.table}
      WHERE ${where}
    `);
    return Number(row?.total ?? 0);
  }

  async findTransaction(
    kind: TransactionKind,
    id: string,
  ): Promise<TransactionRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const { meta, fullSelect } = this.targetOf(kind);
    const row = await this.db.queryOne<Row>(pgSql`
      SELECT ${pgRaw(fullSelect)}
      FROM ${meta.table}
      WHERE id = ${hex}
        AND (id_kind IS NULL OR id_kind = 'objectid')
      LIMIT 1
    `);
    return row ? decodeTransactionRow(kind, row) : null;
  }

  async findConversionPeople(
    filter: TransactionsFilter,
  ): Promise<ConversionPeopleRow[]> {
    const where = compileFilter(filter, CONVERSION_BINDINGS);
    const rows = await this.db.query<Row>(pgSql`
      SELECT
        id, id_kind, user_id, user_id_kind, user_id_raw, aff_sub1,
        stored_absent_keys, stored_null_keys, extra
      FROM ${this.conversions.table}
      WHERE ${where}
      ORDER BY id ASC
    `);
    return rows.map((row) => {
      const extra = readExtra(row.extra);
      const absents = new Set([
        ...readStringArray(row.stored_absent_keys),
        ...readStringArray(extra.__absent_keys),
      ]);
      const nulls = new Set([
        ...readStringArray(row.stored_null_keys),
        ...readStringArray(extra.__null_keys),
      ]);
      const rawFields = isPlainObject(extra.__raw_fields)
        ? extra.__raw_fields
        : {};
      const out: Row = {
        _id:
          row.id_kind === 'string'
            ? String(row.id)
            : new Types.ObjectId(String(row.id)),
      };
      if (!absents.has('user_id')) {
        out.user_id = decodeIdValue(
          row.user_id as string | null,
          (row.user_id_kind as string | null) ?? null,
          row.user_id_raw,
          rawFields,
          'user_id',
          nulls,
        );
      }
      if (!absents.has('aff_sub1')) {
        out.aff_sub1 = nulls.has('aff_sub1')
          ? null
          : Object.prototype.hasOwnProperty.call(rawFields, 'aff_sub1')
            ? decodeWithMarkers(rawFields.aff_sub1)
            : row.aff_sub1;
      }
      return out as ConversionPeopleRow;
    });
  }

  async findWithdrawalPeople(
    filter: TransactionsFilter,
  ): Promise<WithdrawalPeopleRow[]> {
    const where = compileFilter(filter, WITHDRAWAL_BINDINGS);
    const rows = await this.db.query<Row>(pgSql`
      SELECT
        id, id_kind, user_id, user_id_kind, user_id_raw,
        stored_absent_keys, stored_null_keys, extra
      FROM ${this.withdrawals.table}
      WHERE ${where}
      ORDER BY id ASC
    `);
    return rows.map((row) => {
      const extra = readExtra(row.extra);
      const absents = new Set([
        ...readStringArray(row.stored_absent_keys),
        ...readStringArray(extra.__absent_keys),
      ]);
      const nulls = new Set([
        ...readStringArray(row.stored_null_keys),
        ...readStringArray(extra.__null_keys),
      ]);
      const rawFields = isPlainObject(extra.__raw_fields)
        ? extra.__raw_fields
        : {};
      const out: Row = {
        _id:
          row.id_kind === 'string'
            ? String(row.id)
            : new Types.ObjectId(String(row.id)),
      };
      if (!absents.has('user_id')) {
        out.user_id = decodeIdValue(
          row.user_id as string | null,
          (row.user_id_kind as string | null) ?? null,
          row.user_id_raw,
          rawFields,
          'user_id',
          nulls,
        );
      }
      return out as WithdrawalPeopleRow;
    });
  }

  private async probeTable(
    meta: TableMeta,
    bindings: Record<string, ColumnBinding>,
    filter: TransactionsFilter,
  ): Promise<TransactionIdRow[]> {
    const where = compileFilter(filter, bindings);
    const rows = await this.db.query<{
      id: string;
      id_kind: string | null;
    }>(pgSql`
      SELECT id, id_kind
      FROM ${meta.table}
      WHERE ${where}
      LIMIT 1
    `);
    return rows.map((row) => ({
      _id: row.id_kind === 'string' ? row.id : new Types.ObjectId(row.id),
    }));
  }

  async probeConversions(
    filter: TransactionsFilter,
  ): Promise<TransactionIdRow[]> {
    return this.probeTable(this.conversions, CONVERSION_BINDINGS, filter);
  }

  async probeWithdrawals(
    filter: TransactionsFilter,
  ): Promise<TransactionIdRow[]> {
    return this.probeTable(this.withdrawals, WITHDRAWAL_BINDINGS, filter);
  }

  async findMyCashbackAccounts(
    buyerIds: readonly string[],
  ): Promise<MyCashbackAccountRow[]> {
    if (buyerIds.length === 0) return [];
    const rows = await this.db.query<{
      id: string;
      buyer_id: string | null;
      extra: Record<string, unknown> | null;
    }>(pgSql`
      SELECT id, buyer_id, extra
      FROM ${this.mycashbacks}
      WHERE buyer_id = ANY(${buyerIds as string[]}::text[])
      ORDER BY id ASC
    `);
    return rows.map((row) => {
      const extra = readExtra(row.extra);
      const absents = new Set(readStringArray(extra.__absent_keys));
      const out: MyCashbackAccountRow = {
        _id: new Types.ObjectId(row.id),
      };
      if (!absents.has('buyerId') && row.buyer_id !== null) {
        out.buyerId = row.buyer_id;
      }
      return out;
    });
  }

  async flagIfNotFlagged(
    kind: TransactionKind,
    id: string,
    reason: string,
  ): Promise<TransactionRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const { meta, fullSelect } = this.targetOf(kind);
    const nowIso = new Date().toISOString();
    const row = await this.db.queryOne<Row>(pgSql`
      UPDATE ${meta.table}
      SET flagged = ${true},
          flagged_kind = NULL,
          flagged_raw = NULL,
          admin_flag_reason = ${reason},
          admin_flag_reason_flagged = true,
          flag_source = ${ADMIN_FLAG_SOURCE},
          flag_source_kind = NULL,
          flag_source_raw = NULL,
          updated_at = ${nowIso}::timestamptz,
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          stored_absent_keys = ARRAY(
            SELECT k FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS k
            WHERE k NOT IN ('flagged', 'admin_flag_reason', 'admin_flag_reason_flagged', 'flag_source', 'updatedAt')
          ),
          stored_null_keys = ARRAY(
            SELECT k FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS k
            WHERE k NOT IN ('flagged', 'admin_flag_reason', 'admin_flag_reason_flagged', 'flag_source', 'updatedAt')
          )
      WHERE id = ${hex}
        AND (id_kind IS NULL OR id_kind = 'objectid')
        AND (flagged IS NOT TRUE OR flagged_kind IS NOT NULL OR flagged_raw IS NOT NULL)
      RETURNING ${pgRaw(fullSelect)}
    `);
    return row ? decodeTransactionRow(kind, row) : null;
  }

  async writeFlagNote(
    kind: TransactionKind,
    id: string,
    reason: string,
  ): Promise<TransactionRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const { meta, fullSelect } = this.targetOf(kind);
    const nowIso = new Date().toISOString();
    const row = await this.db.queryOne<Row>(pgSql`
      UPDATE ${meta.table}
      SET flagged = ${true},
          flagged_kind = NULL,
          flagged_raw = NULL,
          admin_flag_reason = ${reason},
          admin_flag_reason_flagged = true,
          updated_at = ${nowIso}::timestamptz,
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          stored_absent_keys = ARRAY(
            SELECT k FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS k
            WHERE k NOT IN ('flagged', 'admin_flag_reason', 'admin_flag_reason_flagged', 'updatedAt')
          ),
          stored_null_keys = ARRAY(
            SELECT k FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS k
            WHERE k NOT IN ('flagged', 'admin_flag_reason', 'admin_flag_reason_flagged', 'updatedAt')
          )
      WHERE id = ${hex}
        AND (id_kind IS NULL OR id_kind = 'objectid')
      RETURNING ${pgRaw(fullSelect)}
    `);
    return row ? decodeTransactionRow(kind, row) : null;
  }

  async removeFlag(
    kind: TransactionKind,
    id: string,
    reason: string,
    options: { refuseSystemFlag: boolean },
  ): Promise<TransactionRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const { meta, fullSelect } = this.targetOf(kind);
    const nowIso = new Date().toISOString();
    const guardClause = options.refuseSystemFlag
      ? pgSql`AND NOT ${SYSTEM_FLAG_SQL_PREDICATE}`
      : pgSql``;
    const row = await this.db.queryOne<Row>(pgSql`
      UPDATE ${meta.table}
      SET flagged = false,
          flagged_kind = NULL,
          flagged_raw = NULL,
          admin_flag_reason = ${reason},
          admin_flag_reason_flagged = false,
          flag_source = NULL,
          flag_source_kind = NULL,
          flag_source_raw = NULL,
          updated_at = ${nowIso}::timestamptz,
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          stored_absent_keys = ARRAY(
            SELECT DISTINCT k FROM (
              SELECT k FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS k
              UNION ALL
              SELECT 'flag_source'::text AS k
            ) AS s
            WHERE k NOT IN ('flagged', 'admin_flag_reason', 'admin_flag_reason_flagged', 'updatedAt')
          ),
          stored_null_keys = ARRAY(
            SELECT k FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS k
            WHERE k NOT IN ('flagged', 'admin_flag_reason', 'admin_flag_reason_flagged', 'flag_source', 'updatedAt')
          )
      WHERE id = ${hex}
        AND (id_kind IS NULL OR id_kind = 'objectid')
        ${guardClause}
      RETURNING ${pgRaw(fullSelect)}
    `);
    return row ? decodeTransactionRow(kind, row) : null;
  }

  async findRowMarket(
    kind: TransactionKind,
    id: string,
  ): Promise<TransactionMarketRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const { meta } = this.targetOf(kind);
    const selectCols =
      kind === 'withdrawal'
        ? 'id, id_kind, market, market_is_null, stored_absent_keys, stored_null_keys, extra'
        : 'id, id_kind, market, stored_absent_keys, stored_null_keys, extra';
    const row = await this.db.queryOne<Row>(pgSql`
      SELECT ${pgRaw(selectCols)}
      FROM ${meta.table}
      WHERE id = ${hex}
        AND (id_kind IS NULL OR id_kind = 'objectid')
      LIMIT 1
    `);
    if (!row) return null;
    const extra = readExtra(row.extra);
    const absents = new Set([
      ...readStringArray(row.stored_absent_keys),
      ...readStringArray(extra.__absent_keys),
    ]);
    const nulls = new Set([
      ...readStringArray(row.stored_null_keys),
      ...readStringArray(extra.__null_keys),
    ]);
    const rawFields = isPlainObject(extra.__raw_fields)
      ? extra.__raw_fields
      : {};
    const out: TransactionMarketRow = {
      _id:
        row.id_kind === 'string'
          ? String(row.id)
          : new Types.ObjectId(String(row.id)),
    };
    if (!absents.has('market')) {
      if (nulls.has('market') || row.market_is_null === true) {
        out.market = null;
      } else if (Object.prototype.hasOwnProperty.call(rawFields, 'market')) {
        out.market = decodeWithMarkers(rawFields.market);
      } else if (row.market !== null && row.market !== undefined) {
        out.market = row.market;
      }
    }
    return out;
  }

  async *flagEventsWithoutMarket(): AsyncIterable<TransactionFlagEvent> {
    let cursor = '';
    for (;;) {
      const idFilter = cursor === '' ? pgSql`true` : pgSql`id > ${cursor}`;
      const batch = await this.db.query<{
        id: string;
        entity_type: string | null;
        entity_id: string | null;
      }>(pgSql`
        SELECT id, entity_type, entity_id
        FROM ${this.activityEvents}
        WHERE ${idFilter}
          AND action = 'transaction.flag'
          AND entity_type IN ('conversion', 'withdrawal')
          AND (metadata IS NULL OR NOT (metadata ? 'market'))
        ORDER BY id ASC
        LIMIT ${STREAM_BATCH_SIZE}
      `);
      for (const row of batch) {
        cursor = row.id;
        const out: TransactionFlagEvent = {
          _id: new Types.ObjectId(row.id),
        };
        if (row.entity_type !== null) out.entity_type = row.entity_type;
        if (row.entity_id !== null) out.entity_id = row.entity_id;
        yield out;
      }
      if (batch.length < STREAM_BATCH_SIZE) break;
    }
  }

  async stampFlagEventMarket(
    eventId: unknown,
    market: string | string[],
  ): Promise<boolean> {
    const idHex =
      eventId instanceof Types.ObjectId
        ? eventId.toHexString().toLowerCase()
        : typeof eventId === 'string' && HEX_24.test(eventId)
          ? eventId.toLowerCase()
          : null;
    if (!idHex) return false;
    const affected = await this.db.execute(pgSql`
      UPDATE ${this.activityEvents}
      SET metadata = jsonb_set(
        COALESCE(metadata, '{}'::jsonb),
        '{market}',
        ${JSON.stringify(market)}::jsonb,
        true
      )
      WHERE id = ${idHex}
        AND (metadata IS NULL OR NOT (metadata ? 'market'))
    `);
    return affected === 1;
  }
}
