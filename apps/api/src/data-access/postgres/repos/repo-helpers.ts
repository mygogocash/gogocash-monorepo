import type { TransactionToken } from '../../transaction.port';
import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgDirectExecutorOf,
  pgJoin,
  pgRaw,
  pgSql,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from '../pg-sql';

export type ColumnKind =
  | 'scalar'
  | 'jsonb'
  | 'bigint'
  | 'bigint[]'
  | 'decimal'
  | 'double'
  | 'text[]'
  | 'timestamptz'
  | 'timestamptz[]';

export interface ColumnSpec {
  readonly column: string;
  readonly kind: ColumnKind;
}

const VALID_IDENT = /^[a-z_][a-z0-9_]*$/;

function quoteIdent(ident: string): string {
  if (!VALID_IDENT.test(ident)) {
    throw new Error(`Invalid SQL column identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function encodeValue(kind: ColumnKind, value: unknown): PgSqlFragment {
  if (value === undefined || value === null) {
    return pgSql`${null}`;
  }
  switch (kind) {
    case 'jsonb': {
      const serialized = JSON.stringify(value);
      if (serialized === undefined) {
        return pgSql`${null}`;
      }
      return pgSql`${serialized}::jsonb`;
    }
    case 'bigint':
      return pgSql`${typeof value === 'bigint' ? value.toString() : value}::bigint`;
    case 'bigint[]': {
      const mapped = (value as ReadonlyArray<string | number | bigint>).map(
        (v) => (typeof v === 'bigint' ? v.toString() : String(v)),
      );
      return pgSql`${mapped}::bigint[]`;
    }
    case 'decimal':
      return pgSql`${typeof value === 'number' ? String(value) : value}::numeric`;
    case 'double':
      return pgSql`${typeof value === 'number' ? String(value) : value}::double precision`;
    case 'text[]':
      return pgSql`${value}::text[]`;
    case 'timestamptz':
      return pgSql`${value instanceof Date ? value.toISOString() : value}::timestamptz`;
    case 'timestamptz[]': {
      const mapped = (value as ReadonlyArray<Date | string>).map((v) =>
        v instanceof Date ? v.toISOString() : v,
      );
      return pgSql`${mapped}::timestamptz[]`;
    }
    case 'scalar':
    default:
      return pgSql`${value}`;
  }
}

/** Resolves the transaction-bound executor when `tx` is given, else `db`. */
export function executorFor(
  db: PgQueryExecutor,
  tx?: TransactionToken | null,
): PgQueryExecutor {
  return tx ? pgDirectExecutorOf(tx) : db;
}

/**
 * Builds a parameterized `INSERT INTO <table> (...) VALUES (...)` statement
 * over a whitelisted `ColumnSpec` list.
 */
function buildInsertSql(
  table: PgRawSql,
  specs: readonly ColumnSpec[],
  row: Record<string, unknown>,
): PgSqlFragment {
  const cols: string[] = [];
  const vals: PgSqlFragment[] = [];
  for (const spec of specs) {
    if (!Object.prototype.hasOwnProperty.call(row, spec.column)) continue;
    const rawVal = row[spec.column];
    if (rawVal === undefined) continue;
    cols.push(quoteIdent(spec.column));
    vals.push(encodeValue(spec.kind, rawVal));
  }
  if (cols.length === 0) {
    throw new Error('Cannot build INSERT with zero defined columns');
  }
  return pgSql`INSERT INTO ${table} (${pgRaw(cols.join(', '))}) VALUES (${pgJoin(vals, ', ')})`;
}

/**
 * Builds parameterized `<col> = <val>` assignment fragments for whitelisted
 * columns present on `patch` (excluding `id`).
 */
function buildSetClauses(
  specs: readonly ColumnSpec[],
  patch: Record<string, unknown>,
): PgSqlFragment[] {
  const sets: PgSqlFragment[] = [];
  for (const spec of specs) {
    if (spec.column === 'id') continue;
    if (!Object.prototype.hasOwnProperty.call(patch, spec.column)) continue;
    const rawVal = patch[spec.column];
    if (rawVal === undefined) continue;
    sets.push(
      pgSql`${pgRaw(quoteIdent(spec.column))} = ${encodeValue(spec.kind, rawVal)}`,
    );
  }
  return sets;
}

/**
 * Inserts a row via `buildInsertSql`. Inside a transaction, a unique violation
 * poisons `tx` and throws `DuplicateKeyError`; outside a transaction it returns
 * `'duplicate'`.
 */
export async function insertWithDuplicateOutcome(
  db: PgQueryExecutor,
  table: PgRawSql,
  specs: readonly ColumnSpec[],
  row: Record<string, unknown>,
  tx: TransactionToken | null,
): Promise<'inserted' | 'duplicate'> {
  const exec = executorFor(db, tx);
  try {
    await exec.execute(buildInsertSql(table, specs, row));
    return 'inserted';
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      if (tx) throw pgDirectDuplicateIn(tx, error);
      return 'duplicate';
    }
    throw error;
  }
}

/**
 * Executes an `UPDATE <table> SET ... WHERE <whereClause>` with `buildSetClauses`,
 * poisoning `tx` on `23505` if running inside a transaction. Returns `true`
 * when 1 row matched.
 */
export async function patchWhere(
  db: PgQueryExecutor,
  table: PgRawSql,
  whereClause: PgSqlFragment,
  specs: readonly ColumnSpec[],
  patch: Record<string, unknown>,
  tx: TransactionToken | null,
): Promise<boolean> {
  const sets = buildSetClauses(specs, patch);
  if (sets.length === 0) return false;
  const stmt = pgSql`UPDATE ${table} SET ${pgJoin(sets, ', ')} WHERE ${whereClause}`;
  const exec = executorFor(db, tx);
  try {
    return (await exec.execute(stmt)) === 1;
  } catch (error) {
    if (tx && isPgUniqueViolation(error)) {
      throw pgDirectDuplicateIn(tx, error);
    }
    throw error;
  }
}

/**
 * Patches a row by `id`, poisoning `tx` on `23505` if running inside a
 * transaction. Returns `true` when 1 row matched.
 */
export async function patchById(
  db: PgQueryExecutor,
  table: PgRawSql,
  id: string,
  specs: readonly ColumnSpec[],
  patch: Record<string, unknown>,
  tx: TransactionToken | null,
): Promise<boolean> {
  return patchWhere(db, table, pgSql`id = ${id}`, specs, patch, tx);
}
