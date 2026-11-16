import { isObjectIdOrHexString, type Types } from 'mongoose';

/**
 * The runtime half of the `Types.ObjectId` type, for the calls that delete or
 * change device rows by id.
 *
 * The type already forbids anything but an id. A caller that breaks it anyway
 * (an `undefined` from a row read without `_id`, a `null` inside a list) would
 * otherwise send MongoDB a query it answers: `{ $in: [null] }` matches every
 * row where the field is absent. So a destructive call acts only on what
 * names a row, and on nothing when no id is left.
 *
 * `isObjectIdOrHexString` reads the BSON type tag, not the class, so an id
 * built by another copy of `bson` still counts.
 */
export function isRealObjectId(value: unknown): value is Types.ObjectId {
  return isObjectIdOrHexString(value);
}

/** The ids in the list that name a row; an absent or non-array list is none. */
export function realObjectIds(ids: unknown): Types.ObjectId[] {
  return Array.isArray(ids) ? ids.filter(isRealObjectId) : [];
}
