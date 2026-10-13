// A row's extras: the fields no typed column carries, which the sync bridge
// keeps either as canonical EJSON text (_extra_ejson) or, when text cannot
// carry one of them, all of them verbatim as BSON bytes in the _extra_bson
// envelope (packages/data-model/src/transform/fidelity.ts and codec.ts). A
// row never has both. Every $-prefixed or repeated top-level name is there.
import {
  BSON_TYPE,
  validateDocument,
  walkDocument,
  type BsonElement,
} from "../../../data-model/src/bson-walk.ts";
import { decodeValue, elementName, fromCanonicalEjson, isDbRefShaped, stringContent } from "./decode.ts";

/** A cell the bridge could not have written. Answering from it would be a guess, so the route answers 500. */
export class StoredValueError extends Error {
  /** Value-free by construction (field names and codes), so the 500 log line may carry it. */
  readonly logDetail: string;
  constructor(what: string) {
    super(`${what} is not in any shape the bridge writes`);
    this.name = "StoredValueError";
    this.logDetail = this.message;
  }
}

/** The envelope's field names (codec.ts ENVELOPE_NAMES): o order, x extras, i _id, v value. */
const ENVELOPE_FIELDS: ReadonlySet<number> = new Set([0x6f, 0x78, 0x69, 0x76]);
const EXTRAS_FIELD = 0x78;

/**
 * The extras as the envelope's `x` binary holds them: one BSON document of
 * the original elements in stored order, repeated names included. null for
 * a NULL cell or an envelope without `x`. Anything but the bridge's envelope
 * (codec.ts readEnvelope: binary fields o, x, i and v, each at most once,
 * subtype 0, the extras a well-formed document) is refused.
 */
export function envelopeExtras(cell: unknown): Uint8Array | null {
  if (cell === null || cell === undefined) return null;
  if (!(cell instanceof Uint8Array)) throw new StoredValueError("_extra_bson");
  let extras: Uint8Array | null = null;
  try {
    validateDocument(cell);
    const seen = new Set<number>();
    for (const field of walkDocument(cell)) {
      const name = cell[field.nameStart]!;
      if (
        field.type !== BSON_TYPE.binData ||
        cell[field.valueStart + 4] !== 0x00 ||
        field.nameEnd - field.nameStart !== 1 ||
        !ENVELOPE_FIELDS.has(name) ||
        seen.has(name)
      ) {
        throw new StoredValueError("_extra_bson");
      }
      seen.add(name);
      if (name === EXTRAS_FIELD) extras = cell.subarray(field.valueStart + 5, field.valueEnd);
    }
    if (extras !== null) validateDocument(extras);
  } catch (error) {
    if (error instanceof StoredValueError) throw error;
    // A BsonWalkError: bytes the bridge did not write.
    throw new StoredValueError("_extra_bson");
  }
  return extras;
}

/** One extra: its name and the value the driver decodes from it. */
export type ExtraField = { readonly name: string; readonly value: unknown };

/**
 * Every extra of a row in stored order, each decoded as the driver decodes
 * it. Decoding all of them throws where the driver's deserialize of the
 * whole document throws, which is what Nest's find() then answers.
 */
export function readExtras(extraEjson: string | null, extraBson: unknown): ExtraField[] {
  if (extraEjson !== null) {
    return Object.entries(JSON.parse(extraEjson) as Record<string, unknown>).map(([name, value]) => ({
      name,
      value: fromCanonicalEjson(value),
    }));
  }
  const extras = envelopeExtras(extraBson);
  if (extras === null) return [];
  return walkDocument(extras).map((el) => ({ name: elementName(extras, el), value: decodeValue(extras, el, 0) }));
}

/** The extras as lean() keeps them: bson assigns each element in turn, so the last of a repeated name wins. */
export function leanExtras(fields: readonly ExtraField[]): Map<string, unknown> {
  const lean = new Map<string, unknown>();
  for (const { name, value } of fields) lean.set(name, value);
  return lean;
}

/**
 * Whether the driver hands lean() this row's document as a DBRef (bson
 * deserializer allowedDBRefKeys, then isDBRefLike), which has none of its
 * fields. Every root $-name is an extra, so the extras alone decide.
 */
export function isRootDbRef(fields: readonly ExtraField[]): boolean {
  return isDbRefShaped(
    fields.map((field) => field.name),
    Object.fromEntries(leanExtras(fields)),
  );
}

const UTF8 = new TextEncoder();

/** The top-level elements of a BSON document called `name`, in stored order, compared byte for byte. */
export function elementsNamed(bytes: Uint8Array, name: string): BsonElement[] {
  const want = UTF8.encode(name);
  return walkDocument(bytes).filter(
    (el) => el.nameEnd - el.nameStart === want.length && want.every((byte, i) => bytes[el.nameStart + i] === byte),
  );
}

/**
 * Mongo's equality { field: text } on one stored value, read from the bytes
 * without decoding anything else (the server never validates UTF-8): the
 * same string, or a symbol of it, or an array holding either at its top
 * level. A nested array does not count.
 */
export function bsonEqualsText(bytes: Uint8Array, el: BsonElement, text: string): boolean {
  const want = UTF8.encode(text);
  const same = (item: BsonElement) => {
    if (item.type !== BSON_TYPE.string && item.type !== BSON_TYPE.symbol) return false;
    const content = stringContent(bytes, item);
    return content.length === want.length && content.every((byte, i) => byte === want[i]);
  };
  if (el.type === BSON_TYPE.array) return walkDocument(bytes, el.valueStart, 1).some(same);
  return same(el);
}
