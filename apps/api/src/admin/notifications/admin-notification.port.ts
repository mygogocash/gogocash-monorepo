/**
 * AdminNotificationPort: the data-access port of `admin/notifications`
 * (#6402 Part 9). `AdminNotificationService` reads and writes the store only
 * through it. `MongoAdminNotificationAdapter` is the MongoDB side, and every
 * adapter runs `admin-notification.port.contract.ts`.
 *
 * Every method is a query the service sent before the move, call for call.
 * Five reads find the open work the bell lists, one reads the members named
 * on pending withdrawals, one reads this admin's read marks, one writes them,
 * and one makes sure the store keeps one read mark per admin and item.
 *
 * No method returns a store type. A row's id and a member id cross as the text
 * of the id (24 hex characters, or the stored text of a reservation's digest),
 * and the adapter turns the text back into the store's own kind where it
 * filters on it. A row has exactly the fields its caller reads: a field the
 * stored row lacks is absent, one stored as null stays null, and every other
 * value crosses as stored.
 *
 * Each read keeps its filter, sort and limit. The limit is an argument: the
 * service that reads `hasMore` from a full bucket is the one that chooses it,
 * and it is a positive whole number. Rows that tie on the sort key come in no
 * promised order. A store failure throws: no method answers an empty list, a
 * zero or a missing row for a database that is down. The service decides
 * which failures the bell survives, and logs them; no method logs.
 */
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type { AdminNotificationReadIndexResult } from './admin-notification-read-index';

/** A withdrawal waiting for approval. `user_id` is the member's id as text. */
export type PendingWithdrawalRow = {
  _id: string;
  /** Absent when the withdrawal names no member (missing, null or empty). */
  user_id?: string;
  amount_net?: number;
  currency?: string;
  createdAt?: Date;
};

/** A brand waiting for review. */
export type PendingReviewOfferRow = {
  _id: string;
  offer_name?: string;
  offer_name_display?: string;
  partner_display_name?: string;
  source?: string;
  createdAt?: Date;
};

/**
 * A mint reservation whose provider call started and never reported back.
 * Its `_id` is the stored digest of the reservation (64 hex characters).
 */
export type StuckReservationRow = {
  _id: string;
  offer_id?: number;
  lease_expires_at?: Date;
};

/** A conversion frozen for a missing click record. */
export type OnHoldConversionRow = {
  _id: string;
  conversion_id?: number | string;
  offer_name?: string;
  datetime_conversion?: Date;
};

/** A missing-cashback claim a member raised that nobody has finished. */
export type OpenMissingOrderClaimRow = {
  _id: string;
  offer_name?: string;
  status?: string;
  createdAt?: Date;
};

/** A member's name, by the member's id as text. */
export type MemberNameRow = {
  _id: string;
  username?: string;
};

/**
 * What marking keys read did.
 *
 * `marked`: every key is marked for this admin, and `inserted` counts the
 * marks this call added (a key this admin had already marked adds none).
 *
 * `index_repair_failed` (MongoDB only): a write was refused by a unique index
 * that the store had to repair first (`ensureReadIndex`), and the repair
 * itself failed. `inserted` counts the marks added before the refusal,
 * `failure` is what the repair threw, as it threw it, and nothing more was
 * written. The service logs it and answers the count; a store whose
 * uniqueness is per admin and item from the start never answers it.
 */
export type MarkReadResult =
  | { outcome: 'marked'; inserted: number }
  | { outcome: 'index_repair_failed'; inserted: number; failure: unknown };

export abstract class AdminNotificationPort {
  /**
   * Withdrawals whose status is `pending`, in `countrySet`, newest `createdAt`
   * first, at most `limit` of them. `'all'` reads every market. A list of
   * markets reads a withdrawal whose `market` is one of them; when the home
   * market (`TH`) is in the list, a withdrawal with no market, or a null one,
   * is read too (it was stored before markets were recorded). An empty list
   * reads nothing. The limit counts only withdrawals that qualify.
   */
  abstract pendingWithdrawals(
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<PendingWithdrawalRow[]>;

  /**
   * Offers whose status is `pending_review`, readable in `countrySet`, newest
   * `createdAt` first, at most `limit` of them. `'all'` reads every offer. A
   * list of markets reads an offer that is global (`is_global` true) or whose
   * country tokens (`countries_iso`) hold one of the markets, `INTERNATIONAL`
   * or `GLOBAL`. An empty list reads nothing.
   */
  abstract pendingReviewOffers(
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<PendingReviewOfferRow[]>;

  /**
   * Mint reservations whose status is `provider_started`, the earliest
   * `lease_expires_at` first, at most `limit` of them.
   */
  abstract stuckReservations(limit: number): Promise<StuckReservationRow[]>;

  /**
   * Conversions whose status is `quarantined` and whose freeze reason is
   * `unmatched_attribution`, newest `datetime_conversion` first, at most
   * `limit` of them. A conversion frozen for another reason, or for none, and
   * one in another status, are absent.
   */
  abstract onHoldConversions(limit: number): Promise<OnHoldConversionRow[]>;

  /**
   * Missing-order claims whose status is `pending` or `under_review`, newest
   * `createdAt` first, at most `limit` of them. A finished claim is absent.
   */
  abstract openMissingOrderClaims(
    limit: number,
  ): Promise<OpenMissingOrderClaimRow[]>;

  /**
   * The members with these ids (24 hex characters each), with each one's
   * `username` as stored. An id with no member stored is absent. No promised
   * order. Text that is not 24 hex characters fails the read.
   */
  abstract memberNames(memberIds: readonly string[]): Promise<MemberNameRow[]>;

  /**
   * Of `itemKeys`, the keys this admin has marked read. Another admin's mark
   * on the same key is not read. No promised order.
   */
  abstract readItemKeys(
    itemKeys: readonly string[],
    adminId: string,
  ): Promise<string[]>;

  /**
   * Marks each key read for this admin, at `readAt`. A key this admin has not
   * marked gets one mark; a key this admin has already marked keeps its mark
   * and its first read time; another admin's mark on the same key is never
   * changed. The keys are distinct, and the service never passes none. A
   * store failure throws.
   */
  abstract markRead(
    itemKeys: readonly string[],
    adminId: string,
    readAt: Date,
  ): Promise<MarkReadResult>;

  /**
   * Makes sure the store refuses a second mark by one admin on one item and
   * lets two admins each mark the same item. Answers what it had to change:
   * `ready` (nothing), `created_new`, `dropped_old`, or `migrated` (both). A
   * store failure throws.
   */
  abstract ensureReadIndex(): Promise<AdminNotificationReadIndexResult>;
}
