import type { Types } from 'mongoose';

import type { CampaignOutboxStatus } from './schemas/campaign-outbox.schema';

/**
 * The campaign outbox consumer's side of the `campaign_outbox` collection, as
 * a port of the data-access layer (#6400 Part 15). It holds the one row claim
 * `CampaignOutboxConsumerService` makes, the three writes that follow it
 * (complete, park, settle) and the retention delete.
 * `MongoCampaignOutboxAdapter` is the MongoDB side, and every adapter runs
 * `campaign-outbox.port.contract.ts`.
 *
 * Not in this Part: the other writers of the collection stay on the model.
 * They are `NotificationCampaignService`'s `createIndexes`, its `updateMany`
 * and its `create` of a batch row. A later Part moves them behind this port.
 *
 * A claim on a queue row is not a `LeasePort` lease: the claim fields belong
 * to the row, and each method is one compare-and-set on it.
 */

/**
 * One outbox row as the store holds it, plain. A row claimed through the port
 * carries every field the store holds. The row is read through the schema, so
 * a field the schema defaults (`dispatched`, `attempts`) is present even when
 * the stored row lacks it.
 */
export type CampaignOutboxRow = {
  _id: Types.ObjectId;
  campaign_id: Types.ObjectId;
  /** The send attempt this batch belongs to. */
  send_token: string;
  /** 1-based batch number within the attempt. */
  batch_number: number;
  /** The last user id the previous batch claimed, as a hex string. Absent on the first batch. */
  cursor_after?: string;
  idempotency_key: string;
  status: CampaignOutboxStatus;
  attempts: number;
  lease_token?: string;
  lease_expires_at?: Date;
  available_at: Date;
  completed_at?: Date;
  /** Recipients this batch claimed and dispatched to. */
  dispatched: number;
  error_class?: string;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** What a claim sets on the row it takes. */
export type CampaignOutboxClaim = {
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
export type CampaignOutboxWrite = 'applied' | 'lost';

export abstract class CampaignOutboxPort {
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
   * itself is claimable). A `leased` row with no `lease_expires_at`, and
   * `completed`, `quarantined` and any other status, are never claimed. The
   * clock is the caller's `now`, not the store's.
   *
   * The oldest `available_at` goes first, a lapsed lease included (it sorts
   * by the `available_at` it kept). Rows with equal `available_at` come back
   * in whatever order the store reaches them: no tie-breaker is added. A claim
   * sets `status: 'leased'`, the token and the expiry, and adds 1 to
   * `attempts`. A store failure throws; it is never answered with `null`.
   */
  abstract claimNext(
    claim: CampaignOutboxClaim,
  ): Promise<CampaignOutboxRow | null>;

  /**
   * Ends a drained batch: `status: 'completed'`, `completed_at` set to `at`,
   * `dispatched` set to the count, and the token and expiry removed. Matches
   * on the id and the token: a caller that no longer holds the row changes
   * nothing and gets `'lost'`. Callers today do not act on it. `attempts` and
   * `available_at` stay as they were.
   */
  abstract complete(
    id: Types.ObjectId,
    leaseToken: string,
    done: { readonly at: Date; readonly dispatched: number },
  ): Promise<CampaignOutboxWrite>;

  /**
   * Hands the row back for a later claim without counting the wait as a
   * failure: `status: 'retryable'`, `available_at` set, `attempts` lowered by
   * exactly 1 (the attempt the claim took), and the token and expiry removed.
   * Same match and same `'lost'` as `complete`. Callers today do not act on it.
   */
  abstract parkUntil(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<CampaignOutboxWrite>;

  /**
   * Ends the row without a send: `status` is `'completed'` or
   * `'quarantined'`, `completed_at` is set to `at`, `error_class` is set when
   * `errorClass` is a non-empty string (otherwise an earlier one stays), and
   * the token and expiry are removed. Same match and same `'lost'` as
   * `complete`. Callers today do not act on it. A quarantined row is never
   * claimed again and never pruned.
   */
  abstract settle(
    id: Types.ObjectId,
    leaseToken: string,
    status: 'completed' | 'quarantined',
    settle: { readonly at: Date; readonly errorClass?: string },
  ): Promise<CampaignOutboxWrite>;

  /**
   * Deletes every `completed` row whose `completed_at` is at or before
   * `cutoff` and answers how many went. `quarantined` rows, and every other
   * status, are never deleted. A store failure throws.
   */
  abstract pruneCompleted(cutoff: Date): Promise<number>;
}
