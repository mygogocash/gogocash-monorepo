import type { CatalogueActor } from '../affiliate/catalogue-visibility';
import type {
  CachedDestinationRow,
  ExactDestinationRead,
} from './involve-read.port';
import type { InvolveTrackingRelinkPatch } from './involve-tracking-identity-relink';

/**
 * The writes a member's click makes in the Involve module (#6465 Part 6):
 * a tracking link the mint caches and the tap times appended to it, the Xtra
 * click row, the manual activation receipt, the repair of a card's tracking
 * identity, and the brand mint circuit's count and hides. With them goes the
 * one lookup the affiliate-AI click makes to name its member. None of these
 * opens a transaction or takes a lock. The mint reservation, which is a
 * lock, is not here.
 *
 * Each method sends the one command `InvolveService` sent before the move,
 * and the service keeps what it decided around it: which write follows
 * which, which failure is swallowed, and every log line. A store failure
 * throws the store's error, unchanged: no method answers `null`, `false` or
 * `'duplicate'` when the store fails. Nothing here logs. No value that
 * crosses the port carries a database type: an id is a 24-digit hex string.
 *
 * `MongoInvolveClickWriteAdapter` is the MongoDB side. Every adapter runs
 * `involve-click-write.port.contract.ts`.
 */

/** A tracking link to cache for one member and one exact destination. */
export type NewDestinationLink = {
  offerId: number;
  merchantId: number;
  /** The member's id, as hex. */
  userId: string;
  /** The tracked link the partner minted. */
  deeplink: string;
  /** The network that minted it. */
  source: string;
  /** The canonical destination; `''` for the general link. */
  destinationUrl: string;
  /** The SHA-256 of the destination (the general sentinel for none). */
  destinationHash: string;
  /** The tap that made the link: the row's first tap time. */
  clickedAt: Date;
};

/**
 * What caching a link answered. `'duplicate'` means the store already holds
 * a link for this network, member, offer, merchant and destination, and
 * nothing was written: the caller reads the winner's row.
 */
export type DestinationLinkCreated =
  { outcome: 'created'; row: CachedDestinationRow } | { outcome: 'duplicate' };

/** One click a member made on an Xtra shop of an Involve offer. */
export type XtraClick = {
  /** The member's id, as hex. */
  userId: string;
  offerId: number;
  merchantId: number;
  /** The shop's own tracked link. Stored only by a first click. */
  deeplink: string;
  clickedAt: Date;
};

/**
 * The receipt of one manual offer activation, as the row holds it. `id` is
 * the receipt's id as hex: the row's `_id`, and the `aff_sub2` of the link
 * the member was sent out with. `user_id` and `merchant_id` are stored as
 * text, as every row of the activation events is.
 */
export type ManualActivationReceipt = {
  id: string;
  user_id: string;
  merchant_id: string;
  offer_id: number;
  network_merchant_id: number;
  provider_offer_id: number;
  provider_merchant_id: number;
  catalog_offer_id: number;
  catalog_offer_source: 'manual';
  catalog_max_cap: number;
  catalog_currency: string;
  catalog_policy_version: number;
  tracking_days: number;
  confirm_days: number;
  retention_days: number;
  source: string;
  deeplink: string;
  /** The retention index deletes the receipt after this. */
  expires_at: Date;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * The tracking identity a relink saves on a card. A mint never revives a
 * row, so the shared patch's `partner_availability` is not part of it and is
 * never written.
 */
export type TrackingRelink = Omit<
  InvolveTrackingRelinkPatch,
  'partner_availability'
>;

/**
 * What the circuit reads of a card after counting a failure. A field the
 * stored row lacks is no key, as in a plain read.
 */
export type BrandMintFailureCount = {
  /** The count after this failure. */
  consecutive_mint_failures?: number;
  /** The team pinned the card: no probe or circuit may hide it. */
  tracking_liveness_skip_auto_hide?: boolean;
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
};

/** When a card is hidden for its failing mints, and who hides it. */
export type BrandMintHide = { now: Date; actor: CatalogueActor };

export abstract class InvolveClickWritePort {
  /**
   * The id, as hex, of the member whose stored `email` is exactly this text.
   * Sends `findOne` on the users with `email` alone, with no projection, and
   * reads a document. An email that differs in case or in a space is another
   * email. `null` when no member holds it. Throws the store's error.
   */
  abstract findMemberIdByEmail(email: string): Promise<string | null>;

  /**
   * Caches a member's tracking link for one exact destination. Sends one
   * insert of a new link document (`create`) with these fields, in this
   * order: `offer_id`, `merchant_id`, `user_id` (as an `ObjectId`),
   * `deeplink`, `source`, `destination_url`, `destination_hash` and
   * `click_date` holding the one tap time. The schema adds the timestamps.
   *
   * - `'created'` carries the stored row whole, as `findExactDestination`
   *   reads it: ids as hex, dates as dates.
   * - `'duplicate'` when the store's unique destination index refuses the
   *   insert, because a link for that network, member, offer, merchant and
   *   destination is stored already. Nothing is written. The duplicate-key
   *   code is read here and nowhere else.
   * - Any other failure throws: a refused row, a store that is down, a
   *   `link.userId` that is not an ObjectId.
   */
  abstract createDestinationLink(
    link: NewDestinationLink,
  ): Promise<DestinationLinkCreated>;

  /**
   * Records one Xtra click. Sends one `updateOne` on the links with
   * `upsert: true`: the filter is `source: 'involve_xtra_click'`, `user_id`
   * (as an `ObjectId`), `offer_id` and `merchant_id`, in this key order; the
   * update is a `$setOnInsert` of those four fields and `deeplink`, and a
   * `$push` of the tap time onto `click_date`.
   *
   * A first click inserts the row with its link. A later click appends its
   * time to that row and never changes its link. A row of another member,
   * offer, merchant or network is never appended to. Nothing makes the row
   * unique, so two first clicks at once may each insert one. Throws the
   * store's error.
   */
  abstract recordXtraClick(click: XtraClick): Promise<void>;

  /**
   * Stores the receipt of one manual activation. Sends one `insertOne` on
   * the activation events, through the driver (no schema cast, no default),
   * with `_id` as an `ObjectId` and then the receipt's fields in the order
   * `ManualActivationReceipt` lists them. Throws the store's error, and for a
   * `receipt.id` that is not an ObjectId.
   */
  abstract insertManualActivationReceipt(
    receipt: ManualActivationReceipt,
  ): Promise<void>;

  /**
   * Appends a tap time to a member's link for one exact destination and
   * answers the row as it is afterwards. Sends one `findOneAndUpdate` on the
   * links with `source`, `user_id` (as an `ObjectId`), `offer_id`,
   * `merchant_id` and `destination_hash`, in this key order, a `$push` of the
   * tap time onto `click_date`, and `returnDocument: 'after'`. The row is
   * read as a document and answered whole (see `CachedDestinationRow`).
   *
   * `null` when no row matches, and then nothing is written. Each call
   * appends exactly one tap time, so two calls at once leave both. Throws
   * the store's error, and for a `read.userId` that is not an ObjectId.
   */
  abstract touchExactDestination(
    read: ExactDestinationRead,
    clickedAt: Date,
  ): Promise<CachedDestinationRow | null>;

  /**
   * Appends a tap time to a member's link for one exact destination, and
   * answers nothing. Sends one `updateOne` on the links with the same five
   * fields in the same key order as `touchExactDestination`, and a `$push`
   * of the tap time onto `click_date`. A row that is gone is not an error:
   * nothing is written. Throws the store's error.
   */
  abstract appendExactTap(
    read: ExactDestinationRead,
    clickedAt: Date,
  ): Promise<void>;

  /**
   * Appends a tap time to a hashless legacy link, by the row's id. Sends one
   * `updateOne` on the links with `_id` and `destination_hash` absent, in
   * this key order, and a `$push` of the tap time onto `click_date`. A row
   * that gained a `destination_hash` since it was read is an exact link now
   * and is left alone, as is a row that is gone. Throws the store's error,
   * and for a `linkId` that is not an ObjectId.
   */
  abstract appendLegacyTap(linkId: string, clickedAt: Date): Promise<void>;

  /**
   * Saves a repaired tracking identity on one offer row. Sends one
   * `updateOne` on the offers with `_id` (as an `ObjectId`) alone, and a
   * `$set` of `tracking_link`, `provider_offer_id`, `provider_merchant_id`,
   * `partner_last_sync_state`, `partner_last_sync_error` and
   * `partner_last_synced_at`, in this key order. It never writes
   * `partner_availability`. A row that is gone is not an error. Throws the
   * store's error, and for an `offerId` that is not an ObjectId.
   */
  abstract saveTrackingRelink(
    offerId: string,
    relink: TrackingRelink,
  ): Promise<void>;

  /**
   * Counts one failed mint on an offer row and answers what the circuit
   * reads of the row afterwards. Sends one `findOneAndUpdate` on the offers
   * with `_id` (as an `ObjectId`) alone, an `$inc` of
   * `consecutive_mint_failures` by one, a `$set` of
   * `mint_circuit_last_failure_at` and `mint_circuit_updated_at` to `now`,
   * `returnDocument: 'after'` and a projection of `consecutive_mint_failures
   * tracking_liveness_skip_auto_hide offer_id offer_name offer_name_display`,
   * as plain rows.
   *
   * The count is the store's own increment, so two failures counted at once
   * are both counted and each caller reads a different count. `null` when
   * the row is gone, and then nothing is written. Throws the store's error.
   */
  abstract countBrandMintFailure(
    offerId: string,
    now: Date,
  ): Promise<BrandMintFailureCount | null>;

  /**
   * Hides a card that is live when the write lands, and marks it as having
   * been live. Sends one `updateOne` on the offers with `_id`,
   * `tracking_liveness_skip_auto_hide` not true, and the catalogue's
   * liveness rule (`disabled` not true, `status` neither `pending_review`
   * nor `rejected`, `partner_availability` not `unavailable`,
   * `cashback_allowed` not false), in this key order. The `$set` is the
   * unavailable sync patch (`partner_availability: 'unavailable'`,
   * `partner_last_synced_at`, `partner_last_sync_state: 'succeeded'`,
   * `partner_last_sync_error: null`) and then the hide's own fields
   * (`partner_hidden_reason: 'mint_failures'`, `partner_hidden_at`, who hid
   * it, and `partner_hidden_was_live: true`).
   *
   * Answers whether a row matched. Of two hides sent at once, one matches
   * and the other does not, because the first makes the row unavailable.
   * Throws the store's error.
   */
  abstract hideLiveBrandAfterMintFailures(
    offerId: string,
    hide: BrandMintHide,
  ): Promise<boolean>;

  /**
   * Hides a card that is still listed, live or not, and marks it as not
   * having been live. Sends one `updateOne` on the offers with `_id`,
   * `tracking_liveness_skip_auto_hide` not true and `partner_availability`
   * not `unavailable`, in this key order, and the same `$set` as
   * `hideLiveBrandAfterMintFailures` with `partner_hidden_was_live: false`.
   * A row hidden already keeps its own reason and date. Answers whether a
   * row matched. Throws the store's error.
   */
  abstract hideListedBrandAfterMintFailures(
    offerId: string,
    hide: BrandMintHide,
  ): Promise<boolean>;

  /**
   * Marks a card unavailable without saying why, as the circuit did before
   * hides had a reason: the write a row hidden already still gets. Sends one
   * `updateOne` on the offers with `_id` and
   * `tracking_liveness_skip_auto_hide` not true, in this key order, and a
   * `$set` of the unavailable sync patch alone. It never writes a
   * `partner_hidden_*` field. Throws the store's error.
   */
  abstract markBrandUnavailableAfterMintFailures(
    offerId: string,
    now: Date,
  ): Promise<void>;

  /**
   * Closes the circuit after a mint that worked. Sends one `updateOne` on
   * the offers with `_id` alone, and a `$set` of `consecutive_mint_failures:
   * 0`, `mint_circuit_last_failure_at: null` and `mint_circuit_updated_at`
   * (`now`), in this key order. It never writes availability, so a card the
   * circuit hid stays hidden. Throws the store's error.
   */
  abstract closeBrandMintCircuit(offerId: string, now: Date): Promise<void>;
}
