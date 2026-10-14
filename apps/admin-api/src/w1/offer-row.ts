// A catalog.offers row as the document the Mongo driver hands Mongoose for
// it: bson 7.3.1 deserialize with the driver's defaults (promoteValues,
// promoteLongs, UTF-8 validated), keys in stored order. The serializer
// (./offer-json.ts) takes it from here. The statement and its columns are
// packages/db/src/ddl/offers-by-ids.ts; this module only decodes the row, so
// the fetch (W1 S4a's SECURITY DEFINER read, which returns the same
// columns) is OFFERS_BY_IDS_SQL alone.
//
// It mirrors the sync bridge's own decoder for a root row
// (packages/data-model/src/transform/codec.ts: decodeSlot :733-842,
// nullsOf :1220-1238, checkExtras :1281-1306, decodeFields :1308-1382) and
// refuses, with a 500, every row that decoder would refuse: a row the bridge
// could not have written is never read as a guess. Each value is decoded as
// the driver decodes it (packages/workers-kernel/src/bson): a value the
// driver refuses is Nest's 500 too.
import { BSON_TYPE, walkDocument } from "../../../../packages/data-model/src/bson-walk.ts";
import { OFFER_SLOTS, type OfferSlotKind } from "../../../../packages/db/src/ddl/offers-by-ids.ts";
import { W1_READS } from "../../../../packages/db/src/ddl/w1-reads.ts";
import { BsonOpaque, fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { envelopeExtras, isRootDbRef, readExtras, StoredValueError, type ExtraField } from "../../../../packages/workers-kernel/src/bson/extras.ts";

/**
 * offerModel.find({ _id: { $in: ids } }): $1 is the ids, lower-cased. The
 * call of catalog.offers__by_ids, the SECURITY DEFINER function that runs
 * packages/db's OFFERS_BY_IDS_SQL verbatim and returns its columns in its
 * order (W1 S4a; admin_rw holds EXECUTE on it and no grant on the table).
 */
export const OFFERS_BY_IDS_SQL = W1_READS.offersByIds.call;

/** One row of OFFERS_BY_IDS_SQL. */
export type OfferRow = Readonly<Record<string, unknown>> & { readonly id: string };

// ------------------------------------------------------------------ the envelope

type Envelope = { readonly order: readonly number[] | undefined; readonly carriesId: boolean; readonly holdsExtras: boolean };

/** The order envelope's tokens, whether it carries the _id (a non-ObjectId key), and whether it holds the extras. */
function envelopeOf(cell: unknown): Envelope {
  // Validates the envelope as the bridge writes it (o, x, i, v: binary subtype 0, each once), or refuses with a 500.
  const holdsExtras = envelopeExtras(cell) !== null;
  if (cell === null || cell === undefined) return { order: undefined, carriesId: false, holdsExtras };
  const bytes = cell as Uint8Array;
  let order: number[] | undefined;
  let carriesId = false;
  for (const field of walkDocument(bytes)) {
    const name = String.fromCharCode(bytes[field.nameStart]!);
    const payload = bytes.subarray(field.valueStart + 5, field.valueEnd);
    if (name === "o") {
      if (payload.length % 4 !== 0) throw new StoredValueError("catalog.offers._extra_bson");
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      order = Array.from({ length: payload.length / 4 }, (_, i) => view.getUint32(i * 4, true));
    } else if (name === "i") {
      carriesId = true;
    } else if (name === "v") {
      // A child array element's value: never on a root row.
      throw new StoredValueError("catalog.offers._extra_bson");
    }
  }
  return { order, carriesId, holdsExtras };
}

// ------------------------------------------------------------------ the slots

/** A slot that holds nothing here: the field is missing, or its element sits in the extras. */
const ABSENT: unique symbol = Symbol("absent");
type Typed = { readonly value: unknown } | typeof ABSENT;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;
const INTEGER_TEXT = /^-?(?:0|[1-9]\d*)$/;
/** PG numeric_out text: digits, an optional fraction, never an exponent. */
const NUMERIC_TEXT = /^-?\d+(?:\.\d+)?$/;
const NON_FINITE = /^(?:NaN|-?Infinity)$/;
const INT32 = 2 ** 31;
const INT64 = 2n ** 63n;
/** bson's promoteLongs keeps a Long within ±2^53 as a number. */
const JS_INT = 2n ** 53n;

function refuse(field: string): never {
  throw new StoredValueError(`catalog.offers.${field}`);
}

const stringCell = (row: OfferRow, column: string, field: string): string | null => {
  const cell = row[column] ?? null;
  if (cell !== null && typeof cell !== "string") refuse(field);
  return cell;
};

/** A numeric slot's text as the BSON type its tag names, decoded as the driver decodes it. */
function numericValue(text: string, tag: unknown, negZero: unknown, field: string): unknown {
  if (negZero !== null && negZero !== false && !(negZero === true && tag === BSON_TYPE.double)) refuse(field);
  switch (tag) {
    case BSON_TYPE.double: {
      if (NON_FINITE.test(text)) return Number(text);
      if (!NUMERIC_TEXT.test(text)) refuse(field);
      const value = Number(text);
      if (!Number.isFinite(value)) refuse(field);
      if (negZero === true) return value === 0 ? -0 : refuse(field);
      return value;
    }
    case BSON_TYPE.int: {
      const value = Number(text);
      if (!INTEGER_TEXT.test(text) || value < -INT32 || value >= INT32) refuse(field);
      return value;
    }
    case BSON_TYPE.long: {
      if (!INTEGER_TEXT.test(text)) refuse(field);
      const value = BigInt(text);
      if (value < -INT64 || value >= INT64) refuse(field);
      return value <= JS_INT && value >= -JS_INT ? Number(value) : new BsonOpaque("Long", value.toString());
    }
    case BSON_TYPE.decimal:
      // The bridge keeps a Decimal128 here only when PG prints its own text (codec.ts decimalText).
      if (!NUMERIC_TEXT.test(text) && !NON_FINITE.test(text)) refuse(field);
      return new BsonOpaque("Decimal128", text);
    default:
      return refuse(field);
  }
}

type SlotRead = { readonly typed: Typed; readonly inExtras: boolean };

const absent = (inExtras = false): SlotRead => ({ typed: ABSENT, inExtras });
const held = (value: unknown): SlotRead => ({ typed: { value }, inExtras: false });

/** One slot's value from its cells (codec.ts decodeSlotCells), or ABSENT. */
function readSlot(row: OfferRow, name: string, kind: OfferSlotKind, nulls: ReadonlySet<string>): SlotRead {
  const nullOrAbsent = (): SlotRead => (nulls.has(name) ? held(null) : absent());
  // _null_present names a field whose value cell is NULL (codec.ts nullsOf).
  const notNull = <T>(cell: T): T => (nulls.has(name) ? refuse(name) : cell);
  switch (kind) {
    case "id":
      if (typeof row.id !== "string" || !OBJECT_ID_HEX.test(row.id)) refuse("id");
      return held(new BsonOpaque("ObjectId", row.id));
    case "integer": {
      const cell = row[name] ?? null;
      if (cell === null) return nullOrAbsent();
      if (typeof notNull(cell) !== "number" || !Number.isInteger(cell) || (cell as number) < -INT32 || (cell as number) >= INT32) refuse(name);
      return held(cell);
    }
    case "text": {
      const cell = stringCell(row, name, name);
      return cell === null ? nullOrAbsent() : held(notNull(cell));
    }
    case "boolean": {
      const cell = row[name] ?? null;
      if (cell === null) return nullOrAbsent();
      if (typeof notNull(cell) !== "boolean") refuse(name);
      return held(cell);
    }
    case "objectId": {
      const cell = stringCell(row, name, name);
      if (cell === null) return nullOrAbsent();
      if (!OBJECT_ID_HEX.test(notNull(cell))) refuse(name);
      return held(new BsonOpaque("ObjectId", cell));
    }
    case "timestamptz": {
      const cell = stringCell(row, `${name}__ms`, name);
      if (cell === null) return nullOrAbsent();
      if (!INTEGER_TEXT.test(notNull(cell))) refuse(name);
      // Outside the JS range this is an Invalid Date, as bson's is.
      return held(new Date(Number(cell)));
    }
    case "numeric": {
      const text = stringCell(row, name, name);
      const tag = row[`${name}__t`] ?? null;
      if (text === null) {
        if (nulls.has(name)) return tag === BSON_TYPE.null ? held(null) : refuse(name);
        // A tag with no value: the element sits in the extras (a value of another type).
        return absent(tag !== null);
      }
      return held(numericValue(notNull(text), tag, row[`${name}_neg_zero`] ?? null, name));
    }
    case "structured": {
      const ejson = stringCell(row, `${name}_ejson`, name);
      const state = row[`${name}_state`] ?? null;
      if (state === "missing" || state === "null") {
        if (ejson !== null) refuse(name);
        return state === "null" ? held(null) : absent();
      }
      if (state !== "empty" && state !== "value") return refuse(name);
      // 'empty' or 'value' with no text: the element sits in the extras.
      return ejson === null ? absent(true) : held(fromCanonicalEjson(JSON.parse(ejson)));
    }
  }
}

/** The kinds whose explicit null _null_present records (codec.ts nullTrackedColumn). */
const NULL_TRACKED: ReadonlySet<OfferSlotKind> = new Set(["integer", "text", "boolean", "objectId", "timestamptz", "numeric"]);
const SLOT_KINDS: ReadonlyMap<string, OfferSlotKind> = new Map(OFFER_SLOTS);

/** _null_present: each name a null-tracked slot, listed once (its value cell NULL is checked by readSlot). */
function nullsOf(row: OfferRow): ReadonlySet<string> {
  const present = row._null_present ?? [];
  if (!Array.isArray(present)) refuse("_null_present");
  const nulls = new Set<string>();
  for (const name of present as unknown[]) {
    const kind = typeof name === "string" ? SLOT_KINDS.get(name) : undefined;
    if (kind === undefined || !NULL_TRACKED.has(kind) || nulls.has(name as string)) refuse("_null_present");
    nulls.add(name as string);
  }
  return nulls;
}

// ------------------------------------------------------------------ the document

/** bson's assignValue: a "__proto__" element becomes an own key, never the prototype. */
function assign(target: Record<string, unknown>, name: string, value: unknown): void {
  if (name === "__proto__") Object.defineProperty(target, name, { value, writable: true, enumerable: true, configurable: true });
  else target[name] = value;
}

/** A decoded row: the document, or why Nest's answer for it cannot be reproduced (503). */
export type DecodedOffer =
  | { readonly id: string; readonly lean: Record<string, unknown>; readonly notPortable?: undefined }
  | { readonly id: string; readonly lean?: undefined; readonly notPortable: string };

/**
 * The document the driver deserializes from this row's stored BSON. Throws
 * (500) where the bridge's decoder or the driver would; a document Nest's
 * query cannot be matched to exactly comes back as `notPortable`.
 */
export function decodeOfferRow(row: OfferRow): DecodedOffer {
  const { order, carriesId, holdsExtras } = envelopeOf(row._extra_bson);
  // catalog.offers keys rows by ObjectId hex (its CHECK), and the bridge refuses an _id of another
  // type whose text would share that key (codec.ts "id-ambiguous"): it never writes the envelope's _id here.
  if (carriesId) refuse("_extra_bson");
  const ejson = stringCell(row, "_extra_ejson", "_extra_ejson");
  // A row never keeps its extras both as text and as bytes (codec.ts decodeExtras).
  if (ejson !== null && holdsExtras) refuse("_extra_ejson");
  const extras: ExtraField[] = readExtras(ejson, row._extra_bson);
  const nulls = nullsOf(row);
  const slots = OFFER_SLOTS.map(([name, kind]) => readSlot(row, name, kind, nulls));

  // Every element sits in one place (codec.ts checkExtras).
  const counts = new Map<string, number>();
  for (const { name } of extras) counts.set(name, (counts.get(name) ?? 0) + 1);
  slots.forEach((slot, index) => {
    const [name, kind] = OFFER_SLOTS[index]!;
    const count = counts.get(name) ?? 0;
    if ((slot.typed !== ABSENT && count > 0 && kind !== "id") || (slot.typed === ABSENT && slot.inExtras && count !== 1)) refuse(name);
  });

  // The elements in stored order (codec.ts decodeFields).
  const elements: { readonly name: string; readonly value: unknown }[] = [];
  const typedCount = slots.filter((slot) => slot.typed !== ABSENT).length;
  if (order === undefined) {
    slots.forEach((slot, index) => {
      if (slot.typed !== ABSENT) elements.push({ name: OFFER_SLOTS[index]![0], value: slot.typed.value });
    });
    elements.push(...extras);
  } else {
    const used = new Set<number>();
    let next = 0;
    for (const token of order) {
      if (token === 0) {
        const extra = extras[next];
        if (extra === undefined) refuse("_extra_bson");
        elements.push(extra);
        next += 1;
        continue;
      }
      const slot = slots[token - 1];
      if (slot === undefined || slot.typed === ABSENT || used.has(token)) refuse("_extra_bson");
      used.add(token);
      elements.push({ name: OFFER_SLOTS[token - 1]![0], value: slot.typed.value });
    }
    if (next !== extras.length || used.size !== typedCount) refuse("_extra_bson");
  }

  // The driver hands a DBRef-shaped root over as a DBRef, which has none of the offer's fields.
  if (isRootDbRef(extras)) return { id: row.id, notPortable: "root-dbref" };
  // A repeated _id: the driver keeps the last, which is not the row's key.
  if ((counts.get("_id") ?? 0) > 0) return { id: row.id, notPortable: "repeated-id" };

  const lean: Record<string, unknown> = {};
  for (const { name, value } of elements) assign(lean, name, value);
  return { id: row.id, lean };
}
