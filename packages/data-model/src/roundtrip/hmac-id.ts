// Per-run HMAC ids for the roundtrip report (#3025, plan section 14.1): the
// only form in which a document id may leave a run.
//
// The id is `hmac:<64 hex>` = HMAC-SHA-256(runKey, canonical id), with the
// canonical id spelled exactly as the census spells it
// (scripts/migration/lib/hmac-ids.mjs): `<BSON type name>:<hex>`, where the
// hex is the UTF-8 content of a string, symbol or javascript value (no length
// prefix, no NUL) and the raw value bytes of any other type, so an ObjectId is
// its usual 24-hex spelling. The type name keeps ObjectId("x") and the string
// "x" apart, as Mongo does.
//
// The run key is 32 random bytes held in a closure. Nothing returns, prints
// or stores it, so an id cannot be recomputed once the run ends.

import { createHmac, randomBytes } from "node:crypto";

import { BSON_TYPE, walkDocument, type BsonElement } from "../bson-walk.ts";

const RUN_KEY_BYTES = 32;
const ID_NAME = [0x5f, 0x69, 0x64]; // "_id"
const STRING_LIKE: ReadonlySet<number> = new Set([
  BSON_TYPE.string,
  BSON_TYPE.symbol,
  BSON_TYPE.javascript,
]);
const TYPE_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(BSON_TYPE).map(([name, byte]) => [byte, name]),
);

const hexOf = (bytes: Uint8Array, start: number, end: number) =>
  Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start).toString(
    "hex",
  );

/** The census's canonical id of one element. In-process only. */
function idCanonical(bytes: Uint8Array, el: BsonElement): string {
  const typeName = TYPE_NAMES.get(el.type) ?? "unknown";
  return STRING_LIKE.has(el.type)
    ? `${typeName}:${hexOf(bytes, el.valueStart + 4, el.valueEnd - 1)}`
    : `${typeName}:${hexOf(bytes, el.valueStart, el.valueEnd)}`;
}

function isIdName(bytes: Uint8Array, el: BsonElement): boolean {
  return (
    el.nameEnd - el.nameStart === ID_NAME.length &&
    ID_NAME.every((byte, i) => bytes[el.nameStart + i] === byte)
  );
}

/**
 * The id function for one run: the HMAC id of a well-formed document's first
 * top-level `_id`, or null when it has none. The key is copied, so the caller
 * may wipe its own buffer; without one, a fresh random key is made.
 */
export function documentIds(
  runKey: Uint8Array = new Uint8Array(randomBytes(RUN_KEY_BYTES)),
): (raw: Uint8Array) => string | null {
  if (!(runKey instanceof Uint8Array) || runKey.length < RUN_KEY_BYTES) {
    throw new TypeError(
      `a per-run key of at least ${RUN_KEY_BYTES} random bytes is required`,
    );
  }
  const key = Uint8Array.from(runKey);
  return (raw) => {
    const id = walkDocument(raw).find((el) => isIdName(raw, el));
    if (id === undefined) return null;
    const canonical = idCanonical(raw, id);
    return `hmac:${createHmac("sha256", key).update(canonical).digest("hex")}`;
  };
}
