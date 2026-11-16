import type { Types } from 'mongoose';

import type { PosthogPersonDeletionStatus } from './schemas/posthog-person-deletion.schema';

/**
 * The PostHog person-deletion service's side of the `posthog_person_deletions`
 * collection, as a port of the data-access layer (#6400 Part 11). Every read
 * and write `PosthogPersonDeletionService` makes on the collection is a method
 * here, the row claim included. `MongoPosthogPersonDeletionAdapter` is the
 * MongoDB side, and every adapter runs `posthog-person-deletion.port.contract.ts`.
 *
 * A claim on a queue row is not a `LeasePort` lease: the claim fields belong
 * to the row, and each claim or write is one compare-and-set on it.
 *
 * One row per `distinct_id`, ever: the unique index on `distinct_id` makes a
 * request a tombstone, so a member has at most one row whatever its status.
 */

/**
 * One deletion request as the store holds it, plain. A row the port answers
 * carries every field the store holds.
 */
export type PosthogPersonDeletionRow = {
  _id: Types.ObjectId;
  distinct_id: string;
  user_id_hash?: string;
  status: PosthogPersonDeletionStatus;
  attempts: number;
  available_at: Date;
  lease_token?: string;
  lease_expires_at?: Date;
  completed_at?: Date;
  last_error?: string;
  vendor_job_id?: string;
  requested_at: Date;
  createdAt?: Date;
  updatedAt?: Date;
};

/** What a claim sets on the row it takes. */
export type PosthogPersonDeletionClaim = {
  /** The caller's fresh token. Every later token-checked write must present it. */
  readonly leaseToken: string;
  /** The application clock the eligibility test compares against. */
  readonly now: Date;
  /** The expiry the claim stores: the caller's `now` plus its lease length. */
  readonly leaseExpiresAt: Date;
};

/**
 * Whether a token-checked write changed a row. `'lost'` means no row with that
 * id holds that token any more (a later claimer took it, a suppression cleared
 * it, or the row is gone): nothing was written. Callers today do not act on it.
 */
export type PosthogPersonDeletionWrite = 'applied' | 'lost';

export abstract class PosthogPersonDeletionPort {
  /**
   * Asks for a deletion: a row for `distinctId` with status `pending`,
   * `attempts` 0, `available_at` and `requested_at` both `now`, and
   * `user_id_hash` when given. One upsert that only sets those fields when it
   * inserts, so a `distinct_id` that already has a row, in any status, is
   * answered as it is and never re-armed. Two enqueues at once for one
   * `distinct_id` leave one row. Answers the row as the store holds it.
   */
  abstract enqueue(input: {
    readonly distinctId: string;
    readonly userIdHash?: string;
    readonly now: Date;
  }): Promise<PosthogPersonDeletionRow>;

  /**
   * The tombstone: `status: 'suppressed'` and `completed_at: now` on the row
   * for `distinctId`, the token and expiry removed, and `last_error` set to
   * `reason` when one is given (an absent reason leaves `last_error` as it
   * was). A distinct id with no row gets one (`attempts` 0, `available_at` and
   * `requested_at` `now`). Not guarded by a lease token: it ends whatever claim
   * is held. Answers the row as the store holds it.
   */
  abstract suppress(
    distinctId: string,
    now: Date,
    reason?: string,
  ): Promise<PosthogPersonDeletionRow>;

  /** True when a row for `distinctId` has status `completed` or `suppressed`. */
  abstract isSuppressed(distinctId: string): Promise<boolean>;

  /** How many rows have status `pending` or `leased`. */
  abstract countQueued(): Promise<number>;

  /**
   * Claims at most one row and returns it as the claim left it (the new
   * status, token, expiry and attempt count), or `null` when no row is
   * claimable. One `findOneAndUpdate` with `returnDocument: 'after'` and sort
   * `{ requested_at: 1 }`: the increment and the token are one atomic step.
   *
   * A row is claimable when its status is `pending` or `leased` and its
   * `available_at` is at or before `claim.now` (the boundary instant itself is
   * claimable). `lease_expires_at` is NOT consulted: a `leased` row is
   * claimable again whether its lease still runs, ran out, or is absent, so a
   * held claim does not keep a second caller off the row. Today's behaviour,
   * pinned as it is; a fix is its own change. `completed`, `failed` and
   * `suppressed` rows, and a row with no `available_at`, are never claimed.
   * The clock is the caller's `now`, not the store's.
   *
   * The oldest `requested_at` goes first. Rows with equal `requested_at` come
   * back in whatever order the store's `posthog_person_deletion_dispatch` plan
   * reaches them: no tie-breaker is added. A claim sets `status: 'leased'`, the
   * token and the expiry, and adds 1 to `attempts`; it does not clear
   * `last_error` or `vendor_job_id`. A store failure throws; it is never
   * answered with `null`.
   */
  abstract claimNext(
    claim: PosthogPersonDeletionClaim,
  ): Promise<PosthogPersonDeletionRow | null>;

  /**
   * Records the vendor-side reference on the row. Matches on the id only, not
   * on a token: a caller that lost its lease still writes it. Sets
   * `vendor_job_id` and nothing else. `'missing'` when no row has that id.
   */
  abstract recordVendorJob(
    id: Types.ObjectId,
    vendorJobId: string,
  ): Promise<'applied' | 'missing'>;

  /**
   * The vendor has not confirmed yet: `status: 'pending'` and the new
   * `available_at`; the token, expiry and `last_error` removed. Matches on the
   * id and the token, otherwise `'lost'` and nothing written. `attempts` stays.
   */
  abstract markPending(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<PosthogPersonDeletionWrite>;

  /**
   * A vendor call failed below the attempt limit: `status: 'pending'`, the new
   * `available_at` and `last_error`; the token and expiry removed. Same match
   * and same `'lost'` as `markPending`.
   */
  abstract markRetry(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly message: string },
  ): Promise<PosthogPersonDeletionWrite>;

  /**
   * Gives up on the request: `status: 'failed'` and `last_error`; the token and
   * expiry removed. A `failed` row is never claimed again. Same match and same
   * `'lost'` as `markPending`.
   */
  abstract markFailed(
    id: Types.ObjectId,
    leaseToken: string,
    message: string,
  ): Promise<PosthogPersonDeletionWrite>;
}
