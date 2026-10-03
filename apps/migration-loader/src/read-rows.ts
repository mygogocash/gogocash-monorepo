// Reading loaded rows back as the cells toPg wrote (#3022, the D3 verify).
//
// Every column is selected as text and decoded here, so the cells are exact
// whatever the driver: `decodeCell` is the inverse of the loader's COPY text
// encoding (src/copy-text.ts) as Postgres prints the stored value back. Two
// types need care:
//   - double precision prints the shortest exact text (extra_float_digits is
//     set to 1 for the scan), and keeps -0, NaN and the infinities;
//   - timestamptz is read as epoch microseconds through numeric, never
//     through float8 and never through a bigint cast: Postgres' latest
//     timestamptz (294276 AD) is past int64 epoch microseconds, so a bigint
//     cast fails with 22003 on a value toPg can write.
// text[] is parsed as a Postgres array literal, never as JSON.
//
// Errors carry a code and a column name, never a value.

import type { PgCell } from "../../../packages/data-model/src/transform/rows.ts";
import {
  quoteIdent,
  quoteTable,
  type CatalogColumn,
  type LoaderPort,
  type PgColumnType,
  type QualifiedTable,
} from "./ports/types.ts";

export type ReadRowsErrorCode =
  | "cell-text"
  | "array-literal"
  | "array-null"
  | "column-type"
  | "order-column"
  | "batch";

/** A cell or option this module cannot read. Names only, never a value. */
export class ReadRowsError extends Error {
  readonly code: ReadRowsErrorCode;
  readonly column: string | null;

  constructor(code: ReadRowsErrorCode, column?: string) {
    super(column === undefined ? code : `${code}: ${column}`);
    this.name = "ReadRowsError";
    this.code = code;
    this.column = column ?? null;
  }
}

const INTEGER = /^-?(?:0|[1-9][0-9]*)$/;
const SMALLINT_MIN = -32_768;
const SMALLINT_MAX = 32_767;
const INT_MIN = -2_147_483_648;
const INT_MAX = 2_147_483_647;
const DOUBLE = /^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i;

function wholeNumber(text: string, min: number, max: number): number {
  if (!INTEGER.test(text)) throw new ReadRowsError("cell-text");
  const value = Number(text);
  if (value < min || value > max) throw new ReadRowsError("cell-text");
  return value;
}

function doubleOf(text: string): number {
  switch (text) {
    case "NaN":
      return Number.NaN;
    case "Infinity":
      return Number.POSITIVE_INFINITY;
    case "-Infinity":
      return Number.NEGATIVE_INFINITY;
  }
  if (!DOUBLE.test(text)) throw new ReadRowsError("cell-text");
  // Number("-0") is -0, which is the cell toPg wrote for a Double -0.
  return Number(text);
}

function byteaOf(text: string): Uint8Array {
  if (!text.startsWith("\\x") || text.length % 2 !== 0) {
    throw new ReadRowsError("cell-text");
  }
  const hex = text.slice(2);
  if (!/^[0-9a-f]*$/i.test(hex)) throw new ReadRowsError("cell-text");
  return new Uint8Array(Buffer.from(hex, "hex"));
}

/**
 * A one-dimensional Postgres array literal as Postgres prints it:
 * `{a,"b c","\"q\"",""}`. A quoted element takes backslash escapes; an
 * unquoted NULL is a null element, which a text[] cell never holds.
 */
export function parseTextArray(text: string): string[] {
  if (text.length < 2 || text[0] !== "{" || text[text.length - 1] !== "}") {
    throw new ReadRowsError("array-literal");
  }
  const out: string[] = [];
  const end = text.length - 1;
  let at = 1;
  if (at === end) return out;
  for (;;) {
    let value = "";
    if (text[at] === '"') {
      at += 1;
      for (;;) {
        if (at >= end) throw new ReadRowsError("array-literal");
        const ch = text[at]!;
        if (ch === "\\") {
          if (at + 1 >= end) throw new ReadRowsError("array-literal");
          value += text[at + 1];
          at += 2;
        } else if (ch === '"') {
          at += 1;
          break;
        } else {
          value += ch;
          at += 1;
        }
      }
    } else {
      const start = at;
      while (at < end && text[at] !== ",") {
        const ch = text[at]!;
        if (ch === '"' || ch === "{" || ch === "}") {
          throw new ReadRowsError("array-literal");
        }
        if (ch === "\\") {
          if (at + 1 >= end) throw new ReadRowsError("array-literal");
          value += text[at + 1];
          at += 2;
          continue;
        }
        value += ch;
        at += 1;
      }
      if (at === start) throw new ReadRowsError("array-literal");
      if (text.slice(start, at).toUpperCase() === "NULL") {
        throw new ReadRowsError("array-null");
      }
    }
    out.push(value);
    if (at === end) return out;
    if (text[at] !== ",") throw new ReadRowsError("array-literal");
    at += 1;
  }
}

/**
 * The cell toPg wrote, from the text `selectExpression` reads back. Throws a
 * ReadRowsError (code only) for text the type cannot hold.
 */
export function decodeCell(text: string | null, type: PgColumnType): PgCell {
  if (text === null) return null;
  if (typeof text !== "string") throw new ReadRowsError("cell-text");
  switch (type) {
    case "text":
    case "numeric":
    case "json":
    case "jsonb":
      return text;
    case "smallint":
      return wholeNumber(text, SMALLINT_MIN, SMALLINT_MAX);
    case "integer":
      return wholeNumber(text, INT_MIN, INT_MAX);
    case "bigint":
    case "timestamptz":
      if (!INTEGER.test(text)) throw new ReadRowsError("cell-text");
      return BigInt(text);
    case "double precision":
      return doubleOf(text);
    case "boolean":
      if (text === "true" || text === "t") return true;
      if (text === "false" || text === "f") return false;
      throw new ReadRowsError("cell-text");
    case "bytea":
      return byteaOf(text);
    case "text[]":
      return parseTextArray(text);
    default:
      throw new ReadRowsError("column-type");
  }
}

/**
 * The SELECT expression that reads a column as text `decodeCell` inverts:
 * `col::text`, or for timestamptz the epoch microseconds, exact through
 * numeric: `trunc(EXTRACT(EPOCH FROM col) * 1000000)::text`.
 */
export function selectExpression(column: CatalogColumn): string {
  const name = quoteIdent(column.name);
  return column.type === "timestamptz"
    ? `trunc(EXTRACT(EPOCH FROM ${name}) * 1000000)::text`
    : `${name}::text`;
}

/** The scanned table's alias in the cursor query. */
const SOURCE = "scan_source";

/** An ORDER BY term: the column in its own order, text in byte order (COLLATE "C"). */
function orderExpression(
  name: string,
  byName: ReadonlyMap<string, CatalogColumn>,
): string {
  const column = byName.get(name);
  if (column === undefined) throw new ReadRowsError("order-column", name);
  // Qualified, because an unqualified ORDER BY name binds to the output
  // column of that name first, which is the ::text cast: integers would
  // then sort as text.
  const ident = `${SOURCE}.${quoteIdent(name)}`;
  return column.type === "text" ? `${ident} COLLATE "C"` : ident;
}

/** Scans in progress per port session, so nested scans share one transaction. */
const sessions = new WeakMap<LoaderPort, { depth: number }>();
let cursorSequence = 0;

/**
 * The rows of `table` in `orderBy` order, decoded into cells, `batch` at a
 * time through DECLARE CURSOR and FETCH in one REPEATABLE READ, READ ONLY
 * transaction. Scans started while another is open on the same port share
 * its transaction and snapshot, so a merge over several tables sees one
 * consistent state; the last scan to finish ends the transaction. A text
 * column orders by COLLATE "C" (UTF-8 byte order) and an integer column
 * numerically, which is the order of keys.ts compareKeys over rowKey.
 */
export async function* scanTable(
  port: LoaderPort,
  table: QualifiedTable,
  columns: readonly CatalogColumn[],
  orderBy: readonly string[],
  batch = 5000,
): AsyncGenerator<Readonly<Record<string, PgCell>>> {
  if (!Number.isSafeInteger(batch) || batch < 1 || batch > 1_000_000) {
    throw new ReadRowsError("batch");
  }
  const byName = new Map(columns.map((column) => [column.name, column]));
  const order = orderBy.map((name) => orderExpression(name, byName));
  const select = columns
    .map((column) => `${selectExpression(column)} AS ${quoteIdent(column.name)}`)
    .join(", ");
  cursorSequence += 1;
  const cursor = `migration_loader_scan_${cursorSequence}`;

  let session = sessions.get(port);
  if (session === undefined) {
    session = { depth: 0 };
    sessions.set(port, session);
    await port.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    // Exact text for doubles and hex for bytea, whatever the role's defaults.
    await port.exec("SET LOCAL extra_float_digits = 1");
    await port.exec("SET LOCAL bytea_output = 'hex'");
  }
  session.depth += 1;
  let finished = false;
  try {
    await port.exec(
      `DECLARE ${cursor} NO SCROLL CURSOR FOR SELECT ${select} FROM ${quoteTable(table)} AS ${SOURCE}${order.length === 0 ? "" : ` ORDER BY ${order.join(", ")}`}`,
    );
    for (;;) {
      const rows = await port.query(`FETCH FORWARD ${batch} FROM ${cursor}`);
      for (const row of rows) {
        const cells: Record<string, PgCell> = {};
        for (const column of columns) {
          try {
            cells[column.name] = decodeCell(row[column.name] ?? null, column.type);
          } catch (error) {
            if (error instanceof ReadRowsError) {
              throw new ReadRowsError(error.code, column.name);
            }
            throw error;
          }
        }
        yield cells;
      }
      if (rows.length < batch) break;
    }
    await port.exec(`CLOSE ${cursor}`);
    finished = true;
  } finally {
    session.depth -= 1;
    if (session.depth === 0) {
      sessions.delete(port);
      await port.exec(finished ? "COMMIT" : "ROLLBACK");
    }
  }
}
