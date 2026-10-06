// toMongo: D1 rows back to one raw BSON document (D2, plan section 4; the
// #3016 reverse mirror reuses it).
//
// It returns bytes, not a JS object: an object cannot hold duplicate names or
// invalid-UTF-8 names, and the extras keep both. Every typed value is still
// built through a bson wrapper class (bson-bytes wrapperValue). Derived cells
// (jsonb copies, money-text numerics, money subdocument copies and
// _ttl_expires_at) are ignored: the source columns are authoritative.

import { documentBytes } from "./bson-bytes.ts";
import { childCodec, PARENT_ID } from "./children.ts";
import {
  decodeExtras,
  decodeFields,
  EXTRA_EJSON,
  readEnvelope,
  type DecodeContext,
} from "./codec.ts";
import { EXTRA_BSON, type TransformModel } from "./model.ts";
import { TransformError, type PgRow, type PgRows } from "./rows.ts";

/**
 * The document the rows hold. Throws a TransformError for rows of another
 * table, a sub-millisecond timestamptz cell, a cell of the wrong JS type, a
 * _null_present list that breaks the D1 invariant, presence cells (a type
 * tag, a <f>_state) that contradict the value cells, child rows or extras
 * ('presence-mismatch'), key cells that do not name the envelope's _id or an
 * order record that does not match the cells.
 */
export function toMongo(model: TransformModel, rows: PgRows): Uint8Array {
  const parent = rows.parent;
  if (parent.table !== model.table) {
    throw new TransformError("table-mismatch", "");
  }
  const cells = parent.cells;
  const idSlot = model.slots[0]!;
  const idShape = idSlot.shape;
  const parentId =
    idShape.kind === "id" ? (cells[idShape.column] ?? null) : null;
  if (typeof parentId !== "string") {
    throw new TransformError("id-missing", "_id");
  }

  const children = new Map<string, PgRow[]>();
  for (const row of rows.children) {
    if (row.cells[PARENT_ID] !== parentId) {
      throw new TransformError("child-parent", "");
    }
    const group = children.get(row.table);
    if (group === undefined) children.set(row.table, [row]);
    else group.push(row);
  }
  const known = new Set(
    model.slots.flatMap((slot) =>
      slot.shape.kind === "children" ? [slot.shape.child.table] : [],
    ),
  );
  for (const table of children.keys()) {
    if (!known.has(table)) throw new TransformError("child-table", "");
  }

  const envelope = readEnvelope(cells[EXTRA_BSON], "");
  // 'v' belongs to child rows only.
  if (envelope.value !== undefined) {
    throw new TransformError("bad-envelope", "");
  }
  const context: DecodeContext = {
    children,
    parentId,
    childCodec,
    id: envelope.id,
  };
  const extras = decodeExtras(cells[EXTRA_EJSON], envelope, "");
  return documentBytes(
    decodeFields(model.slots, cells, extras, envelope.order, context, ""),
  );
}
