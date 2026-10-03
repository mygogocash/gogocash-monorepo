// The compare key of a document (#3017 K3): the BSON document {_id} built
// from the verbatim bytes of the document's first top-level _id element.
//
// On a replica set the change-stream documentKey of an unsharded collection
// is exactly {_id}, and the #3020 bridge stores its raw bytes in raw.docs.id,
// so this key matches that column byte for byte. The value bytes are copied,
// never decoded and re-encoded: a Double 5.0 _id stays a Double, and an
// embedded-document _id keeps its key order.

import {
  validateDocument,
  walkDocument,
  type BsonElement,
} from "../../../../packages/data-model/src/bson-walk.ts";

const ID_NAME: readonly number[] = [0x5f, 0x69, 0x64]; // "_id"
/** int32 size, type byte, "_id" and its NUL, then the value, then 0x00. */
const KEY_OVERHEAD = 4 + 1 + ID_NAME.length + 1 + 1;

function isIdName(raw: Uint8Array, el: BsonElement): boolean {
  return (
    el.nameEnd - el.nameStart === ID_NAME.length &&
    ID_NAME.every((byte, k) => raw[el.nameStart + k] === byte)
  );
}

/**
 * The {_id} key document of `raw`, or null when it has no top-level _id.
 * Throws a BsonWalkError (a code and an offset, never bytes) when `raw` or
 * the _id value is malformed.
 */
export function documentKeyOf(raw: Uint8Array): Uint8Array | null {
  const id = walkDocument(raw).find((el) => isIdName(raw, el));
  if (id === undefined) return null;
  const size = KEY_OVERHEAD + (id.valueEnd - id.valueStart);
  const key = new Uint8Array(size);
  new DataView(key.buffer).setInt32(0, size, true);
  key[4] = id.type;
  key.set(ID_NAME, 5);
  key[5 + ID_NAME.length] = 0x00;
  key.set(raw.subarray(id.valueStart, id.valueEnd), 6 + ID_NAME.length);
  key[size - 1] = 0x00;
  // The value is bounds-checked by the walk above; this checks it at every
  // depth, so an embedded-document _id is well-formed too.
  validateDocument(key);
  return key;
}

/**
 * The key as hex, for in-memory map keys only. It spells the _id value, so
 * it must never reach a report, a log line or an error.
 */
export function keyHex(key: Uint8Array): string {
  return Buffer.from(key.buffer, key.byteOffset, key.byteLength).toString(
    "hex",
  );
}
