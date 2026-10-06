// One row as a line of COPY text format (#3022, PostgreSQL 18 "COPY", Text
// Format). Columns are tab-separated in catalog order; an absent or null
// cell is \N; backslash, newline, carriage return and tab are escaped. Each
// cell must already have the JS type the D2 codec gives its column type
// (packages/data-model/src/transform/rows.ts); nothing is coerced, so a
// mismatch is a CopyTextError naming the column, never the value.
//
// - double precision: the shortest round-trip text (String), with '-0',
//   'NaN', 'Infinity' and '-Infinity' kept;
// - timestamptz: a bigint of Unix microseconds, written as an ISO UTC time
//   with six fractional digits and ' BC' for years before 1 AD, inside PG's
//   range (4714-11-24 BC to 294276-12-31);
// - bytea: '\x' plus lowercase hex;
// - text[]: an array literal with every element double-quoted.
// Postgres text cannot hold NUL, so a NUL in any text-like cell is refused
// with 'copy-nul' instead of being cut or replaced.

import type { PgCell } from "../../../packages/data-model/src/transform/rows.ts";
import type { CatalogColumn, PgColumnType } from "./ports/types.ts";

type CopyTextErrorCode = "copy-nul" | "cell-type" | "cell-range";

/** The message is the code and the column name; never a value. */
class CopyTextError extends Error {
  readonly code: CopyTextErrorCode;
  readonly column: string;

  constructor(code: CopyTextErrorCode, column: string) {
    super(`${code} at ${column}`);
    this.name = "CopyTextError";
    this.code = code;
    this.column = column;
  }
}

const NULL_MARKER = "\\N";

/** PG17 timestamptz bounds in Unix microseconds (datatype/timestamp.h, shifted from 2000-01-01). */
const PG_MIN_MICROS = -210_866_803_200_000_000n;
const PG_END_MICROS = 9_224_318_016_000_000_000n;
const MICROS_PER_DAY = 86_400_000_000n;

const INT_RANGE: Readonly<Partial<Record<PgColumnType, readonly [bigint, bigint]>>> = {
  smallint: [-32768n, 32767n],
  integer: [-2147483648n, 2147483647n],
  bigint: [-9223372036854775808n, 9223372036854775807n],
};

function escapeText(value: string, column: string): string {
  if (value.includes("\u0000")) throw new CopyTextError("copy-nul", column);
  let out = "";
  let from = 0;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    let replacement: string | null = null;
    if (c === 0x5c) replacement = "\\\\";
    else if (c === 0x0a) replacement = "\\n";
    else if (c === 0x0d) replacement = "\\r";
    else if (c === 0x09) replacement = "\\t";
    if (replacement !== null) {
      out += value.slice(from, i) + replacement;
      from = i + 1;
    }
  }
  return from === 0 ? value : out + value.slice(from);
}

function integerText(cell: PgCell, type: PgColumnType, column: string): string {
  let value: bigint;
  if (typeof cell === "bigint") value = cell;
  else if (typeof cell === "number" && Number.isSafeInteger(cell)) value = BigInt(cell);
  else throw new CopyTextError("cell-type", column);
  const [min, max] = INT_RANGE[type]!;
  if (value < min || value > max) throw new CopyTextError("cell-type", column);
  return value.toString();
}

function doubleText(cell: PgCell, column: string): string {
  if (typeof cell !== "number") throw new CopyTextError("cell-type", column);
  if (Number.isNaN(cell)) return "NaN";
  if (cell === Infinity) return "Infinity";
  if (cell === -Infinity) return "-Infinity";
  if (Object.is(cell, -0)) return "-0";
  return String(cell);
}

const pad = (value: bigint | number, width: number) => value.toString().padStart(width, "0");

/** Floor division for bigints (toward negative infinity). */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}

/**
 * Proleptic Gregorian date of a day count from 1970-01-01, as astronomical
 * year (0 is 1 BC), month and day (H. Hinnant's civil_from_days).
 */
function civilFromDays(days: bigint): { year: bigint; month: number; day: number } {
  const z = days + 719_468n;
  const era = floorDiv(z, 146_097n);
  const doe = z - era * 146_097n;
  const yoe = (doe - doe / 1460n + doe / 36_524n - doe / 146_096n) / 365n;
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
  const mp = (5n * doy + 2n) / 153n;
  const day = Number(doy - (153n * mp + 2n) / 5n + 1n);
  const month = Number(mp < 10n ? mp + 3n : mp - 9n);
  const year = yoe + era * 400n + (month <= 2 ? 1n : 0n);
  return { year, month, day };
}

function timestamptzText(cell: PgCell, column: string): string {
  if (typeof cell !== "bigint") throw new CopyTextError("cell-type", column);
  if (cell < PG_MIN_MICROS || cell >= PG_END_MICROS) throw new CopyTextError("cell-range", column);
  const days = floorDiv(cell, MICROS_PER_DAY);
  const micros = cell - days * MICROS_PER_DAY;
  const { year, month, day } = civilFromDays(days);
  const seconds = micros / 1_000_000n;
  const fraction = micros % 1_000_000n;
  const bc = year <= 0n;
  const shown = bc ? 1n - year : year;
  return (
    `${pad(shown, 4)}-${pad(month, 2)}-${pad(day, 2)} ` +
    `${pad(seconds / 3600n, 2)}:${pad((seconds / 60n) % 60n, 2)}:${pad(seconds % 60n, 2)}.${pad(fraction, 6)}+00` +
    (bc ? " BC" : "")
  );
}

function arrayText(cell: PgCell, column: string): string {
  if (!Array.isArray(cell)) throw new CopyTextError("cell-type", column);
  const elements = (cell as readonly unknown[]).map((element) => {
    if (typeof element !== "string") throw new CopyTextError("cell-type", column);
    if (element.includes("\u0000")) throw new CopyTextError("copy-nul", column);
    return `"${element.replace(/[\\"]/g, "\\$&")}"`;
  });
  return escapeText(`{${elements.join(",")}}`, column);
}

function cellText(cell: PgCell, column: CatalogColumn): string {
  const name = column.name;
  switch (column.type) {
    case "text":
    case "json":
    case "jsonb":
      if (typeof cell !== "string") throw new CopyTextError("cell-type", name);
      return escapeText(cell, name);
    case "numeric":
      if (typeof cell === "bigint") return cell.toString();
      if (typeof cell !== "string" || cell === "") throw new CopyTextError("cell-type", name);
      return escapeText(cell, name);
    case "smallint":
    case "integer":
    case "bigint":
      return integerText(cell, column.type, name);
    case "double precision":
      return doubleText(cell, name);
    case "boolean":
      if (typeof cell !== "boolean") throw new CopyTextError("cell-type", name);
      return cell ? "t" : "f";
    case "timestamptz":
      return timestamptzText(cell, name);
    case "bytea":
      if (!(cell instanceof Uint8Array)) throw new CopyTextError("cell-type", name);
      // "\x" + hex; the backslash itself is escaped for COPY.
      return `\\\\x${Buffer.from(cell.buffer, cell.byteOffset, cell.byteLength).toString("hex")}`;
    case "text[]":
      return arrayText(cell, name);
  }
}

/**
 * The COPY text line (no trailing newline) of `cells` over `columns`, in
 * their order. Cells that name no column are the caller's concern: this
 * writes exactly the given columns.
 */
export function encodeCopyLine(
  cells: Readonly<Record<string, PgCell>>,
  columns: readonly CatalogColumn[],
): string {
  const fields = new Array<string>(columns.length);
  for (let i = 0; i < columns.length; i += 1) {
    const column = columns[i]!;
    const cell = Object.prototype.hasOwnProperty.call(cells, column.name) ? cells[column.name] : undefined;
    fields[i] = cell === undefined || cell === null ? NULL_MARKER : cellText(cell, column);
  }
  return fields.join("\t");
}
