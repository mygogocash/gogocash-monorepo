// Per-run HMAC ids (#3029, plan §14.1): the only form in which a document id
// may leave the census. Tickets for duplicates, orphans and oversized
// documents carry `hmac:<64 hex>` = HMAC-SHA-256(runKey, canonical id) and
// counts, nothing else.
//
// The run key is 32 random bytes made by census.mjs for one run and held in
// a closure here. It is never written to any output, log or file, so an id
// cannot be recomputed after the run ends. Who keeps a key, and how ops-run
// would look a ticket's document up, is an open founder decision (#3029).
//
// Canonical id: `<BSON type name>:<hex>`. The hex is the value's bytes as
// stored: the 12 bytes of an ObjectId (its usual hex spelling), the UTF-8
// bytes of a string without its length prefix and NUL, and the raw value
// bytes of any other type. The type tag keeps ObjectId("x") and the string
// "x" apart, as Mongo does.

import { createHmac, randomBytes } from "node:crypto";

import { hexOf, stringContentOf } from "./walker.mjs";

const RUN_KEY_BYTES = 32;
const HMAC_ID = /^hmac:[0-9a-f]{64}$/;
const STRING_LIKE = new Set(["string", "symbol", "javascript"]);

/** A fresh per-run key. Never persist or print it. */
export function createRunKey() {
  return new Uint8Array(randomBytes(RUN_KEY_BYTES));
}

/**
 * The id function for one run. The key is copied, so the caller may wipe its
 * own buffer; the copy lives only in this closure.
 */
export function hmacIdsFor(runKey) {
  if (!(runKey instanceof Uint8Array) || runKey.length < RUN_KEY_BYTES) {
    throw new Error(
      `RUN_KEY_INVALID: a per-run key of at least ${RUN_KEY_BYTES} random bytes is required`,
    );
  }
  const key = Uint8Array.from(runKey);
  return (canonical) => {
    if (typeof canonical !== "string" && !(canonical instanceof Uint8Array)) {
      throw new TypeError("HMAC_INPUT_INVALID: a string or bytes is required");
    }
    return `hmac:${createHmac("sha256", key).update(canonical).digest("hex")}`;
  };
}

export function isHmacId(value) {
  return typeof value === "string" && HMAC_ID.test(value);
}

/** The canonical id of an element (see the header). In-process only. */
export function idCanonical(element) {
  if (STRING_LIKE.has(element.typeName)) {
    const { start, end } = stringContentOf(element);
    return `${element.typeName}:${hexOf(element.bytes, start, end)}`;
  }
  return `${element.typeName}:${hexOf(element.bytes, element.valueStart, element.valueEnd)}`;
}
