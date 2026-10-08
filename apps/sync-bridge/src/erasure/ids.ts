// Value-free id helpers for the erasure ledger (plan §11.2; #3390).
// user_id is the 12-byte ObjectId. Typed identity.users.id is the 24-hex
// form. raw.docs.id is the BSON documentKey ({ _id: ObjectId }). Nothing
// here prints an id.

import { BSON, ObjectId } from "mongodb";

const HEX24 = /^[0-9a-f]{24}$/;

/** 12-byte ObjectId from a 24-hex string, or null when the shape is wrong. */
export function userIdFromHex(hex: string): Uint8Array | null {
  if (!HEX24.test(hex)) return null;
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

/** 24-hex form of a 12-byte ObjectId, or null when the length is wrong. */
export function userIdToHex(userId: Uint8Array): string | null {
  if (userId.byteLength !== 12) return null;
  return Buffer.from(userId).toString("hex");
}

/** BSON documentKey bytes for raw.docs / sync.delete_log. */
export function documentKeyOf(userId: Uint8Array): Uint8Array {
  const hex = userIdToHex(userId);
  if (hex === null) throw new TypeError("user-id-length");
  return Uint8Array.from(BSON.serialize({ _id: ObjectId.createFromHexString(hex) }));
}

/** Users collection namespace the forward bridge mirrors. */
export const USERS_NS = "gogocash.users";
