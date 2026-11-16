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
}
