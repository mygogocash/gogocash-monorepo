// Ids for PG-native inserts (#3025, plan section 4.2).
//
// A PG-owned write still creates a real ObjectId, so the _id keeps its BSON
// type in both stores and its time prefix: code reads the creation time from
// _id and pages by _id. The 4-byte prefix is the creation second, big-endian;
// the rest is bson's process-unique random value and counter.

import { ObjectId } from "bson";

const MAX_SECONDS = 0xffffffff;

/** A new ObjectId whose timestamp prefix is `nowMs` floored to the second. */
export function newObjectId(nowMs: number = Date.now()): ObjectId {
  const seconds = Math.floor(nowMs / 1000);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SECONDS) {
    throw new RangeError(
      "newObjectId: the time must fall in the unsigned 32-bit second range",
    );
  }
  return new ObjectId(ObjectId.generate(seconds));
}
