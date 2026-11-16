/**
 * The daily counts of skipped sends, as a port of the data-access layer
 * (#6557 measurement). `NotificationSkipCounterService` counts and checks the
 * unique key through it. `MongoNotificationSkipCountAdapter` is the MongoDB
 * side, and every adapter runs `notification-skip-count.port.contract.ts`.
 */
export type NotificationSkipCountKey = {
  readonly day: string;
  readonly event_key: string;
  readonly channel: string;
  readonly reason: string;
};

export abstract class NotificationSkipCountPort {
  /**
   * Adds 1 to the count of this key, creating the row at 1. The store ends the
   * write after `maxTimeMS` and the call throws. Two concurrent calls on one
   * key count 2 when the key is unique; on a store without the unique key
   * they can create two rows, which is why the caller checks
   * `uniqueKeyReady` first.
   */
  abstract increment(
    key: NotificationSkipCountKey,
    options: { maxTimeMS: number },
  ): Promise<void>;

  /**
   * Whether the store holds the unique key, under any name. A store with no
   * collection yet has none (false). Any other failure, a closed socket or a
   * timeout, throws: it is never read as "not set up". A Postgres adapter
   * checks the constraint by name against the catalog, once at start, and
   * never answers a constant `true`.
   */
  abstract uniqueKeyReady(options: { maxTimeMS: number }): Promise<boolean>;
}
