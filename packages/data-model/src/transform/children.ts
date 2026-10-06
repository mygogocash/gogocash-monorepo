// Money arrays as child-table rows (D2, plan section 4): one row per array
// element, keyed (parent_id, ordinal), each element encoded by the same
// per-document codec against the child table's own slots. So
// usermycashbacks.balance[] lands in usermycashbacks__balance with its amount
// as numeric text, its own key order and its own extras.

import { BSON_TYPE, walkDocument, type BsonElement } from "../bson-walk.ts";
import { arrayBytes, documentBytes } from "./bson-bytes.ts";
import {
  decodeExtras,
  decodeFields,
  decodeSlot,
  encodeFields,
  encodeSlot,
  envelopeBytes,
  EXTRA_EJSON,
  NULL_PRESENT,
  nullsOf,
  readEnvelope,
  type BsonValue,
  type ChildCodec,
  type EncodeContext,
  type Envelope,
} from "./codec.ts";
import { EXTRA_BSON, type ChildModel } from "./model.ts";
import { TransformError, type PgCell, type PgRow } from "./rows.ts";

export const PARENT_ID = "parent_id";
const ORDINAL = "ordinal";

/** Array keys must be the bytes '0', '1', ... in order. */
function sequential(bytes: Uint8Array, items: readonly BsonElement[]): boolean {
  return items.every((item, index) => {
    const key = String(index);
    if (item.nameEnd - item.nameStart !== key.length) return false;
    for (let i = 0; i < key.length; i += 1) {
      if (bytes[item.nameStart + i] !== key.charCodeAt(i)) return false;
    }
    return true;
  });
}

function absentRow(child: ChildModel, cells: Record<string, PgCell>): void {
  for (const slot of child.slots) {
    for (const column of slot.columns) cells[column] = null;
  }
  cells[NULL_PRESENT] = [];
  cells[EXTRA_EJSON] = null;
}

function encodeItem(
  context: EncodeContext,
  child: ChildModel,
  item: BsonElement,
  ordinal: number,
  depth: number,
  at: string,
): PgRow {
  const s = context.s;
  const cells: Record<string, PgCell> = {
    [PARENT_ID]: context.idText,
    [ORDINAL]: ordinal,
  };
  const envelope: Envelope = {};
  const here = `${at}.${ordinal}`;
  const whole = (): void => {
    absentRow(child, cells);
    envelope.value = {
      type: item.type,
      value: s.bytes.slice(item.valueStart, item.valueEnd),
    };
  };
  if (child.scalarElement) {
    // A scalar element is the value itself, held by the one '*' slot; a
    // currency, if any, resolves from the root document.
    const nulls: string[] = [];
    const carried = encodeSlot(
      context,
      child.slots[0]!,
      item,
      cells,
      nulls,
      { start: 0, depth: 0, at: here },
      envelope,
    );
    cells[NULL_PRESENT] = nulls;
    cells[EXTRA_EJSON] = null;
    if (!carried) whole();
  } else if (item.type === BSON_TYPE.object) {
    const result = encodeFields(
      context,
      child.slots,
      cells,
      { start: item.valueStart, depth, at: here },
      envelope,
    );
    cells[EXTRA_EJSON] = result.extraEjson;
  } else {
    whole();
  }
  const bson = envelopeBytes(envelope);
  if (bson !== null) cells[EXTRA_BSON] = bson;
  return { table: child.table, cells };
}

function decodeItem(
  child: ChildModel,
  row: PgRow,
  parentId: string,
  at: string,
): BsonValue {
  const cells = row.cells;
  const envelope = readEnvelope(cells[EXTRA_BSON], at);
  // A child row never carries an _id envelope field: only the parent does.
  if (envelope.id !== undefined) throw new TransformError("bad-envelope", at);
  if (envelope.value !== undefined) return envelope.value;
  const context = {
    children: new Map<string, readonly PgRow[]>(),
    parentId,
    childCodec,
    id: undefined,
  };
  if (child.scalarElement) {
    const value = decodeSlot(
      child.slots[0]!,
      cells,
      nullsOf(child.slots, cells, at),
      context,
      at,
    );
    if (value === null) throw new TransformError("cell-value", at);
    return value;
  }
  const extras = decodeExtras(cells[EXTRA_EJSON], envelope, at);
  return {
    type: BSON_TYPE.object,
    value: documentBytes(
      decodeFields(child.slots, cells, extras, envelope.order, context, at),
    ),
  };
}

export const childCodec: ChildCodec = {
  encode(context, child, el, depth, at) {
    const items = walkDocument(context.s.bytes, el.valueStart, depth);
    if (!sequential(context.s.bytes, items)) return null;
    return items.map((item, ordinal) =>
      encodeItem(context, child, item, ordinal, depth + 1, at),
    );
  },
  decode(child, rows, parentId, at) {
    const ordered = [...rows].sort(
      (a, b) => Number(a.cells[ORDINAL]) - Number(b.cells[ORDINAL]),
    );
    const items = ordered.map((row, index) => {
      const here = `${at}.${index}`;
      if (row.table !== child.table) {
        throw new TransformError("child-table", here);
      }
      if (row.cells[ORDINAL] !== index) {
        throw new TransformError("child-ordinal", here);
      }
      if (row.cells[PARENT_ID] !== parentId) {
        throw new TransformError("child-parent", here);
      }
      return decodeItem(child, row, parentId, here);
    });
    return { type: BSON_TYPE.array, value: arrayBytes(items) };
  },
};
