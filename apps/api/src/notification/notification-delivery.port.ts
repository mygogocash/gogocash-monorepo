import type { Types } from 'mongoose';

import type { NotificationEventVars } from './notification-event.catalog';

/**
 * The per-occurrence delivery ledger, as a port of the data-access layer
 * (#6400 Part 4). It is the ledger's port, and this Part gives it the
 * read side only: `NotificationActivityService` reads the member's `in_app`
 * rows through it. The writes (`NotificationService` claims and settles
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
}
