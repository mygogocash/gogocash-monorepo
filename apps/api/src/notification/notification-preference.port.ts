import type { Types } from 'mongoose';

/**
 * A member's channel choices, as a port of the data-access layer (#6400
 * Part 2). `NotificationPreferenceService` reads and writes them through it.
 * `MongoNotificationPreferenceAdapter` is the MongoDB side, and every adapter
 * runs `notification-preference.port.contract.ts`.
 *
 * One row per member (unique `user_id`). A missing row, and a missing field,
 * both mean "not consented": callers test `=== true`.
 *
 * `NotificationService` still reads this collection through its own model; it
 * moves in a later Part of #6400.
 */
export type NotificationPreferenceRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  email_enabled: boolean;
  line_enabled: boolean;
  push_enabled: boolean;
  /** No stored default: a member who never answered has no field. */
  marketing_in_app_enabled?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** The channel flags a write sets. Only the fields given are written. */
export type NotificationPreferenceSet = Partial<
  Pick<
    NotificationPreferenceRow,
    | 'email_enabled'
    | 'line_enabled'
    | 'push_enabled'
    | 'marketing_in_app_enabled'
  >
>;

/** The channel flags `optedInMemberIds` can ask for. */
export type NotificationPreferenceChannelFlag =
  'push_enabled' | 'email_enabled';

export abstract class NotificationPreferencePort {
  /** The member's row, or null when they never chose. */
  abstract findByUser(
    userId: Types.ObjectId,
  ): Promise<NotificationPreferenceRow | null>;

  /**
   * Sets the given flags on the member's row, creating the row when there is
   * none (the three channel flags the call does not give then start off, and
   * `marketing_in_app_enabled` stays absent). Answers the row after the write.
   * Fields not given are left as they were. Two first calls that race end with
   * one row and both answer: the unique `user_id` key and the server's retry
   * of the losing upsert. A store failure throws.
   */
  abstract upsert(
    userId: Types.ObjectId,
    set: NotificationPreferenceSet,
  ): Promise<NotificationPreferenceRow | null>;

  /**
   * The members of `userIds` whose row has `field` equal to `true`, answered
   * as the store holds their ids, each member once. Sends `distinct('user_id',
   * { user_id: { $in: userIds }, [field]: true })` through the Mongoose
   * model, so the schema's casts and strict-query rules apply. A member with
   * no row, with the flag `false` or missing, or with a value that is not the
   * boolean `true` (the string `'true'`, the number 1) is not answered, and a
   * member outside `userIds` never is. An empty `userIds` still sends the
   * query and answers an empty array. The order of the answer is not
   * promised. A store failure throws; it is never answered with an empty
   * array.
   */
  abstract optedInMemberIds(
    userIds: readonly Types.ObjectId[],
    field: NotificationPreferenceChannelFlag,
  ): Promise<Types.ObjectId[]>;

  /**
   * The members of `userIds` whose row has `marketing_in_app_enabled` equal to
   * `value`, answered as the store holds their ids, each member once. Read
   * through the NATIVE driver on purpose: a Mongoose strict query drops a
   * path the schema does not declare from its filter, which would turn
   * "consented members" into "all members", so this read never depends on the
   * schema. A member whose field is missing is answered for neither `true` nor
   * `false`. The order of the answer is not promised. A store failure throws;
   * it is never answered with an empty array.
   */
  abstract inAppMarketingMemberIds(
    userIds: readonly Types.ObjectId[],
    value: boolean,
  ): Promise<Types.ObjectId[]>;
}
