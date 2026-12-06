import type {
  AffiliateMintReservationFailureCode,
  AffiliateMintReservationStatus,
} from './schemas/affiliate-mint-reservation.schema';

/**
 * The distributed mint reservation (#6465 Part 7a): the lock that lets one
 * member mint one tracking link for one offer, merchant and destination at a
 * time, across every replica, and never twice. It is one row per
 * reservation id in `affiliate_mint_reservations`. `InvolveService` sends 14
 * commands on it today (`involve.service.ts:1700-2290` and `:2663`); each
 * method below is one of them, and `findById` is two, because the winner
 * read after a lost insert (`:1716`) and the poll read (`:2663`) send the
 * same command.
 *
 * What stays in the service: which method follows which, the identity
 * check on every row it is given, the retries of `persistProviderResult`,
 * the 503 and 422 answers, and every log line. A store failure throws the
 * store's error, unchanged: no method answers `null`, `false` or
 * `'duplicate'` when the store fails, so the service keeps today's handling
 * of each failure. The one store error read here is the duplicate key of
 * `acquire`, and it never leaves the port. Nothing here logs.
 *
 * No value that crosses the port carries a database type. The member's id
 * is 24 hex digits, answered in lower case. A date is a `Date`. The
 * reservation id is the text the service makes from the identity.
 *
 * The clock: every method that read the clock on main takes `now`, and
 * reads no other clock. Every time a method writes or compares is `now`
 * plus or minus a fixed span, as on main: the lease and the rejection
 * cooldown below (both were private to the service), the retention
 * (`AFFILIATE_MINT_RESERVATION_RETENTION_MS`, the schema's) and the stuck
 * grace (`STUCK_RESERVATION_GRACE_MS`, the stuck sweep's). A method sets a
 * lease only where main set one (`:1691`, `:1744`, `:1774`, `:1839`,
 * `:1930`, `:1960`, `:2013`), and nothing else renews it.
 *
 * The filters are each method's own, as on main. Two methods never share
 * one: `markProviderRejected` is fenced by the owner and the attempt and has
 * no lease bound, while `markReservationCommitted` is fenced by neither.
 *
 * `involve-mint-reservation.port.contract.ts` is what every adapter keeps.
 * `testing/fake-involve-mint-reservation-store.ts` keeps it in memory; the
 * MongoDB adapter (Part 7b) keeps it on a real replica set.
 */

/**
 * How long a take holds the reservation before another caller may reclaim
 * it. Main: `MINT_LEASE_MS` (`involve.service.ts:226`), whose comment gives
 * the reason for two minutes.
 */
export const MINT_RESERVATION_LEASE_MS = 120_000;

/**
 * How long a definitive provider rejection blocks a retake of the
 * reservation. Main: `PROVIDER_REJECTION_RETRY_COOLDOWN_MS`
 * (`involve.service.ts:247`).
 */
export const MINT_RESERVATION_REJECTION_COOLDOWN_MS = 30_000;

/**
 * A reservation row as the store holds it. A field the stored row lacks is
 * no key: a row is never answered with a key whose value is `undefined`.
 * `user_id` is the member's id as 24 lower-case hex digits; a stored row
 * whose `user_id` is null answers `null`, and one that lacks it answers no
 * key, never the text `'null'`. A `user_id` stored as anything
 * but the store's id type (lower-case hex text, say) answers `null`: no
 * answer may name the member, and the service refuses such a row as main
 * did, with the TypeError its identity check threw (a 500).
 */
export type MintReservationRow = {
  _id: string;
  source: 'involve';
  user_id?: string | null;
  offer_id: number;
  merchant_id: number;
  destination_hash: string;
  destination_url: string;
  status: AffiliateMintReservationStatus;
  owner_token: string;
  attempt_token: string;
  lease_expires_at: Date;
  provider_started_at?: Date;
  provider_succeeded_at?: Date;
  provider_rejected_at?: Date;
  provider_status_code?: number;
  committed_at?: Date;
  pre_mint_failed_at?: Date;
  failure_code?: AffiliateMintReservationFailureCode;
  tracked_deeplink?: string;
  /** The retention TTL reads it. Never present on a started or succeeded row. */
  expires_at?: Date;
  created_at: Date;
  updated_at: Date;
  ops_alerted_at?: Date;
};

/** The member, offer, merchant and destination one reservation is for. */
export type MintReservationIdentity = {
  source: 'involve';
  /** The member's id, as 24 hex digits. */
  userId: string;
  offerId: number;
  merchantId: number;
  /** The SHA-256 of the canonical destination (the general sentinel for none). */
  destinationHash: string;
  /** The canonical destination; `''` for the general link. */
  destinationUrl: string;
};

/**
 * Who holds a reservation. Every take mints both tokens afresh, so the pair
 * is the fence: a write fenced by it lands only for the take that made it.
 */
export type MintReservationHolder = {
  ownerToken: string;
  attemptToken: string;
};

/** A definitive refusal from the provider, as the reservation records it. */
export type MintReservationRejection = {
  /** The provider's HTTP status, or the status the service records for it. */
  statusCode: number;
  failureCode: AffiliateMintReservationFailureCode;
};

/**
 * What a first take answered. `'inserted'` carries the row as it was sent,
 * not read back, as main returned it (`:1709`). `'duplicate'` means a
 * reservation with this id is stored already and nothing was written: the
 * caller reads the winner with `findById`.
 */
export type MintReservationAcquired =
  { outcome: 'inserted'; row: MintReservationRow } | { outcome: 'duplicate' };

export abstract class InvolveMintReservationPort {
  /**
   * The first take of a reservation (`:1708`). Sends one insert of a new row
   * with these fields, in this order: `_id`, `source`, `user_id` (as the
   * store's id type), `offer_id`, `merchant_id`, `destination_hash`,
   * `destination_url`, `status: 'reserved'`, `owner_token`,
   * `attempt_token`, `lease_expires_at` (`now` plus the lease),
   * `expires_at` (`now` plus the retention), `created_at` and `updated_at`
   * (`now`).
   *
   * - `'inserted'` with the row it sent.
   * - `'duplicate'` when the store refuses the insert because a row with
   *   this id is stored already. Nothing is written. The duplicate-key code
   *   is read here and nowhere else.
   * - Any other failure throws the store's error. A `userId` that is not 24
   *   hex digits throws before anything is sent.
   *
   * It does not read the winner. Main read it inside the insert's `catch`
   * (`:1716`), so a failed winner read escaped as the store's own error
   * while a failed insert became a 503; the caller keeps that split by
   * calling `findById` itself.
   */
  abstract acquire(
    id: string,
    identity: MintReservationIdentity,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationAcquired>;

  /**
   * The row with this id, whole, or `null` (`:1716` and `:2663`). Sends one
   * read with `_id` alone, no projection. Throws the store's error.
   */
  abstract findById(id: string): Promise<MintReservationRow | null>;

  /**
   * Takes over a reservation whose take never reached the provider and
   * whose lease has run out (`:1733`). One atomic find-and-update with
   * `_id`, `status: 'reserved'`, `lease_expires_at` at or before `now`, and
   * `provider_started_at` absent, in this key order; it sets `owner_token`
   * and `attempt_token` to the holder's, the lease and the retention from
   * `now`, and `updated_at`, and answers the row after the update.
   *
   * `null` when no row matches, and then nothing is written: a live lease,
   * another status, or a row whose provider call started (a
   * `provider_started_at` stored as null counts as present). Of two callers
   * at once, at most one takes it. Throws the store's error.
   */
  abstract reclaimExpiredUnstarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null>;

  /**
   * Takes over a reservation whose take failed before the provider was
   * called (`:1763`). One atomic find-and-update with `_id`,
   * `status: 'pre_mint_failed'` and `provider_started_at` absent: the lease
   * is not read, so the row is free at once. It sets `status: 'reserved'`,
   * the holder's tokens, the lease and the retention from `now`, and
   * `updated_at`, removes `pre_mint_failed_at` and `failure_code`, and
   * answers the row after. `null` when no row matches; at most one of two
   * callers at once takes it. Throws the store's error.
   */
  abstract reclaimPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null>;

  /**
   * Takes over a reservation the provider refused once its cooldown has
   * passed (`:1949`). One atomic find-and-update with `_id`,
   * `status: 'provider_rejected'` and `lease_expires_at` at or before `now`.
   * It sets `status: 'reserved'`, the holder's tokens, the lease and the
   * retention from `now`, and `updated_at`, removes `provider_started_at`,
   * `provider_rejected_at`, `provider_status_code` and `failure_code`, and
   * answers the row after. `null` when no row matches; at most one of two
   * callers at once takes it. Throws the store's error.
   */
  abstract reclaimProviderRejected(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null>;

  /**
   * Thaws a reservation whose provider call ended uncertain (#2161,
   * `:2000`), only after the stuck grace: one atomic find-and-update with
   * `_id`, `status: 'provider_started'`, `lease_expires_at` at or before
   * `now` minus the grace (`STUCK_RESERVATION_GRACE_MS`, the stuck sweep's
   * own), and `tracked_deeplink` and `provider_status_code` both absent.
   * It sets `status: 'reserved'`, the holder's tokens, the lease and the
   * retention from `now`, and `updated_at`, removes `provider_started_at`
   * and `ops_alerted_at`, and answers the row after.
   *
   * `null` when no row matches: inside the grace, or when the row holds a
   * link or a provider status (stored as null counts as present). The
   * service's own checks before it (the destination index and the cached
   * link) stay in the service. At most one of two callers at once takes it.
   * Throws the store's error.
   */
  abstract reclaimExpiredUncertainProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null>;

  /**
   * Records that the holder's take failed before the provider was called
   * (`:1797`): one update with `_id`, `status: 'reserved'`, `owner_token`,
   * `attempt_token` and `provider_started_at` absent, and no lease bound.
   * It sets `status: 'pre_mint_failed'`, `pre_mint_failed_at` (`now`),
   * `failure_code: 'upstream_auth_failed'` (the one failure before the
   * provider: the Involve sign-in), the retention from `now`, and
   * `updated_at`. Answers whether a row matched. Throws the store's error.
   */
  abstract markPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean>;

  /**
   * Fences the provider call (`:1826`): one update with `_id`,
   * `status: 'reserved'`, `owner_token`, `attempt_token`,
   * `lease_expires_at` after `now`, and `provider_started_at` absent. It
   * sets `status: 'provider_started'`, `provider_started_at` (`now`), the
   * lease from `now` and `updated_at`, and removes `expires_at`, so the
   * retention TTL can never delete an uncertain result. Answers whether a
   * row matched: `false` once the lease has run out. Throws the store's
   * error.
   */
  abstract markProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean>;

  /**
   * Records a definitive provider refusal (`:1917`): one update with `_id`,
   * `status: 'provider_started'`, `owner_token` and `attempt_token`, and no
   * lease bound. It sets `status: 'provider_rejected'`,
   * `provider_rejected_at` (`now`), `provider_status_code`, `failure_code`,
   * the lease to `now` plus the rejection cooldown, the retention from
   * `now`, and `updated_at`. Answers whether a row matched. Throws the
   * store's error.
   */
  abstract markProviderRejected(
    id: string,
    holder: MintReservationHolder,
    rejection: MintReservationRejection,
    now: Date,
  ): Promise<boolean>;

  /**
   * Stores the provider's tracked link (`:2046`): one atomic
   * find-and-update with `_id`, `status: 'provider_started'`,
   * `owner_token`, `attempt_token` and `lease_expires_at` after `now`. It
   * sets `status: 'provider_succeeded'`, `tracked_deeplink`,
   * `provider_succeeded_at` (`now`) and `updated_at`, removes `expires_at`,
   * and answers the row after. It does not touch the lease. `null` when no
   * row matches (the lease ran out, or another take holds it). One call is
   * one attempt; the retries stay in the service. Throws the store's error.
   */
  abstract persistProviderResult(
    id: string,
    holder: MintReservationHolder,
    trackedDeeplink: string,
    now: Date,
  ): Promise<MintReservationRow | null>;

  /**
   * The durable result a completion reads before it caches the link
   * (`:2123`): one read with `_id`, `status` `provider_succeeded` or
   * `committed`, and `tracked_deeplink`, and, with a fence, `owner_token`
   * and `attempt_token` as well. `null` when no row matches. Throws the
   * store's error.
   */
  abstract findDurableResult(
    id: string,
    trackedDeeplink: string,
    fence: MintReservationHolder | null,
  ): Promise<MintReservationRow | null>;

  /**
   * Commits a durable result once its link is cached (`:2202`): one update
   * with `_id`, `status` `provider_succeeded` or `committed`, and
   * `tracked_deeplink`, fenced by no owner or attempt. It sets
   * `status: 'committed'`, `committed_at` and `updated_at` (`now`) and the
   * retention from `now`. Answers whether a row matched: `false` is an
   * answer, not a failure. Main read the clock three times for these three
   * values; one `now` serves them here. Throws the store's error.
   */
  abstract markReservationCommitted(
    id: string,
    trackedDeeplink: string,
    now: Date,
  ): Promise<boolean>;

  /**
   * Commits a succeeded reservation whose link a cache hit found
   * (`:2249`): one update with `_id`, `status: 'provider_succeeded'`,
   * `source`, `user_id` (as the store's id type), `offer_id`,
   * `merchant_id`, `destination_hash`, `destination_url` and
   * `tracked_deeplink`, in this key order. It sets `status: 'committed'`,
   * `committed_at` and `updated_at` (`now`) and the retention from `now`.
   * Answers nothing, as main read nothing back. Throws the store's error,
   * and for a `userId` that is not 24 hex digits.
   */
  abstract reconcileProviderSucceededFromCache(
    id: string,
    identity: MintReservationIdentity,
    trackedDeeplink: string,
    now: Date,
  ): Promise<void>;
}
