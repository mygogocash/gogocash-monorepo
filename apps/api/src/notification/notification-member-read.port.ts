import type { Types } from 'mongoose';

import type { User } from 'src/user/schemas/user.schema';

/**
 * The member reads of the notification module, as a port of the data-access
 * layer (#6400 Part 24a). `NotificationService`, `PushDeviceService`,
 * `NotificationActivityService` and `NotificationPreferenceService` read the
 * member (the `users` collection, which the user module owns) through it.
 * The founder's rule of 18 Nov 2026 (#6402 question 2, option A): a module
 * reads another module's records in its own adapter.
 * `MongoNotificationMemberReadAdapter` is the MongoDB side, and every adapter
 * runs `notification-member-read.port.contract.ts`.
 *
 * Every method reads one member by id and writes nothing. A member that is
 * not stored is `null` (or `false`, for the existence check). A store failure
 * throws: no method answers a down database as "no such member". Rows are
 * plain rows; ids inside them stay ObjectIds.
 */

/**
 * The member fields every dispatch channel reads, read once per dispatch
 * (#5862 review round 1, follow-up A). `anonymized_at` stops every channel
 * for an erased account; the rest are the email channel's address,
 * verification, language and undeliverable mark, push's rollout market and
 * LINE's id. A field a channel starts to read must be added here:
 * `NotificationDispatchMemberRow` is built from these keys, so reading any
 * other field does not compile.
 */
export const DISPATCH_MEMBER_FIELDS = {
  anonymized_at: 1,
  email: 1,
  email_verified: 1,
  locale: 1,
  email_undeliverable_at: 1,
  email_undeliverable_reason: 1,
  email_undeliverable_fingerprint: 1,
  market: 1,
  id_line: 1,
} as const;

/** The member as the dispatch read returns it: only those fields, each optional. */
export type NotificationDispatchMemberRow = Partial<
  Pick<User, keyof typeof DISPATCH_MEMBER_FIELDS>
>;

/** The member's stored language, and nothing else. */
export type NotificationMemberLocaleRow = {
  _id: Types.ObjectId;
  locale?: unknown;
};

/** The member's merge pointer, and nothing else. */
export type NotificationMemberMergeLinkRow = {
  _id: Types.ObjectId;
  merged_into_user_id?: unknown;
};

/**
 * What the preference screen needs to know of the member's own account: an
 * address and whether it is verified, and a linked LINE id. No other field
 * crosses the port.
 */
export type NotificationMemberChannelsRow = {
  _id?: Types.ObjectId;
  email?: unknown;
  email_verified?: unknown;
  id_line?: unknown;
};

export abstract class NotificationMemberReadPort {
  /**
   * The dispatch fields of one member, lean. Sends
   * `findById(userId).select(DISPATCH_MEMBER_FIELDS).lean()`. A field the
   * member never had is absent. Null when no member has the id.
   */
  abstract findDispatchMember(
    userId: Types.ObjectId,
  ): Promise<NotificationDispatchMemberRow | null>;

  /**
   * The member's `locale` only, lean. Sends
   * `findById(userId).select({ locale: 1 }).lean()`. A member with no stored
   * language is a row whose only key is `_id`. Null when no member has the id.
   */
  abstract findLocale(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberLocaleRow | null>;

  /** Whether a member has the id. Sends `exists({ _id: userId })`. */
  abstract existsById(userId: Types.ObjectId): Promise<boolean>;

  /**
   * The member's merge pointer, raw (lean). Sends
   * `findOne({ _id: userId }, { _id: 1, merged_into_user_id: 1 }, { lean: true })`,
   * the read `refuseIfMerged` sends. The pointer is answered as stored,
   * whatever it holds (an id, a null, a malformed value), so the caller's
   * `hasMergePointer` fails closed on it. Null when no member has the id.
   */
  abstract findMergeLink(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberMergeLinkRow | null>;

  /**
   * The member's `email`, `email_verified` and `id_line`, as stored, with its
   * `_id`. Sends `findById(userId).lean()`, the whole document, as the
   * preference service always has; the adapter answers only those fields.
   * A field the member never had is absent. Null when no member has the id.
   */
  abstract findChannels(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberChannelsRow | null>;
}
