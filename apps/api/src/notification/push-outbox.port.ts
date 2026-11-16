import type { Types } from 'mongoose';

import type { PushOutboxStatus } from './schemas/push-outbox.schema';

/**
 * The push outbox consumer's side of the `push_outbox` collection, as a port
 * of the data-access layer (#6400 Parts 10 and 13). It holds the one row claim
 * the consumer makes, the writes that follow it and the retention delete, and
 * the dispatcher's side (the retry row it enqueues and the rows it ends when a
 * device is pruned).
 * `MongoPushOutboxAdapter` is the MongoDB side, and every adapter runs
 * `push-outbox.port.contract.ts`.
 *
 * A claim on a queue row is not a `LeasePort` lease: the claim fields belong
 * to the row, and each method is one compare-and-set on it.
 */

/**
 * One outbox row as the store holds it, plain. A row claimed through the port
 * carries every field the store holds, `payload` included even when it is
 * `{}` (the adapter keeps empty objects, as the document the consumer read
 * before the move did).
 */
export type PushOutboxRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  device_id: Types.ObjectId;
  transport: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  locale: string;
  status: PushOutboxStatus;
  attempts: number;
  lease_token?: string;
  lease_expires_at?: Date;
  available_at: Date;
  completed_at?: Date;
  error_class?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** What a claim sets on the row it takes. */
export type PushOutboxClaim = {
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
 * nothing was written. The consumer today does not act on it.
 */
export type PushOutboxWrite = 'applied' | 'lost';

/** How a row is settled: when, and the failure bucket when there is one. */
export type PushOutboxSettle = {
  /** Written to `completed_at`, for both a completed and a quarantined row. */
  readonly at: Date;
  /** Written to `error_class` when it is a non-empty string; otherwise the field is left as it was. */
  readonly errorClass?: string;
};

/** A retry row the dispatcher enqueues after a device's transient failure. */
export type PushOutboxRetry = {
  readonly userId: Types.ObjectId;
  readonly deviceId: Types.ObjectId;
  readonly transport: string;
  /** The occurrence plus the device: the store refuses a second row with it. */
  readonly idempotencyKey: string;
  /** The copy as rendered at the original send. */
  readonly payload: Record<string, unknown>;
  readonly locale: string;
  /** When the row first becomes claimable. */
  readonly availableAt: Date;
  /** Written to `error_class` when it is a non-empty string. */
  readonly errorClass?: string;
};

export abstract class PushOutboxPort {
  /**
   * Builds the collection's indexes (the unique idempotency key among them)
   * and resolves when they exist, also when they already did. Rejects when the
   * store refuses them. Nothing is deleted.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * Inserts one row for a retry: `status: 'retryable'`, `attempts: 1`, the
   * given `available_at`, and no lease. `'duplicate'` when the unique
   * idempotency key already has a row (the earlier row stays as it was and
   * nothing is written). Any other failure throws. Two enqueues of one key at
   * once end with one row, one answering `'queued'` and the other
   * `'duplicate'`. The row is claimable through `claimNext` once
   * `availableAt` has passed.
   */
  abstract enqueueRetry(
    retry: PushOutboxRetry,
  ): Promise<'queued' | 'duplicate'>;

  /**
   * Ends the pending work of devices that no longer exist: every row of these
   * devices whose status is `retryable` or `leased` becomes `completed` with
   * `completed_at` set to `at`, `error_class: 'device_pruned'` and no lease
   * token or expiry. Rows of other devices, and `completed` and `quarantined`
   * rows, are not touched. Answers how many rows changed. An empty or missing
   * list changes nothing. A store failure throws.
   */
  abstract completeForDevices(
    deviceIds: readonly Types.ObjectId[],
    at: Date,
  ): Promise<number>;

  /**
   * Claims at most one row and returns it as the claim left it (the new
   * status, token, expiry and attempt count), or `null` when no row is
   * claimable. One `findOneAndUpdate` with `returnDocument: 'after'` and sort
   * `{ available_at: 1 }`, so the claim is one atomic step: two callers at
   * once never take the same row.
   *
   * A row is claimable when its status is `retryable` and its `available_at`
   * is at or before `claim.now`, or its status is `leased` and its
   * `lease_expires_at` is at or before `claim.now` (the boundary instant
   * itself is claimable). A `pending` row (not a status of this collection's
   * schema, but the filter is what is pinned), a `leased` row with no
   * `lease_expires_at`, and `completed` and `quarantined` rows are never
   * claimed. The clock is the caller's `now`, not the store's.
   *
   * The oldest `available_at` goes first, a lapsed lease included (it sorts
   * by the `available_at` it kept). Rows with equal `available_at` come back
   * in whatever order the store's `push_outbox_dispatch` plan reaches them: no
   * tie-breaker is added. A claim sets `status: 'leased'`, the token and the
   * expiry, and adds 1 to `attempts`. A store failure throws; it is never
   * answered with `null`.
   */
  abstract claimNext(claim: PushOutboxClaim): Promise<PushOutboxRow | null>;

  /**
   * Marks the row sent or moot: `status: 'completed'`, `completed_at` set to
   * `settle.at`, `error_class` set when `settle.errorClass` is non-empty, and
   * the token and expiry removed. Matches on the id and the token: a caller
   * that no longer holds the row changes nothing and gets `'lost'`. The row's
   * `attempts` and `available_at` stay as they were.
   */
  abstract markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite>;

  /**
   * Gives up on the row: `status: 'quarantined'`, `completed_at` set to
   * `settle.at` (as for a completed row), `error_class` set when non-empty,
   * and the token and expiry removed. Same match and same `'lost'` as
   * `markCompleted`. A quarantined row is never retried and never pruned.
   */
  abstract markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite>;

  /**
   * Hands the row back for a later claim: `status: 'retryable'`,
   * `available_at` set, `error_class` set when `retry.errorClass` is
   * non-empty (otherwise the earlier one stays), and the token and expiry
   * removed. Same match and same `'lost'` as `markCompleted`.
   */
  abstract markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: {
      readonly availableAt: Date;
      readonly errorClass?: string;
    },
  ): Promise<PushOutboxWrite>;

  /**
   * Deletes every `completed` row whose `completed_at` is at or before
   * `cutoff` and answers how many went. `quarantined` rows are never deleted.
   * A store failure throws.
   */
  abstract deleteCompletedUpTo(cutoff: Date): Promise<number>;
}
