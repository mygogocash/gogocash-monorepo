/**
 * The alert sweeps' reads and stamps, as a port of the data-access layer
 * (#6401 Part 7). Three services go through it: the pending-offer sweep
 * (`OfferPendingReviewAlertService`), the stuck mint-reservation sweep
 * (`StuckMintReservationAlertService`) and the untagged-order report and
 * alert (`UntaggedOrdersWeeklyService`). `MongoAlertSweepsAdapter` is the
 * MongoDB side, and every adapter runs `alert-sweeps.port.contract.ts`.
 *
 * A store failure throws. No method answers an empty list or a successful
 * stamp for one: each caller turns a failure into its own `failed` status,
 * and a sweep that cannot stamp leaves its rows for the next pass.
 *
 * No method returns a store type. An offer id and a brand id cross as the
 * text of the id, and the adapter turns the text back into the store's own
 * kind when it writes. A reservation id is text in every store.
 *
 * The two stamps write `ops_alerted_at` and nothing else a caller reads. A
 * stamp carries no guard: a listed row is stamped whatever its status and
 * whatever stamp it already had, so a sweep that read a row and lost a race
 * still marks it announced. The time comes from the caller, never from the
 * store's clock. Both stamps leave every row that is not listed untouched,
 * and stamping an empty list changes nothing.
 *
 * The reads keep the sort and the batch size their sweeps always used. The
 * batch size is an argument, not the adapter's: the service that logs "hit
 * the cap" is the one that chooses it.
 */

/**
 * An offer that a catalogue sync left in `pending_review` and no alert has
 * announced. `offer_name` and `offer_name_display` are absent when the offer
 * has none.
 */
export type PendingReviewOffer = {
  _id: string;
  offer_name?: string;
  offer_name_display?: string;
};

/**
 * A mint reservation whose provider call started and whose lease ran out.
 * `user_id` is the member's id as text, and is absent when the row has none.
 * It is read to count people and is never sent in an alert.
 */
export type StuckMintReservation = {
  _id: string;
  offer_id: number;
  user_id?: string;
  lease_expires_at: Date;
};

/** The shop-name fields of one offer. A field the offer lacks is absent. */
export type AlertSweepOfferName = {
  offer_id: number;
  offer_name?: string;
  offer_name_display?: string;
};

/**
 * Untagged partner orders of one programme on one Bangkok day. A key that no
 * order of the bucket carried is absent from `_id`. `offer_name` is the
 * highest name any order of the bucket carries, and `null` when none does.
 */
export type UntaggedOrderDayBucket = {
  _id: { source?: string; offer_id?: number; day?: string };
  count?: number;
  offer_name?: string | null;
};

/**
 * The brand page an offer belongs to. `brand_id` is absent when the offer has
 * no brand yet. The same partner offer id can come back once per source.
 */
export type OfferBrandRef = {
  offer_id: number;
  source?: string;
  brand_id?: string;
};

export abstract class AlertSweepsPort {
  /**
   * Offers whose status is `pending_review` and which carry no
   * `ops_alerted_at`, newest `createdAt` first, at most `limit` of them. An
   * offer in another status and an offer with a stamp are absent, and the
   * limit counts only offers that qualify. `limit` is a positive whole
   * number.
   */
  abstract pendingReviewOffers(limit: number): Promise<PendingReviewOffer[]>;

  /**
   * Stamps every offer in `ids` with `at`, and no other offer. Nothing else
   * a caller reads changes (the store may refresh its own modification
   * time). An id with no offer is ignored. An empty list stamps nothing.
   */
  abstract stampOffersAlerted(ids: readonly string[], at: Date): Promise<void>;

  /**
   * Reservations whose status is `provider_started`, whose lease ends at or
   * before `cutoff`, and which carry no `ops_alerted_at`, oldest lease first,
   * at most `limit` of them. A lease one millisecond after `cutoff`, another
   * status and a stamped row are absent, and the limit counts only rows that
   * qualify. Each row has exactly its id, offer id, lease end and, when the
   * store has one, the member's id as text. `limit` is a positive whole
   * number.
   */
  abstract stuckMintReservations(
    cutoff: Date,
    limit: number,
  ): Promise<StuckMintReservation[]>;

  /**
   * Stamps every reservation in `ids` with `at`, and no other reservation.
   * The stamped row changes in no other field. An id with no reservation is
   * ignored. An empty list stamps nothing.
   */
  abstract stampReservationsAlerted(
    ids: readonly string[],
    at: Date,
  ): Promise<void>;

  /**
   * The name fields of every offer whose partner offer id is in `offerIds`,
   * under any source, and nothing else: no store id, no other field. The rows
   * come in no promised order. An empty list answers an empty list.
   */
  abstract offerNamesForIds(
    offerIds: readonly number[],
  ): Promise<AlertSweepOfferName[]>;

  /**
   * Untagged partner orders with `datetime_conversion` in `[from, to)`,
   * counted per partner source, offer id and Bangkok day (`YYYY-MM-DD`), in
   * no promised order. An order is untagged when its `aff_sub1` is not a
   * member tag (`user_id:` and 24 hex digits, spaces allowed around it) and
   * it either names no member or was attributed by a member claim. An order
   * at `to`, an order before `from`, a tagged order, and an order that names
   * a member without a claim are absent. No member id or tag is returned.
   */
  abstract untaggedOrderDayCounts(
    from: Date,
    to: Date,
  ): Promise<UntaggedOrderDayBucket[]>;

  /**
   * The brand reference of every offer whose partner offer id is in
   * `offerIds`, under any source, and nothing else: no store id, no name. The
   * rows come in no promised order. An empty list answers an empty list.
   */
  abstract offerBrandRefs(
    offerIds: readonly number[],
  ): Promise<OfferBrandRef[]>;
}
