/**
 * The programme delete (#6463 Part 17): `DELETE /offer/:id`
 * (`OfferService.removeOffer`), its legacy branch before the category
 * integrity latch exists, and its fenced branch after
 * (`removeOfferWithIntegrity`, one `withIntegrityMutationWithTx` run), with the
 * history guard both branches send first (`assertOfferMayBeDeleted`, #3112).
 * `MongoOfferDeleteAdapter` is the MongoDB side. Every adapter runs
 * `offer-delete.port.contract.ts`.
 *
 * A delete is a money path: a programme with orders, Shop now taps or
 * missing-order claims must stay (it is switched Off instead), and the fenced
 * delete removes the offer, its favorites, its top-brand cards and its search
 * boosts together with the media cleanup journal, or not at all. So every
 * write takes the run's token in the fenced branch and `null` in the legacy
 * one, and each guard read takes the token the caller is in. `OfferService`
 * keeps every decision: the admin's country scope, the provider-bound refusal,
 * the order of the guard reads, the 409 bodies, the cleanup and the answers.
 * The port only reads and writes rows.
 *
 * `offerId` is the text the request named, which the service has checked with
 * `Types.ObjectId.isValid` (24 hex characters, in either case). It goes to the
 * store as the service sent it before the move: as the id where a row stores
 * the offer's id (the offer itself, a favorite, a claim), and as that same
 * text where a row stores the text (a top-brand card's `offerId`, a search
 * boost's `offer_id`), so an id named in capitals finds the offer but matches
 * no stored text. The port neither checks nor converts it otherwise.
 *
 * Rows are plain objects (no document methods), with each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB). A store
 * failure throws: nothing answers null, false or nothing for a database that
 * is down. Nothing here logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

/** A stored offer: plain, every stored field, each value as stored. */
export type StoredOfferRow = Readonly<Record<string, unknown>>;

/**
 * The stored offer fields that decide where a programme's history lives
 * (#3112), as stored: `offer_id`, the network's programme number, and
 * `source`, the network. A programme whose `offer_id` is not a finite number
 * can have no orders, Shop now taps or saved links. A `source` that is not a
 * non-empty text reads as `involve`, and `manual` is the catalogue's own.
 */
export type OfferHistoryKey = Readonly<{
  source?: unknown;
  offer_id?: unknown;
}>;

export abstract class OfferDeletePort {
  /**
   * The offer as stored, every field. In the run when a token is given,
   * outside any run when not. Null when no offer has that id.
   */
  abstract findOffer(
    offerId: string,
    tx?: TransactionToken,
  ): Promise<StoredOfferRow | null>;

  /**
   * The offer as stored, every field, read outside any run from the store's
   * primary: the authoritative answer to whether a fenced delete whose run
   * failed committed after all. Null when no offer has that id.
   */
  abstract findOfferOnPrimary(offerId: string): Promise<StoredOfferRow | null>;

  /** Whether an offer has that id, read outside any run. */
  abstract offerIsStored(offerId: string): Promise<boolean>;

  /**
   * Deletes the offer outside any run unless it is a provider-bound manual
   * programme (`source` `manual` with a number in both `provider_offer_id`
   * and `provider_merchant_id`), in one step, so a change between the read
   * and the delete cannot free a provider identity. True when this call
   * deleted it. False, with nothing deleted, when the offer is provider-bound
   * or no offer has that id.
   */
  abstract deleteOfferUnlessProviderBound(offerId: string): Promise<boolean>;

  /**
   * The same delete in the run: true when this call deleted the offer, false
   * with nothing deleted when it is provider-bound or no offer has that id.
   */
  abstract deleteOfferUnlessProviderBoundInRun(
    offerId: string,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * Deletes every member favorite of the offer: each favorite that stores the
   * offer's id. In the run when a token is given, outside any when null.
   */
  abstract deleteFavorites(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * Takes the offer's cards out of the curated Top brands config: every card
   * whose `offerId` is `offerId`, from `brands`, `brandsDesktop` and
   * `brandsMobile` of the first config stored. A list the config does not
   * store stays absent, and nothing is created when no config is stored. In
   * the run when a token is given, outside any when null.
   */
  abstract removeFromTopBrands(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * Deletes every search boost rule whose `offer_id` is `offerId`. In the run
   * when a token is given, outside any when null.
   */
  abstract deleteSearchBoosts(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * Whether the programme has an order, keyed the way the wallet joins them:
   * a manual programme by its catalogue identity (`catalog_offer_source`
   * `manual` and `catalog_offer_id`), every other network by its `offer_id`
   * and source, where an Involve order may store no source. False, with
   * nothing read, when the programme can have none. In the run when a token
   * is given, outside any when null.
   */
  abstract hasOrders(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Whether the programme has a Shop now tap (#2873): a tap with its
   * `offer_id` and, as `partner`, its source. False, with nothing read, when
   * the programme can have none. In the run when a token is given, outside
   * any when null.
   */
  abstract hasTrackingTaps(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Whether a member saved a tracking link to the programme, the tap record
   * older than the tap log: a saved link with its `offer_id` and source, where
   * an Involve link may store no source or the Xtra click source. False, with
   * nothing read, for a manual programme (its clicks are activation events)
   * and for one that can have none. In the run when a token is given, outside
   * any when null.
   */
  abstract hasSavedLinks(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Whether a missing-order claim names the offer: a claim that stores the
   * offer's id. In the run when a token is given, outside any when null.
   */
  abstract hasClaims(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;
}
