import type { Types } from 'mongoose';

import type { AnalyticsOutboxStatus } from './schemas/analytics-outbox.schema';

/**
 * The `analytics_outbox` collection as a port of the data-access layer
 * (#6400 Part 8 and Part 14). It holds the one row claim the consumer makes
 * and the three writes that follow it (Part 8), and the two writes of
 * `AnalyticsOutboxService`, the enqueue and the prune of delivered rows
 * (Part 14). `MongoAnalyticsOutboxAdapter` is the MongoDB side, and every
 * adapter runs `analytics-outbox.port.contract.ts`.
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
 * What an enqueue stores. `(sourceType, sourceEventId)` is the row's unique
 * key. The store adds `status: 'pending'` and `attempts: 0` itself: a new row
 * always starts there.
 */
export type AnalyticsOutboxEnqueue = {
  readonly sourceType: string;
  readonly sourceEventId: string;
  readonly eventName: string;
  readonly distinctId: string;
  readonly payload: Record<string, unknown>;
  readonly occurredAt: Date;
  /** The application clock: when the row first becomes claimable. */
  readonly availableAt: Date;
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
   * Removes the row the caller holds: a delete filtered on the id AND the
   * lease token. A row held by another consumer (a later claim changed the
   * token), or already gone, is left alone and the answer is `'lost'`. No other
   * row is touched. Used when the row's member has asked to be erased: the
   * payload is that member's data, so the row is deleted, not kept as
   * `completed` or `quarantined`. A store failure throws.
   */
  abstract discard(
    id: Types.ObjectId,
    leaseToken: string,
  ): Promise<AnalyticsOutboxWrite>;

  /**
   * Hands the row back for a later claim WITHOUT counting the claim: as
   * `markRetryable` (`status: 'retryable'`, `available_at`, `last_error` and
   * `error_class` set, token and expiry removed), and `attempts` is brought
   * back down by 1, the one the claim added. For a hand-back that is not a
   * failed delivery (the erased-member check could not be made): any number of
   * them leaves `attempts` where it was, so they never push a healthy row
   * toward quarantine. Same match and same `'lost'` as `markCompleted`.
   */
  abstract parkUntil(
    id: Types.ObjectId,
    leaseToken: string,
    park: {
      readonly availableAt: Date;
      readonly message: string;
      readonly errorClass: string;
    },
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

  /**
   * Stores one `pending` row with `attempts: 0` and the nine fields given
   * (`source_type`, `source_event_id`, `event_name`, `distinct_id`, `payload`,
   * `occurred_at`, `status`, `attempts`, `available_at`), unless a row with the
   * same `(source_type, source_event_id)` exists. It answers the row as the
   * store holds it, plain: the one it just wrote, or the existing one.
   *
   * A duplicate changes nothing: not the payload, not `occurred_at`, not
   * `available_at`, and not the `status` of a row that has moved on to
   * `leased`, `retryable`, `completed` or `quarantined`. It is not an error. (The MongoDB adapter's Mongoose
   * `timestamps` still move the row's `updatedAt`; no other field changes.)
   * Concurrent enqueues of one key leave one row and each answers it, because
   * the store's unique key on the pair makes the upsert safe to retry. An
   * empty `payload` is stored and answered as `{}`. A store failure throws.
   */
  abstract enqueue(row: AnalyticsOutboxEnqueue): Promise<AnalyticsOutboxRow>;

  /**
   * Deletes every row whose `status` is `completed` and whose `delivered_at`
   * is at or before `cutoff` (the boundary instant is deleted), and answers
   * how many it deleted; 0 when nothing matched. A `completed` row after the
   * cutoff, a `completed` row with no `delivered_at`, and a row of any other
   * status are never deleted. The cutoff is the caller's, not the store's
   * clock. A store failure throws; it is never answered with 0.
   */
  abstract deleteDeliveredUpTo(cutoff: Date): Promise<number>;
}
