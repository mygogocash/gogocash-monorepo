/**
 * The daily counts of skipped sends, as a port of the data-access layer
 * (#6400 Part 2). `NotificationSkipCounterService` counts, and checks the
 * unique key, through it, and the admin email counts read the window's
 * totals through it (#6400 Part 6). `MongoNotificationSkipCountAdapter` is the MongoDB
 * side, and every adapter runs `notification-skip-count.port.contract.ts`.
 */
export type NotificationSkipCountKey = {
  readonly day: string;
  readonly event_key: string;
  readonly channel: string;
  readonly reason: string;
};

/**
 * One bucket of the skip counter over a window: a message, a channel and a
 * reason, summed over the days, with the earliest Bangkok day among them.
 */
export type EmailSkipGroup = {
  _id: { event_key: string; channel: string; reason: string };
  count: number;
  /** The earliest Bangkok day (`YYYY-MM-DD`) among the bucket's documents. */
  first_day?: string | null;
};

export abstract class NotificationSkipCountPort {
  /**
   * Adds 1 to the count of this key, creating the row at 1. The store ends
   * the write after `maxTimeMS` and the call throws. Concurrent calls on one
   * key all count when the store holds the unique key (the server retries a
   * losing upsert); without it they can create two rows, which is why the
   * caller checks `uniqueKeyReady` first.
   */
  abstract increment(
    key: NotificationSkipCountKey,
    options: { maxTimeMS: number },
  ): Promise<void>;

  /**
   * Whether the store holds the unique key, under any name. A store with no
   * collection yet has none (false). Any other failure, a closed socket or a
   * timeout, throws: it is never read as "not set up". A later adapter checks
   * its constraint by name, and never answers a constant `true`. Without
   * `options` the listing has no server time limit.
   */
  abstract uniqueKeyReady(options?: { maxTimeMS: number }): Promise<boolean>;

  /**
   * The counter's documents with `day` from `fromDay` to `toDay`, both
   * inclusive (a Bangkok `YYYY-MM-DD`, so a string range is a calendar
   * range), summed by message, channel and reason, each bucket with the
   * earliest day it holds. Sends `aggregate([{ $match: { day: { $gte, $lte }
   * } }, { $group: ... }])` with the `maxTimeMS`. The buckets come in no
   * particular order. No document in the window is an empty array. A store
   * failure or the time limit throws; it is never answered with an empty
   * array.
   */
  abstract skipTotalsByMessage(
    window: { fromDay: string; toDay: string },
    options: { maxTimeMS: number },
  ): Promise<EmailSkipGroup[]>;
}
