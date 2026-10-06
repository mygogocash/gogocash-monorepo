// identity.mycashback_link_owner rows for one user (#3025, plan section 4).
//
// Each item of users.mycashback_linked_ids is normalised as the resolver does
// (apps/api/src/user/mycashback-link.ts, new ObjectId(String(v))), and
// classified as the census does (scripts/migration/lib/uniqueness.mjs,
// linkedIdKey and linksDocument):
// - an ObjectId is valid, as its lowercase hex;
// - a string or symbol of exactly 24 hex characters, in either case, is
//   valid, as that hex lowercased;
// - null and undefined are skipped as nulls;
// - binData, decimal, array, javascript and code with scope are unverified:
//   String() of those types is not reproduced here (for bson's Code it is
//   '[object Object]'), so they never produce a row and are only counted;
// - anything else is invalid, as ObjectId.isValid would drop it.
// The first valid occurrence of an id writes its row. A later item of the
// same type and normalised id is a same-type repeat (census class a); one
// equal only after normalisation, an ObjectId and its hex string, is a
// cross-type repeat (class b). Cross-user collisions (class c) need every
// user and are not decided here.
//
// Ids stay in memory; errors carry no id.

import { BSON_TYPE, walkDocument, type BsonElement } from "../bson-walk.ts";

import { hexAt } from "./bson-bytes.ts";

export interface LinkOwnerRow {
  /** The normalised MyCashback id: 24 lowercase hex characters. */
  readonly mycashback_id: string;
  readonly user_id: string;
}

export interface LinkCounts {
  /** Every item of the array, whatever its type. */
  readonly items: number;
  /** Census class (a): a repeat of an earlier item's type and normalised id. */
  readonly sameType: number;
  /** Census class (b): equal to an earlier item only after normalisation. */
  readonly crossType: number;
  readonly invalid: number;
  readonly nulls: number;
  readonly unverified: number;
}

const STRING_LIKE = new Set<number>([BSON_TYPE.string, BSON_TYPE.symbol]);
const UNVERIFIED = new Set<number>([
  BSON_TYPE.binData,
  BSON_TYPE.decimal,
  BSON_TYPE.array,
  BSON_TYPE.javascript,
  BSON_TYPE.javascriptWithScope,
]);
const USER_ID = /^[0-9a-f]{24}$/;

function isHexByte(c: number): boolean {
  return (
    (c >= 0x30 && c <= 0x39) ||
    (c >= 0x41 && c <= 0x46) ||
    (c >= 0x61 && c <= 0x66)
  );
}

/** The lowercase hex of a 24-hex-character string value, or null. */
function hexString(bytes: Uint8Array, el: BsonElement): string | null {
  // int32 length, content, NUL.
  const start = el.valueStart + 4;
  const end = el.valueEnd - 1;
  if (end - start !== 24) return null;
  let out = "";
  for (let i = start; i < end; i += 1) {
    const c = bytes[i]!;
    if (!isHexByte(c)) return null;
    // ASCII 'A'-'F' to 'a'-'f'; digits and lowercase are unchanged.
    out += String.fromCharCode(c >= 0x41 && c <= 0x46 ? c + 0x20 : c);
  }
  return out;
}

/**
 * The link-owner rows and census counts for one user's
 * mycashback_linked_ids element. A missing field, a non-array and an empty
 * array give no rows and zero counts, as the resolver links nothing for them.
 */
export function linkOwners(
  userIdHex: string,
  bytes: Uint8Array,
  arrayEl: BsonElement | undefined,
): { rows: LinkOwnerRow[]; counts: LinkCounts } {
  if (!USER_ID.test(userIdHex)) {
    throw new RangeError(
      "linkOwners: the user id must be 24 lowercase hex characters",
    );
  }
  const rows: LinkOwnerRow[] = [];
  const counts = {
    items: 0,
    sameType: 0,
    crossType: 0,
    invalid: 0,
    nulls: 0,
    unverified: 0,
  };
  if (arrayEl === undefined || arrayEl.type !== BSON_TYPE.array) {
    return { rows, counts };
  }
  const typed = new Set<string>();
  const normalised = new Set<string>();
  for (const item of walkDocument(bytes, arrayEl.valueStart, 1)) {
    counts.items += 1;
    let hex: string | null = null;
    if (item.type === BSON_TYPE.objectId) {
      hex = hexAt(bytes, item.valueStart, item.valueEnd);
    } else if (STRING_LIKE.has(item.type)) {
      hex = hexString(bytes, item);
      if (hex === null) counts.invalid += 1;
    } else if (
      item.type === BSON_TYPE.null ||
      item.type === BSON_TYPE.undefined
    ) {
      counts.nulls += 1;
    } else if (UNVERIFIED.has(item.type)) {
      counts.unverified += 1;
    } else {
      counts.invalid += 1;
    }
    if (hex === null) continue;
    const key = `${item.type}:${hex}`;
    if (typed.has(key)) {
      counts.sameType += 1;
    } else if (normalised.has(hex)) {
      counts.crossType += 1;
    } else {
      rows.push({ mycashback_id: hex, user_id: userIdHex });
    }
    typed.add(key);
    normalised.add(hex);
  }
  return { rows, counts };
}
