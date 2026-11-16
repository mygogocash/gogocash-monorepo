import type { Types } from 'mongoose';

import type { ExpoPushReceiptStatus } from './schemas/expo-push-receipt.schema';

/**
 * The Expo push receipt (ticket) collection as a port of the data-access
 * layer (#6400 Part 12). `ExpoReceiptReconcilerService` reaches
 * `expo_push_receipts` only through it: the index setup, the bulk upsert that
 * stores the tickets a send produced, the row claim, the writes after a claim
 * and the retention delete. `MongoExpoReceiptAdapter` is the MongoDB side, and
 * every adapter runs `expo-receipt.port.contract.ts`.
 *
 * The writer of the tickets is the reconciler's own `recordTickets`, called by
 * `PushDispatcherService` after a send; the dispatcher keeps no model of this
 * collection. A claim on a ticket is not a `LeasePort` lease: the claim fields
 * belong to the row, and each write is one compare-and-set on it.
 */

/**
 * One ticket row as the store holds it, plain. A row claimed through the port
 * carries every field the store holds.
 */
export type ExpoReceiptRow = {
  _id: Types.ObjectId;
  receipt_id: string;
  device_id: Types.ObjectId;
  status: ExpoPushReceiptStatus;
  attempts: number;
  available_at: Date;
  lease_token?: string;
  lease_expires_at?: Date;
  completed_at?: Date;
  error_class?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** What a send stores for one accepted push: the provider's ticket id and the device. */
export type ExpoReceiptTicket = {
  readonly receiptId: string;
  readonly deviceId: Types.ObjectId;
};

/** What a claim sets on the row it takes. */
export type ExpoReceiptClaim = {
  /** The caller's fresh token. Every later write on the row must present it. */
  readonly leaseToken: string;
  /** The application clock the eligibility test compares against. */
  readonly now: Date;
  /** When the claim ends: the caller's `now` plus its lease length. */
  readonly leaseExpiresAt: Date;
};

/**
 * Whether a write after a claim changed a row. `'lost'` means no row with that
 * id holds that token any more (a later claimer took it, or the row is gone):
 * nothing was written. The reconciler today does not act on it.
 */
export type ExpoReceiptWrite = 'applied' | 'lost';

/** How a row is settled: when, and the failure bucket when there is one. */
export type ExpoReceiptSettle = {
  /** Written to `completed_at`, for both a completed and a quarantined row. */
  readonly at: Date;
  /** Written to `error_class` when it is a non-empty string; otherwise the field is left as it was. */
  readonly errorClass?: string;
};

export abstract class ExpoReceiptPort {
  /**
   * Builds the collection's indexes (the unique `receipt_id` among them) and
   * resolves when they exist. Rejects when the build fails, for instance on a
   * duplicate `receipt_id` already stored: nothing is deleted or repaired.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * Stores the tickets in one unordered bulk write: for each ticket an upsert
   * keyed on `receipt_id` that, only when it creates the row, sets
   * `receipt_id`, `device_id`, `status: 'pending'`, `attempts: 0` and
   * `available_at`. A ticket whose `receipt_id` is already stored changes
   * nothing (the row keeps its status, attempts and device; the MongoDB adapter's timestamps do bump its `updatedAt`). Every ticket gets
   * the same `availableAt`. `ordered: false`: a refused ticket does not stop
   * the others, which are still written, and the call then rejects. Nothing
   * is rolled back. A store failure throws.
   */
  abstract recordTickets(
    tickets: readonly ExpoReceiptTicket[],
    availableAt: Date,
  ): Promise<void>;

  /**
   * Claims at most one row and returns it as the claim left it (the new
   * status, token, expiry and attempt count), or `null` when no row is
   * claimable. One `findOneAndUpdate` with `returnDocument: 'after'` and sort
   * `{ available_at: 1 }`, so the claim is one atomic step: two callers at
   * once never take the same row.
   *
   * A row is claimable when its status is `pending` or `retryable` and its
   * `available_at` is at or before `claim.now`, or its status is `leased` and
   * its `lease_expires_at` is at or before `claim.now` (the boundary instant
   * itself is claimable). A `leased` row with no `lease_expires_at`, and
   * `completed` and `quarantined` rows, are never claimed. The clock is the
   * caller's `now`, not the store's.
   *
   * The oldest `available_at` goes first, a lapsed lease included (it sorts
   * by the `available_at` it kept). Rows with equal `available_at` come back
   * in whatever order the store reaches them: no tie-breaker is added. A claim
   * sets `status: 'leased'`, the token and the expiry, and adds 1 to
   * `attempts`; it does not touch `error_class`. A store failure throws; it is
   * never answered with `null`.
   */
  abstract claimNext(claim: ExpoReceiptClaim): Promise<ExpoReceiptRow | null>;

  /**
   * Hands a claimed row back untouched by a claim that was not used:
   * `status: 'retryable'`, `attempts` reduced by 1, and the token and expiry
   * removed. `available_at` and `error_class` stay as they were. Matches on
   * the id and the token: a caller that no longer holds the row changes
   * nothing and gets `'lost'`.
   */
  abstract releaseUnspent(
    id: Types.ObjectId,
    leaseToken: string,
  ): Promise<ExpoReceiptWrite>;

  /**
   * Marks the ticket reconciled: `status: 'completed'`, `completed_at` set to
   * `settle.at`, `error_class` set when `settle.errorClass` is non-empty, and
   * the token and expiry removed. Matches on the id and the token: a caller
   * that no longer holds the row changes nothing and gets `'lost'`. The row's
   * `attempts` and `available_at` stay as they were.
   */
  abstract markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite>;

  /**
   * Gives up on the ticket: `status: 'quarantined'`, `completed_at` set to
   * `settle.at` (as for a completed row), `error_class` set when non-empty,
   * and the token and expiry removed. Same match and same `'lost'` as
   * `markCompleted`. A quarantined row is never retried and never pruned.
   */
  abstract markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite>;

  /**
   * Hands the row back for a later claim: `status: 'retryable'`,
   * `available_at` set, `error_class` set to `retry.errorClass` as given (an
   * empty string is written as an empty string, as the reconciler always did
   * here), and the token and expiry removed. Same match and same `'lost'` as
   * `markCompleted`.
   */
  abstract markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: {
      readonly availableAt: Date;
      readonly errorClass: string;
    },
  ): Promise<ExpoReceiptWrite>;

  /**
   * Deletes every `completed` row whose `completed_at` is at or before
   * `cutoff` and answers how many went. `quarantined` rows are never deleted.
   * A store failure throws.
   */
  abstract deleteCompletedUpTo(cutoff: Date): Promise<number>;
}
