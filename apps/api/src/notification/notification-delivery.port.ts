import type { Types } from 'mongoose';

import type { NotificationEventVars } from './notification-event.catalog';

/**
 * The per-occurrence delivery ledger, as a port of the data-access layer
 * (#6400 Part 4). It is the ledger's port, and this Part gives it the
 * read side only: `NotificationActivityService` reads the member's `in_app`
 * rows through it, and the admin email counts (#6400 Part 6) read the ledger
 * by message, channel and outcome. The writes (`NotificationService` claims and settles
 * rows) still go to the model until the Part that moves them, and that Part
 * adds its methods here. `MongoNotificationDeliveryAdapter` is the MongoDB
 * side, and every adapter runs `notification-delivery.port.contract.ts`.
 */

/**
 * One ledger row as the store holds it, plain. The fields below are the ones
 * the Activity read maps into its response; every one can be missing on a
 * legacy row. The adapter does not project, so a row carries every other
 * stored field too (the idempotency key included): a caller must not pass a
 * row through to a client.
 */
export type NotificationDeliveryRow = {
  _id: Types.ObjectId;
  event_key?: string;
  createdAt?: Date | null;
  sent_at?: Date | null;
  vars?: NotificationEventVars | null;
};

/** Where a page starts and how many rows it holds. */
export type NotificationDeliveryPageWindow = {
  /** Rows to pass over: `(page - 1) * limit`, never negative. */
  readonly skip: number;
  /** At least 1. The store reads 0 as "no limit", so a caller never sends 0. */
  readonly limit: number;
};

/**
 * One bucket of the 30-day email counts: a message, a channel, a status and a
 * failure kind, with the rows in it and the newest `sent_at` among them. A
 * ledger row with no failure kind has no `kind` key. Both delivery ledgers
 * (`NotificationDeliveryPort` and `OpsAlertDeliveryPort`) answer this shape.
 */
export type EmailCountGroup = {
  _id: {
    event_key: string;
    channel: string;
    status?: string | null;
    kind?: string | null;
  };
  count: number;
  last_sent_at?: Date | null;
};

/** What a ledger's outcome counts cover: these messages, on these channels, in `[from, to)`. */
export type EmailCountQuery = {
  readonly keys: readonly string[];
  readonly channels: readonly string[];
  readonly from: Date;
  readonly to: Date;
};

export abstract class NotificationDeliveryPort {
  /**
   * How many of a member's rows on `channel` are visible: every status except
   * `failed`. Sends `countDocuments({ user_id, channel, status: { $ne:
   * 'failed' } })`. A store failure throws; it is never answered with 0.
   */
  abstract countVisible(
    userId: Types.ObjectId,
    channel: string,
  ): Promise<number>;

  /**
   * One page of the same rows `countVisible` counts, newest first. Sends
   * `find(sameFilter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()`.
   * Rows with equal `createdAt` come back in the order the store's
   * `{ user_id, channel, createdAt: -1 }` index holds them, which today is the
   * order they were inserted: no tie-breaker is added, so a page boundary can
   * only split a tie the same way on every read. A row with no `createdAt`
   * sorts last. A page past the end is an empty array. A store failure throws;
   * it is never answered with an empty page.
   */
  abstract findVisiblePage(
    userId: Types.ObjectId,
    channel: string,
    window: NotificationDeliveryPageWindow,
  ): Promise<NotificationDeliveryRow[]>;

  /**
   * The ledger's rows in the window, grouped by message, channel, status and
   * failure kind, each group with its row count and newest `sent_at`. Sends
   * `aggregate([{ $match: { event_key: { $in: keys }, channel: { $in:
   * channels }, createdAt: { $gte: from, $lt: to } } }, { $group: ... }])`
   * with the `maxTimeMS`, so the count index bounds the read and the server
   * ends it at the limit. The groups come in no particular order. No row in
   * the window is an empty array, never a missing group. A group carries no
   * member id, address or provider id. A store failure or the time limit
   * throws; it is never answered with an empty array.
   */
  abstract outcomeCountsByMessage(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]>;

  /**
   * Whether the store holds the count index (`event_key`, `channel`,
   * `createdAt` descending), under any name and with no option that narrows
   * it. A store with no collection yet has none (false). Any other failure
   * throws: it is never read as "not set up".
   */
  abstract countIndexReady(): Promise<boolean>;
}
