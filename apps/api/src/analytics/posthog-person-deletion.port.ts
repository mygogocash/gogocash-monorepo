import type { Types } from 'mongoose';

import type {
  PosthogPersonDeletionStatus,
  PosthogPersonDeletionVerification,
  PosthogVendorReceipt,
} from './schemas/posthog-person-deletion.schema';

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
 *
 * What a row means (#6645): `suppressed` through the drain means PostHog said
 * so (see `markDone`); a failing request stays `pending` with `error_count`
 * and `last_error` and is never dropped. Known gap, tracked in #6645: nothing
 * consults a row yet to stop a delayed analytics-outbox delivery.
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
  vendor_person_uuids?: string[];
  vendor_person_requested_at?: Date;
  vendor_requests_sent?: number;
  vendor_answers_read?: number;
  vendor_receipt?: PosthogVendorReceipt;
  /** Consecutive errors. A row stored before the field existed has none: read it as 0. */
  error_count?: number;
  verified_at?: Date;
  verification?: PosthogPersonDeletionVerification;
  requested_at: Date;
  createdAt?: Date;
  updatedAt?: Date;
};

/**
 * The queue in numbers (#6645), for the daily ops report. Counts and at most
 * one date; never a field taken from a row. Every row lands in exactly one of
 * `waiting.count`, the four `closed` counts, `failed` and `other`.
 */
export type PosthogPersonDeletionSummary = {
  /** Rows with status `pending` or `leased`. */
  waiting: {
    count: number;
    /** The earliest `requested_at` among waiting rows only; null when none. */
    oldestRequestedAt: Date | null;
    /** Requested strictly more than 14 days before the caller's `now`. */
    olderThan14Days: number;
    /** `error_count` above 0. A row with no `error_count` has no error. */
    withErrors: number;
    /**
     * A request was sent to the provider: a `vendor_job_id` is stored (an
     * answer was read) or `vendor_requests_sent` is a number above 0 (written
     * before every send, so a request may have gone out whose answer was never
     * recorded).
     */
    asked: number;
    /** `count - asked`: no request is known to have been sent. */
    notAsked: number;
    /**
     * Waiting rows whose `requested_at` is missing or not a date. They cannot
     * be aged, so `oldestRequestedAt` and `olderThan14Days` do not see them.
     */
    withoutRequestedAt: number;
  };
  /** Rows with status `suppressed` or `completed`, by how they were closed. */
  closed: {
    /** `verification: 'provider_completed'`, the only proof. */
    proven: number;
    noPersonFound: number;
    personAbsentEventsUnverified: number;
    /**
     * No `verification` (closed before it existed, or by `suppress`), or a
     * label this code does not know.
     */
    unchecked: number;
  };
  /** Status `failed`. Only the old code wrote it; nothing retries these. */
  failed: number;
  /** Any other status. */
  other: number;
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
   * Read only: the queue in numbers (`PosthogPersonDeletionSummary`), from one
   * aggregation that reads no identifying field. The age of a row is compared
   * with the caller's `now`; the adapter reads no clock. An empty collection
   * answers zeros and a null date. A store failure throws.
   */
  abstract summarize(now: Date): Promise<PosthogPersonDeletionSummary>;

  /**
   * Claims at most one row and returns it as the claim left it (the new
   * status, token, expiry and attempt count), or `null` when no row is
   * claimable. One `findOneAndUpdate` with `returnDocument: 'after'` and sort
   * `{ requested_at: 1 }`: the increment and the token are one atomic step.
   *
   * A row is claimable when it is `pending` with `available_at` at or before
   * `claim.now`, or `leased` with `lease_expires_at` at or before `claim.now`
   * (the boundary instant itself is claimable), or `leased` with no
   * `lease_expires_at` at all (a row a crashed process left behind is always
   * recoverable). A `leased` row whose lease has not run out is never claimed:
   * of any number of callers at once, one wins a row. `completed`, `failed`
   * and `suppressed` rows, and a `pending` row with no `available_at`, are
   * never claimed. The clock is the caller's `now`, not the store's.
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
   * Written BEFORE every deletion request is sent: sets `vendor_person_uuids`
   * to `personUuids` when that list is not empty (an empty list leaves the
   * stored list alone, it never clears it), sets `vendor_person_requested_at`
   * to `personRequestedAt` when one is given and the row has none yet (a value
   * already stored is kept), and adds 1 to `vendor_requests_sent`. Matches on
   * the id and the token, otherwise `'lost'` and nothing written: the caller
   * then does not send the request.
   */
  abstract recordAttempt(
    id: Types.ObjectId,
    leaseToken: string,
    attempt: {
      readonly personUuids: readonly string[];
      readonly personRequestedAt?: Date;
    },
  ): Promise<PosthogPersonDeletionWrite>;

  /**
   * Stores person UUIDs found without sending a request: as `recordAttempt`,
   * but `vendor_requests_sent` is not touched.
   */
  abstract recordPersons(
    id: Types.ObjectId,
    leaseToken: string,
    persons: {
      readonly personUuids: readonly string[];
      readonly personRequestedAt?: Date;
    },
  ): Promise<PosthogPersonDeletionWrite>;

  /**
   * A valid answer to a deletion request was read: sets `vendor_job_id` and
   * `vendor_receipt` and adds 1 to `vendor_answers_read`. It never touches
   * `vendor_person_uuids` or `vendor_person_requested_at`. Matches on the id
   * and the token, otherwise `'lost'` and nothing written.
   */
  abstract recordRequest(
    id: Types.ObjectId,
    leaseToken: string,
    request: {
      readonly vendorJobId: string;
      readonly receipt: PosthogVendorReceipt;
    },
  ): Promise<PosthogPersonDeletionWrite>;

  /**
   * The vendor has not finished yet, and the call succeeded: `status:
   * 'pending'`, the new `available_at` and `error_count` 0; the token, expiry
   * and `last_error` removed. Matches on the id and the token, otherwise
   * `'lost'` and nothing written. `attempts` stays.
   */
  abstract markPending(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<PosthogPersonDeletionWrite>;

  /**
   * A vendor call failed: `status: 'pending'`, the new `available_at` and
   * `last_error`, and `error_count` up by 1; the token and expiry removed. Same
   * match and same `'lost'` as `markPending`. A row is never given up on.
   */
  abstract markRetry(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly message: string },
  ): Promise<PosthogPersonDeletionWrite>;

  /**
   * Ends the row: `status: 'suppressed'`, `completed_at` `at`, `verification`,
   * `error_count` 0; the token, expiry, `last_error` and `vendor_person_uuids`
   * removed. `verified_at` is set to `at` ONLY for `provider_completed`, the one
   * outcome that is a proof (PostHog's own status rows say the event deletion
   * completed). `no_person_found` and `person_absent_events_unverified` end the
   * row without proving anything and leave `verified_at` unset. The service
   * calls it with the two non-proof labels only when no UUID is stored and 24
   * hours have passed since the last answered request. Same match and same
   * `'lost'` as `markPending`.
   */
  abstract markDone(
    id: Types.ObjectId,
    leaseToken: string,
    done: {
      readonly at: Date;
      readonly verification: PosthogPersonDeletionVerification;
    },
  ): Promise<PosthogPersonDeletionWrite>;
}
