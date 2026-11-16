import type { Types } from 'mongoose';

import type { AnalyticsOutboxStatus } from './schemas/analytics-outbox.schema';

/**
 * The analytics outbox consumer's side of the `analytics_outbox` collection,
 * as a port of the data-access layer (#6400 Part 8). It holds the one row
 * claim the consumer makes and the three writes that follow it. The writers
 * of the collection (`AnalyticsOutboxService` enqueues and prunes) still use
 * the model until the Part that moves them, and that Part adds its methods
 * here. `MongoAnalyticsOutboxAdapter` is the MongoDB side, and every adapter
 * runs `analytics-outbox.port.contract.ts`.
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
export type AnalyticsOutboxRow = {
  _id: Types.ObjectId;
  source_type: string;
  source_event_id: string;
  event_name: string;
  distinct_id: string;
  payload: Record<string, unknown>;
  occurred_at: Date;
  status: AnalyticsOutboxStatus;
  attempts: number;
  lease_token?: string;
  lease_expires_at?: Date;
  available_at: Date;
  completed_at?: Date;
  last_error?: string;
  delivered_at?: Date;
  error_class?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** What a claim sets on the row it takes. */
export type AnalyticsOutboxClaim = {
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
 * nothing was written. Callers today do not act on it.
 */
export type AnalyticsOutboxWrite = 'applied' | 'lost';

export abstract class AnalyticsOutboxPort {
  /**
   * Claims at most one row and returns it as the claim left it (the new
   * status, token, expiry and attempt count), or `null` when no row is
   * claimable. One `findOneAndUpdate` with `returnDocument: 'after'` and sort
   * `{ createdAt: 1 }`, so the claim is one atomic step: two callers at once
   * never take the same row.
   *
   * A row is claimable when its status is `pending` or `retryable` and its
   * `available_at` is at or before `claim.now`, or its status is `leased` and
   * its `lease_expires_at` is at or before `claim.now` (the boundary instant
   * itself is claimable). A `leased` row with no `lease_expires_at`, and
   * `completed` and `quarantined` rows, are never claimed. The clock is the
   * caller's `now`, not the store's.
   *
   * The oldest `createdAt` goes first. Rows with equal `createdAt` come back
   * in whatever order the store's `analytics_outbox_dispatch` plan reaches
   * them: no tie-breaker is added. A claim sets `status: 'leased'`, the token
   * and the expiry, and adds 1 to `attempts`. A store failure throws; it is
   * never answered with `null`.
   */
  abstract claimNext(
    claim: AnalyticsOutboxClaim,
  ): Promise<AnalyticsOutboxRow | null>;

  /**
   * Marks the row sent: `status: 'completed'`, `completed_at` and
   * `delivered_at` set to `now`, and the token, expiry, `last_error` and
   * `error_class` removed. Matches on the id and the token: a caller that no
   * longer holds the row changes nothing and gets `'lost'`. The row's
   * `attempts` and `available_at` stay as they were.
   */
  abstract markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    now: Date,
  ): Promise<AnalyticsOutboxWrite>;

  /**
   * Gives up on the row: `status: 'quarantined'`, `last_error` and
   * `error_class` set, and the token and expiry removed. Same match and same
   * `'lost'` as `markCompleted`.
   */
  abstract markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    failure: { readonly message: string; readonly errorClass: string },
  ): Promise<AnalyticsOutboxWrite>;

  /**
   * Hands the row back for a later claim: `status: 'retryable'`,
   * `available_at`, `last_error` and `error_class` set, and the token and
   * expiry removed. Same match and same `'lost'` as `markCompleted`.
   */
  abstract markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: {
      readonly availableAt: Date;
      readonly message: string;
      readonly errorClass: string;
    },
  ): Promise<AnalyticsOutboxWrite>;
}
