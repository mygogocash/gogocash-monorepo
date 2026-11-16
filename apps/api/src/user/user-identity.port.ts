import type { Types } from 'mongoose';

/**
 * `user_identities` for UserIdentityService (#6399 Part 6).
 *
 * Rows are plain objects. `user_id` stays an ObjectId: the path is Mixed
 * (`audit/mixed-object-id-paths.ts`), so a string and an ObjectId are not
 * the same value. A missing row is null. A second active
 * `(provider, external_user_id)` is `'duplicate'` and writes nothing. Any
 * other store failure throws, including a down database: it is never null,
 * an empty list, zero, or `'duplicate'`.
 */

/** The active owner. Callers read `user_id` and nothing else. */
export type UserIdentityOwner = {
  user_id: Types.ObjectId;
};

/** One row of a member's list. Callers read these two fields. */
export type UserIdentityListRow = {
  provider: string;
  external_user_id: string;
};

/** The document `link` inserts. `released` is always false. */
export type UserIdentityInsert = {
  user_id: Types.ObjectId;
  provider: string;
  external_user_id: string;
  linked_at: Date;
  verified_by?: string;
  metadata?: Record<string, unknown> & { role?: 'signer' | 'account' };
};

export type UserIdentityRelease = {
  user_id: Types.ObjectId;
  provider: string;
  external_user_id: string;
  released_at: Date;
};

export abstract class UserIdentityPort {
  /**
   * The active row for this pair, or null. Sends
   * `findOne({ provider, external_user_id, released: false })`.
   * A released row is not an owner.
   */
  abstract findActive(
    provider: string,
    externalUserId: string,
  ): Promise<UserIdentityOwner | null>;

  /**
   * Inserts one active row (`new Model({ released: false, ... }).save()`).
   * The partial unique index `uniq_user_identity` answers `'duplicate'`
   * when another active row already holds the pair. The stored row is
   * unchanged then. Any other failure throws.
   */
  abstract insertActive(
    row: UserIdentityInsert,
  ): Promise<UserIdentityOwner | 'duplicate'>;

  /**
   * Flips the active row to released. Sends `updateOne` with
   * `$set: { released: true, released_at }`. A missing row changes
   * nothing and does not throw.
   */
  abstract releaseActive(input: UserIdentityRelease): Promise<void>;

  /**
   * The member's identities, sorted by provider then external id.
   * `released: false` unless `includeReleased` is set. Each row has only
   * `provider` and `external_user_id`.
   */
  abstract listForUser(
    userId: Types.ObjectId | string,
    includeReleased: boolean,
  ): Promise<UserIdentityListRow[]>;

  /**
   * Deletes every row of this member, ObjectId and hex string, because
   * `user_id` is Mixed and Mongoose does not cast it. Returns the deleted
   * count. A member with no rows returns 0. A store failure throws.
   */
  abstract purgeForUser(userId: Types.ObjectId): Promise<number>;
}
