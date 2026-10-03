// Sort keys for COPY in primary-key order (#3022). A key is the row's primary
// key cells joined with U+0000, compared as UTF-8 bytes, which is what
// COLLATE "C" compares, so rows sorted by key land in the table in the order
// of its primary key index. Text key cells cannot hold NUL (Postgres text
// cannot), so the separator sorts below every character and a shorter cell
// sorts first, as in a composite index. An integer cell is written as a
// fixed-width offset decimal so its byte order is its numeric order.

import type { TransformModel } from "../../../packages/data-model/src/transform/model.ts";
import type { PgCell, PgRows } from "../../../packages/data-model/src/transform/rows.ts";
import type { PgColumnType } from "./ports/types.ts";

export const KEY_SEPARATOR = "\u0000";

const INT64_OFFSET = 1n << 63n;

class KeyError extends Error {
  readonly code: "key-cell";
  readonly column: string;

  constructor(column: string) {
    super(`key-cell at ${column}`);
    this.name = "KeyError";
    this.code = "key-cell";
    this.column = column;
  }
}

/** An integer as 20 decimal digits of (value + 2^63), so text order is numeric order. */
function integerKey(cell: PgCell, column: string): string {
  let value: bigint;
  if (typeof cell === "bigint") value = cell;
  else if (typeof cell === "number" && Number.isSafeInteger(cell)) value = BigInt(cell);
  else throw new KeyError(column);
  const shifted = value + INT64_OFFSET;
  if (shifted < 0n || shifted >= INT64_OFFSET * 2n) throw new KeyError(column);
  return shifted.toString().padStart(20, "0");
}

function cellKey(cell: PgCell | undefined, column: string, type: PgColumnType | "text"): string {
  if (type === "smallint" || type === "integer" || type === "bigint") return integerKey(cell ?? null, column);
  if (type !== "text" || typeof cell !== "string" || cell.includes(KEY_SEPARATOR)) throw new KeyError(column);
  return cell;
}

/**
 * The key of a row whose primary key is `primaryKey`, typed by `types`
 * (text and integer key columns only).
 */
export function keyOf(
  cells: Readonly<Record<string, PgCell>>,
  primaryKey: readonly string[],
  types: ReadonlyMap<string, PgColumnType>,
): string {
  return primaryKey
    .map((column) => cellKey(cells[column], column, types.get(column) ?? ("unknown" as PgColumnType)))
    .join(KEY_SEPARATOR);
}

/**
 * The parent row's key: its primary key cells, (id) or (id__t, id), joined
 * with U+0000. Equal to keyOf over the table's catalog primary key.
 */
export function rowKey(model: TransformModel, rows: PgRows): string {
  const id = model.slots[0]?.shape;
  if (id?.kind !== "id") throw new KeyError("id");
  const cells = rows.parent.cells;
  const parts = id.tag === null ? [] : [integerKey(cells[id.tag] ?? null, id.tag)];
  parts.push(cellKey(cells[id.column], id.column, "text"));
  return parts.join(KEY_SEPARATOR);
}

/**
 * Surrogates (D800-DFFF) sort after E000-FFFF in code point order but before
 * them in UTF-16 code unit order; this moves them up so code units compare
 * as code points, which is UTF-8 byte order.
 */
const fix = (unit: number) => (unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit);

/** Negative, zero or positive as `a` sorts before, with or after `b` in UTF-8 byte order. */
export function compareKeys(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return x >= 0xd800 && y >= 0xd800 ? fix(x) - fix(y) : x - y;
  }
  return a.length - b.length;
}
