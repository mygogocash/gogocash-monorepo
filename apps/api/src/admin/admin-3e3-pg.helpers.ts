import { Types } from 'mongoose';

import {
  castError,
  decodeDateColumn,
  decodeJsonExtraValue,
  decodeNumericValue,
  decodeObjectIdValue,
  encodeJsonExtraValue,
  isPlainObject,
} from 'src/common/pg-row-decoders';
import {
  pgJoin,
  pgRaw,
  pgSql,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

export {
  castError,
  decodeDateColumn,
  decodeJsonExtraValue,
  decodeNumericValue,
  decodeObjectIdValue,
  encodeJsonExtraValue,
  isPlainObject,
};

export type PgSqlValue = PgSqlFragment | PgRawSql;

export type PgFilterFieldKind =
  'objectid' | 'text' | 'bigint' | 'decimal' | 'boolean' | 'timestamptz';

export interface PgFilterFieldSpec {
  readonly fieldKey: string;
  readonly colExpr: PgSqlValue;
  readonly kind: PgFilterFieldKind;
  readonly nullKeysCol?: PgSqlValue;
  readonly absentKeysCol?: PgSqlValue;
  readonly rawKindCol?: PgSqlValue;
  readonly rawJsonCol?: PgSqlValue;
  readonly textCol?: PgSqlValue;
  readonly isNullCol?: PgSqlValue;
}

/** Applies statement timeout on pools (or runs directly on executors). */
export async function runWithOptionalTimeout<T>(
  pool: PgPoolConnection,
  maxTimeMs: number | undefined,
  fn: (exec: PgQueryExecutor) => Promise<T>,
): Promise<T> {
  const exec = toPgPoolExecutor(pool);
  if (maxTimeMs !== undefined && Number.isFinite(maxTimeMs) && maxTimeMs > 0) {
    return exec.runWithStatementTimeout(`${Math.trunc(maxTimeMs)}ms`, fn);
  }
  return fn(exec);
}

/** Converts a JS RegExp pattern into PostgreSQL POSIX regular expression syntax. */
function jsRegexToPgPattern(source: string): string {
  // Strip JS-only escaping on `/` while keeping backslash escapes intact.
  let out = '';
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === '/') {
        out += '/';
        i += 1;
        continue;
      }
      out += ch + next;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function buildNullCheck(spec: PgFilterFieldSpec): PgSqlFragment {
  if (spec.isNullCol) {
    return pgSql`(${spec.colExpr} IS NULL OR ${spec.isNullCol} IS TRUE)`;
  }
  if (spec.rawKindCol) {
    return pgSql`(${spec.colExpr} IS NULL OR ${spec.rawKindCol} = 'null')`;
  }
  if (spec.absentKeysCol) {
    return pgSql`(${spec.colExpr} IS NULL OR ${spec.fieldKey} = ANY(COALESCE(${spec.absentKeysCol}, '{}'::text[])))`;
  }
  return pgSql`${spec.colExpr} IS NULL`;
}

function buildNotExistsCheck(spec: PgFilterFieldSpec): PgSqlFragment {
  if (spec.absentKeysCol && spec.nullKeysCol) {
    return pgSql`(
      ${spec.fieldKey} = ANY(COALESCE(${spec.absentKeysCol}, '{}'::text[]))
      OR (
        ${spec.colExpr} IS NULL
        AND COALESCE(${spec.isNullCol ?? pgSql`FALSE`}, FALSE) IS NOT TRUE
        AND COALESCE(${spec.rawKindCol ?? pgSql`''`}, '') <> 'null'
        AND NOT (${spec.fieldKey} = ANY(COALESCE(${spec.nullKeysCol}, '{}'::text[])))
      )
    )`;
  }
  if (spec.nullKeysCol) {
    return pgSql`(
      ${spec.colExpr} IS NULL
      AND COALESCE(${spec.isNullCol ?? pgSql`FALSE`}, FALSE) IS NOT TRUE
      AND NOT (${spec.fieldKey} = ANY(COALESCE(${spec.nullKeysCol}, '{}'::text[])))
    )`;
  }
  return pgSql`${spec.colExpr} IS NULL`;
}

function coerceScalarValue(
  spec: PgFilterFieldSpec,
  value: unknown,
  schemaCast: boolean,
):
  | { kind: 'null' }
  | { kind: 'raw_string'; text: string }
  | { kind: 'sql'; value: string | number | boolean } {
  if (value === null || value === undefined) {
    return { kind: 'null' };
  }
  switch (spec.kind) {
    case 'objectid': {
      if (value instanceof Types.ObjectId) {
        return { kind: 'sql', value: value.toHexString().toLowerCase() };
      }
      if (typeof value === 'string') {
        if (/^[0-9a-f]{24}$/i.test(value)) {
          return { kind: 'sql', value: value.toLowerCase() };
        }
        if (schemaCast) {
          throw castError('ObjectId', spec.fieldKey, value);
        }
        return { kind: 'raw_string', text: value };
      }
      if (schemaCast) {
        throw castError('ObjectId', spec.fieldKey, value);
      }
      return { kind: 'raw_string', text: String(value) };
    }
    case 'bigint':
    case 'decimal': {
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
          if (schemaCast) throw castError('Number', spec.fieldKey, value);
          return { kind: 'raw_string', text: String(value) };
        }
        if (spec.kind === 'bigint' && !Number.isInteger(value)) {
          return { kind: 'raw_string', text: String(value) };
        }
        return {
          kind: 'sql',
          value: String(value),
        };
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (schemaCast) {
          const parsed = Number(trimmed);
          if (trimmed === '' || !Number.isFinite(parsed)) {
            throw castError('Number', spec.fieldKey, value);
          }
          if (spec.kind === 'bigint' && !/^-?\d+$/.test(trimmed)) {
            throw castError('Number', spec.fieldKey, value);
          }
          return {
            kind: 'sql',
            value:
              spec.kind === 'bigint'
                ? String(Math.trunc(parsed))
                : String(parsed),
          };
        }
        return { kind: 'raw_string', text: value };
      }
      if (schemaCast) {
        throw castError('Number', spec.fieldKey, value);
      }
      return { kind: 'raw_string', text: String(value) };
    }
    case 'boolean': {
      if (typeof value === 'boolean') {
        return { kind: 'sql', value };
      }
      if (schemaCast) {
        if (value === 'true' || value === 1)
          return { kind: 'sql', value: true };
        if (value === 'false' || value === 0)
          return { kind: 'sql', value: false };
        throw castError('Boolean', spec.fieldKey, value);
      }
      return { kind: 'raw_string', text: String(value) };
    }
    case 'timestamptz': {
      if (value instanceof Date) {
        return { kind: 'sql', value: value.toISOString() };
      }
      if (typeof value === 'string' || typeof value === 'number') {
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) {
          if (schemaCast) throw castError('Date', spec.fieldKey, value);
          return { kind: 'raw_string', text: String(value) };
        }
        return { kind: 'sql', value: d.toISOString() };
      }
      if (schemaCast) throw castError('Date', spec.fieldKey, value);
      return { kind: 'raw_string', text: String(value) };
    }
    case 'text': {
      return { kind: 'sql', value: String(value) };
    }
  }
}

function buildScalarEquality(
  spec: PgFilterFieldSpec,
  value: unknown,
  schemaCast: boolean,
): PgSqlFragment {
  const coerced = coerceScalarValue(spec, value, schemaCast);
  if (coerced.kind === 'null') {
    return buildNullCheck(spec);
  }
  if (coerced.kind === 'raw_string') {
    if (spec.rawKindCol && spec.rawJsonCol) {
      return pgSql`(${spec.rawKindCol} = 'string' AND ${spec.rawJsonCol} = to_jsonb(${coerced.text}::text))`;
    }
    if (spec.textCol) {
      return pgSql`${spec.textCol} = ${coerced.text}`;
    }
    if (spec.rawJsonCol) {
      return pgSql`${spec.rawJsonCol} = to_jsonb(${coerced.text}::text)`;
    }
    return pgSql`FALSE`;
  }

  let match: PgSqlFragment;
  switch (spec.kind) {
    case 'bigint':
      match = pgSql`${spec.colExpr} = ${coerced.value}::bigint`;
      break;
    case 'decimal':
      match = pgSql`${spec.colExpr} = ${coerced.value}::numeric`;
      break;
    case 'boolean':
      match = pgSql`${spec.colExpr} = ${coerced.value}::boolean`;
      break;
    case 'timestamptz':
      match = pgSql`${spec.colExpr} = ${coerced.value}::timestamptz`;
      break;
    default:
      match = pgSql`${spec.colExpr} = ${coerced.value}::text`;
      break;
  }

  const guards: PgSqlFragment[] = [match];
  if (spec.absentKeysCol) {
    guards.push(
      pgSql`NOT (${spec.fieldKey} = ANY(COALESCE(${spec.absentKeysCol}, '{}'::text[])))`,
    );
  }
  if (spec.isNullCol) {
    guards.push(pgSql`COALESCE(${spec.isNullCol}, FALSE) IS NOT TRUE`);
  }
  if (spec.rawKindCol) {
    const expectedKind =
      spec.kind === 'objectid'
        ? `'objectid'`
        : spec.kind === 'bigint' || spec.kind === 'decimal'
          ? `'number'`
          : null;
    if (expectedKind) {
      guards.push(
        pgSql`COALESCE(${spec.rawKindCol}, ${pgRaw(expectedKind)}) = ${pgRaw(expectedKind)}`,
      );
    } else {
      guards.push(
        pgSql`COALESCE(${spec.rawKindCol}, '') NOT IN ('string', 'null')`,
      );
    }
  } else if (
    (spec.kind === 'bigint' || spec.kind === 'decimal') &&
    spec.rawJsonCol
  ) {
    guards.push(pgSql`${spec.rawJsonCol} IS NULL`);
  }
  return guards.length === 1 ? guards[0] : pgSql`(${pgJoin(guards, ' AND ')})`;
}

function buildRangeComparison(
  spec: PgFilterFieldSpec,
  op: '$gt' | '$gte' | '$lt' | '$lte',
  value: unknown,
  schemaCast: boolean,
): PgSqlFragment {
  const coerced = coerceScalarValue(spec, value, schemaCast);
  if (coerced.kind === 'null' || coerced.kind === 'raw_string') {
    return pgSql`FALSE`;
  }
  const opSql =
    op === '$gt'
      ? pgRaw('>')
      : op === '$gte'
        ? pgRaw('>=')
        : op === '$lt'
          ? pgRaw('<')
          : pgRaw('<=');
  const castSql =
    spec.kind === 'bigint'
      ? pgSql`${coerced.value}::bigint`
      : spec.kind === 'decimal'
        ? pgSql`${coerced.value}::numeric`
        : spec.kind === 'timestamptz'
          ? pgSql`${coerced.value}::timestamptz`
          : pgSql`${coerced.value}::text`;
  const cmp = pgSql`(${spec.colExpr} IS NOT NULL AND ${spec.colExpr} ${opSql} ${castSql})`;
  if (spec.absentKeysCol) {
    return pgSql`(${cmp} AND NOT (${spec.fieldKey} = ANY(COALESCE(${spec.absentKeysCol}, '{}'::text[]))))`;
  }
  return cmp;
}

function compileRegexOperand(
  spec: PgFilterFieldSpec,
  patternOrRegex: string | RegExp,
  options?: string,
): PgSqlFragment {
  let pattern: string;
  let ignoreCase: boolean;
  if (patternOrRegex instanceof RegExp) {
    pattern = patternOrRegex.source;
    ignoreCase =
      patternOrRegex.ignoreCase || String(options ?? '').includes('i');
  } else {
    pattern = String(patternOrRegex);
    ignoreCase = String(options ?? '').includes('i');
  }
  const pgPattern = jsRegexToPgPattern(pattern);
  const targetExpr =
    spec.kind === 'text' ? spec.colExpr : pgSql`${spec.colExpr}::text`;
  const rx = ignoreCase
    ? pgSql`${targetExpr} ~* ${pgPattern}`
    : pgSql`${targetExpr} ~ ${pgPattern}`;
  const guards: PgSqlFragment[] = [pgSql`${spec.colExpr} IS NOT NULL`, rx];
  if (spec.absentKeysCol) {
    guards.push(
      pgSql`NOT (${spec.fieldKey} = ANY(COALESCE(${spec.absentKeysCol}, '{}'::text[])))`,
    );
  }
  if (spec.isNullCol) {
    guards.push(pgSql`COALESCE(${spec.isNullCol}, FALSE) IS NOT TRUE`);
  }
  return pgSql`(${pgJoin(guards, ' AND ')})`;
}

function compileFieldCondition(
  spec: PgFilterFieldSpec,
  condition: unknown,
  schemaCast: boolean,
): PgSqlFragment {
  if (condition instanceof RegExp) {
    return compileRegexOperand(spec, condition);
  }
  if (!isPlainObject(condition)) {
    return buildScalarEquality(spec, condition, schemaCast);
  }

  const keys = Object.keys(condition);
  if (keys.length === 0) {
    throw new Error(`Empty operator object for filter field ${spec.fieldKey}`);
  }

  const parts: PgSqlFragment[] = [];

  if ('$regex' in condition) {
    const condObj = condition as Record<string, unknown>;
    parts.push(
      compileRegexOperand(
        spec,
        condObj['$regex'] as string | RegExp,
        condObj['$options'] as string | undefined,
      ),
    );
  }

  for (const [op, val] of Object.entries(condition)) {
    if (op === '$regex' || op === '$options') continue;
    switch (op) {
      case '$eq':
        parts.push(buildScalarEquality(spec, val, schemaCast));
        break;
      case '$ne':
        parts.push(pgSql`NOT (${buildScalarEquality(spec, val, schemaCast)})`);
        break;
      case '$in': {
        if (!Array.isArray(val)) {
          throw new Error(`$in requires an array for ${spec.fieldKey}`);
        }
        if (val.length === 0) {
          parts.push(pgSql`FALSE`);
        } else {
          const branches = val.map((item) =>
            item instanceof RegExp
              ? compileRegexOperand(spec, item)
              : buildScalarEquality(spec, item, schemaCast),
          );
          parts.push(pgSql`(${pgJoin(branches, ' OR ')})`);
        }
        break;
      }
      case '$nin': {
        if (!Array.isArray(val)) {
          throw new Error(`$nin requires an array for ${spec.fieldKey}`);
        }
        if (val.length > 0) {
          const exclusions = val.map((item) => {
            const inner =
              item instanceof RegExp
                ? compileRegexOperand(spec, item)
                : buildScalarEquality(spec, item, schemaCast);
            return pgSql`NOT (${inner})`;
          });
          parts.push(pgSql`(${pgJoin(exclusions, ' AND ')})`);
        }
        break;
      }
      case '$exists':
        parts.push(
          val
            ? pgSql`NOT (${buildNotExistsCheck(spec)})`
            : buildNotExistsCheck(spec),
        );
        break;
      case '$not': {
        let inner: PgSqlFragment;
        if (val instanceof RegExp) {
          inner = compileRegexOperand(spec, val);
        } else if (isPlainObject(val) && '$regex' in val) {
          const valObj = val as Record<string, unknown>;
          inner = compileRegexOperand(
            spec,
            valObj['$regex'] as string | RegExp,
            valObj['$options'] as string | undefined,
          );
        } else {
          inner = compileFieldCondition(spec, val, schemaCast);
        }
        parts.push(pgSql`NOT (${inner})`);
        break;
      }
      case '$gt':
      case '$gte':
      case '$lt':
      case '$lte':
        parts.push(buildRangeComparison(spec, op, val, schemaCast));
        break;
      default:
        throw new Error(
          `Unsupported filter operator ${op} on field ${spec.fieldKey}`,
        );
    }
  }

  return parts.length === 1 ? parts[0] : pgSql`(${pgJoin(parts, ' AND ')})`;
}

/**
 * Compiles a Mongo-shaped filter AST against an allowlisted column table.
 * Rejects any unmapped field or operator rather than interpolating identifiers.
 */
export function compileMongoFilterToPg(
  filter: Record<string, unknown>,
  fieldMap: ReadonlyMap<string, PgFilterFieldSpec>,
  options: { readonly schemaCast?: boolean } = {},
): PgSqlFragment {
  const schemaCast = options.schemaCast ?? false;
  const clauses: PgSqlFragment[] = [];

  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and') {
      if (!Array.isArray(value)) {
        throw new Error('$and filter value must be an array');
      }
      if (value.length > 0) {
        const sub = value.map((branch) =>
          compileMongoFilterToPg(
            branch as Record<string, unknown>,
            fieldMap,
            options,
          ),
        );
        clauses.push(pgSql`(${pgJoin(sub, ' AND ')})`);
      }
      continue;
    }
    if (key === '$or') {
      if (!Array.isArray(value)) {
        throw new Error('$or filter value must be an array');
      }
      if (value.length === 0) {
        clauses.push(pgSql`FALSE`);
      } else {
        const sub = value.map((branch) =>
          compileMongoFilterToPg(
            branch as Record<string, unknown>,
            fieldMap,
            options,
          ),
        );
        clauses.push(pgSql`(${pgJoin(sub, ' OR ')})`);
      }
      continue;
    }

    const spec = fieldMap.get(key);
    if (!spec) {
      throw new Error(`Unsupported filter field: ${key}`);
    }
    clauses.push(compileFieldCondition(spec, value, schemaCast));
  }

  if (clauses.length === 0) {
    return pgSql`TRUE`;
  }
  return clauses.length === 1
    ? clauses[0]
    : pgSql`(${pgJoin(clauses, ' AND ')})`;
}
