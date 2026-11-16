import type { Types } from 'mongoose';

/**
 * A member's channel choices, as a port of the data-access layer (#6557
 * measurement). `NotificationService` reads them before each send and
 * `NotificationPreferenceService` reads and writes them.
 * `MongoNotificationPreferenceAdapter` is the MongoDB side, and every
 * adapter runs `notification-preference.port.contract.ts`.
 *
 * One row per member (unique `user_id`). A missing row, and a missing field,
 * both mean "not consented": the callers test `=== true`.
 */
export type NotificationPreferenceRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  email_enabled: boolean;
  line_enabled: boolean;
  push_enabled: boolean;
  marketing_in_app_enabled?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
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
   * none (the other flags then take their default, off). Answers the row
   * after the write. Fields not given are left as they were.
   */
  abstract upsert(
    userId: Types.ObjectId,
    set: NotificationPreferenceSet,
  ): Promise<NotificationPreferenceRow | null>;
}
