// The derived _ttl_expires_at cell (#3025, plan sections 4 and 5).
//
// It reproduces what Mongo's TTL monitor reads from the indexed field: a Date
// expires at its value; an array expires at its earliest Date item, other
// items ignored; anything else (a string, null, a number, a subdocument) and
// a missing field never expire. Only the array's own items count, as for a
// multikey index: a Date inside a nested array or subdocument is not one.
// The source value itself is kept by its own column; this cell is derived.

import { BSON_TYPE, walkDocument, type BsonElement } from "../bson-walk.ts";

import { int64At } from "./bson-bytes.ts";
import { dateCell } from "./time.ts";

/** The TTL expiry in epoch microseconds, or null when the field never expires. */
export function deriveTtl(
  bytes: Uint8Array,
  el: BsonElement | undefined,
): bigint | null {
  if (el === undefined) return null;
  if (el.type === BSON_TYPE.date)
    return dateCell(int64At(bytes, el.valueStart));
  if (el.type !== BSON_TYPE.array) return null;
  let earliest: bigint | null = null;
  for (const item of walkDocument(bytes, el.valueStart, 1)) {
    if (item.type !== BSON_TYPE.date) continue;
    const ms = int64At(bytes, item.valueStart);
    if (earliest === null || ms < earliest) earliest = ms;
  }
  return earliest === null ? null : dateCell(earliest);
}
