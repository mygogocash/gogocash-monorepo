import type { Types } from 'mongoose';

/**
 * Read-only User port (#6399 Part 0). Callers that only need to know a
 * member exists, or to read one projected field, use this instead of the
 * User model. No method takes a session, takes a lock, or writes.
 *
 * Each read returns only the fields that read asked for. A missing member
 * is null (or false, for the existence check). A store failure throws, so
 * a caller never treats a down database as "no such member".
 *
 * Ids inside a row stay ObjectIds. The row is a plain object.
 */

/** The member's stored market, and nothing else the caller does not read. */
export type UserMarketRow = {
  _id: Types.ObjectId;
  market?: unknown;
};

/** Whether the member's email is verified, and nothing else. */
export type UserEmailVerifiedRow = {
  _id: Types.ObjectId;
  email_verified?: boolean | null;
};

export abstract class UserReadPort {
  /**
   * Whether a member document exists for this id. Sends `exists` on
   * `{ _id: ObjectId }`. An id that is not an ObjectId throws, and so does
   * a store failure: neither answers false.
   */
  abstract existsById(id: string): Promise<boolean>;

  /**
   * The member's `market` only, lean, bounded at 2 seconds. Sends
   * `findById(id).select({ market: 1 }).maxTimeMS(2000).lean()`. Null when
   * no document. A missing `market` is a row whose only key is `_id`. An
   * id that is not an ObjectId throws, and so does a store failure.
   */
  abstract findMarketById(id: string): Promise<UserMarketRow | null>;

  /**
   * The member's `email_verified` only, lean. Sends
   * `findById(id).select({ email_verified: 1 }).lean()`. Null when no
   * document. An id that is not an ObjectId throws, and so does a store
   * failure.
   */
  abstract findEmailVerifiedById(
    id: string,
  ): Promise<UserEmailVerifiedRow | null>;
}
