import type { Types } from 'mongoose';

import type { NotificationEventVars } from './notification-event.catalog';

/**
 * The per-occurrence delivery ledger, as a port of the data-access layer
 * (#6400 Part 4). Part 4 gave the port the read side only:
 * `NotificationActivityService` reads the member's `in_app` rows through it,
 * and the admin email counts (#6400 Part 6) read the ledger by message,
 * channel and outcome. Part 18 added the promotional push cap's slot methods
 * (`claimSlot` and `releaseSlot`), which the campaign outbox consumer uses.
 *
 * The other writes (`NotificationService` claims and settles rows) still go to
 * the model until the Part that moves them, and that Part adds its methods
 * here. `MongoNotificationDeliveryAdapter` is the MongoDB side, and every
 * adapter runs `notification-delivery.port.contract.ts`.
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

/**
 * One promotional push cap slot: a ledger row that exists only to hold a
 * unique `idempotency_key`. Every field is the caller's, the time included.
 */
export type NotificationDeliverySlot = {
  readonly userId: Types.ObjectId;
  readonly eventKey: string;
  readonly channel: string;
  /** The slot's identity. A second claim of the same key is `'held'`. */
  readonly idempotencyKey: string;
  /** When the slot was taken. The caller's clock, not the store's. */
  readonly sentAt: Date;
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

  /**
   * Takes one slot: inserts one row with the member, event key, channel,
   * idempotency key and `sentAt` exactly as given, and `status` always
   * `'sent'` (a slot is `sent` the moment it exists). Answers `'claimed'` when
   * it stored the row. Answers `'held'` when a row with that idempotency key
   * already exists: that row stays exactly as it was and nothing is written.
   * The only error read as `'held'` is a duplicate key (code 11000, the number
   * and nothing else). Any other failure throws, a store that is down and a
   * row the store refuses as invalid included, and is never answered as
   * `'held'`: a store that is down must not look like a taken slot. Many
   * callers at once for one key end with one row, one answering `'claimed'`
   * and the rest `'held'`. The guard is the ledger's unique
   * `uniq_notification_delivery_idempotency_key` index; without it two claims
   * of one key both answer `'claimed'`. The clock is never read here.
   */
  abstract claimSlot(
    slot: NotificationDeliverySlot,
  ): Promise<'claimed' | 'held'>;

  /**
   * Gives a slot back: deletes the one row whose idempotency key is given.
   * Answers true when a row went, false when none had that key. A key that is
   * not a non-empty string (`undefined`, `null`, the empty string) deletes
   * nothing and answers false: it is never sent to the store as an empty
   * filter. A store failure throws, and is never answered as false. A released
   * key can be claimed again.
   */
  abstract releaseSlot(idempotencyKey: string): Promise<boolean>;
}
