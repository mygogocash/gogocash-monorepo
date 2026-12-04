import type { TransactionToken } from 'src/data-access/transaction.port';
import type { AffiliateMintReservation } from 'src/involve/schemas/affiliate-mint-reservation.schema';

/**
 * A mint reservation as the store holds it (#6402 Part 32). The reservations
 * have no model: rows come back as stored, with no schema cast, so a field
 * the row lacks stays absent and a stored null stays null. The service reads
 * every field through its own checks.
 */
export type StuckReservationRecord = AffiliateMintReservation;

/**
 * The bounded identity a cached tracking link is stored under: the source,
 * the member, the programme, the merchant and the destination hash. The
 * values are the reservation's own, as stored.
 */
export type CachedDeeplinkIdentity = Pick<
  AffiliateMintReservation,
  'source' | 'user_id' | 'offer_id' | 'merchant_id' | 'destination_hash'
>;

/**
 * A cached tracking link as the store holds it. The service trusts none of
 * these values: it compares each with the reservation and checks the link.
 */
export type CachedDeeplinkRow = {
  _id?: unknown;
  source?: unknown;
  user_id?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  destination_hash?: unknown;
  destination_url?: unknown;
  deeplink?: unknown;
  [field: string]: unknown;
};

/** Adopting one cached link for a stuck reservation, inside a run. */
export type StuckReservationAdoption = {
  /** The reservation id the sweep listed. */
  id: string;
  /** The reservation as the run read it: its identity is the write's fence. */
  seen: StuckReservationRecord;
  /** The lease must have ended at or before this time. */
  cutoff: Date;
  /** The cached link the service proved, stored as `tracked_deeplink`. */
  trackedDeeplink: string;
  /** Stored as `provider_succeeded_at` and `updated_at`. */
  at: Date;
};

/**
 * The mint reservations the admin stuck-reservation page and its auto-clear
 * sweep read and write, and the cached tracking links they read (#6402
 * Part 32). Every method rejects when the store fails; none answers an empty
 * list, a null or a refusal for a store failure. A method that takes a token
 * runs inside that transaction, sees its writes, and commits or rolls back
 * with it.
 */
export abstract class StuckReservationsPort {
  /**
   * Every reservation whose status is `provider_started` and whose lease
   * ended at or before `cutoff` (a lease that ends exactly at `cutoff` is
   * included), in store order. A row with no lease time, or any other
   * status, is left out. Outside any transaction.
   */
  abstract listStartedLeasedBy(cutoff: Date): Promise<StuckReservationRecord[]>;

  /**
   * At most two cached links stored under exactly `identity`, in store
   * order: all five values must be equal, each in its own type. Two rows
   * answer two, never one of them chosen. With a token the read runs inside
   * that transaction; without one, outside any.
   */
  abstract findCachedDeeplinks(
    identity: CachedDeeplinkIdentity,
    tx?: TransactionToken,
  ): Promise<CachedDeeplinkRow[]>;

  /** The reservation stored under `id`, or null. Outside any transaction. */
  abstract findReservation(id: string): Promise<StuckReservationRecord | null>;

  /**
   * Inside `tx`: the reservation stored under `id` while its status is
   * `provider_started` and its lease ended at or before `cutoff`; null
   * otherwise.
   */
  abstract findAdoptable(
    id: string,
    cutoff: Date,
    tx: TransactionToken,
  ): Promise<StuckReservationRecord | null>;

  /**
   * Inside `tx`: the reservation stored under `id` while it is still the row
   * `seen`: `provider_started`, the same source, member, programme, merchant,
   * destination hash, destination and lease time, the same provider answer
   * code (or still none, when `seen` had no such field), and no tracked link.
   * Null when any of these changed.
   */
  abstract findUnchanged(
    id: string,
    seen: StuckReservationRecord,
    tx: TransactionToken,
  ): Promise<StuckReservationRecord | null>;

  /**
   * Inside `tx`: marks the reservation `provider_succeeded` with the adopted
   * link, the time as `provider_succeeded_at` and `updated_at`, and drops its
   * `ops_alerted_at`, only while it is still `provider_started` under the
   * identity of `seen` (source, member, programme, merchant, destination hash
   * and destination), its lease ended at or before `cutoff`, its provider
   * answer code is still that of `seen` (or still absent), and it has no
   * tracked link. Answers `'adopted'` when exactly one row matched and
   * changed, `'not_adopted'` otherwise.
   */
  abstract adoptTrackedDeeplink(
    adoption: StuckReservationAdoption,
    tx: TransactionToken,
  ): Promise<'adopted' | 'not_adopted'>;

  /**
   * Inside `tx`: marks the reservation `provider_rejected`, `at` as its
   * `updated_at`, and drops its `ops_alerted_at`, only while it is still the
   * row `seen` (the conditions of `findUnchanged`). Answers `'released'`
   * when exactly one row matched and changed, `'fence_lost'` otherwise.
   */
  abstract releaseAsRejected(
    id: string,
    seen: StuckReservationRecord,
    at: Date,
    tx: TransactionToken,
  ): Promise<'released' | 'fence_lost'>;

  /**
   * Inside `tx`, the first write of a run the auto-clear cron fences
   * (#6358 Part 2): rejects with `WriteFenceLostError` when the scheduler
   * lock changed hands since the run started, so the run commits nothing.
   * Outside a fenced run it writes nothing and resolves.
   */
  abstract assertWriteFence(tx: TransactionToken): Promise<void>;
}
