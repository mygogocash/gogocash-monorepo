/**
 * A member's favorite offers behind the offer module (#6463 Part 11):
 * `POST /offer/favorite/:offerId` (the toggle) and
 * `GET /offer/favorite/:page/:limit` (the list). `MongoOfferFavoriteAdapter`
 * is the MongoDB side. Every adapter runs `offer-favorite.port.contract.ts`.
 *
 * `OfferService` keeps the toggle: it asks `isFavorite`, then removes or adds.
 * The port only reads and writes rows. It never decides, so the two writes are
 * intent methods (`addFavoriteOffer`, `removeFavoriteOffer`) and neither looks
 * at the other's rows.
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates. A
 * store failure throws, and so does an id that is not an id: a call never
 * answers `false`, `0` or an empty list for a database that is down. Nothing
 * here logs.
 *
 * A favorite is a pair of a member and an offer. The store does not keep the
 * pair unique (its index is not unique, because rows stored twice already
 * exist), so the port does not either: see `addFavoriteOffer`.
 */

/** A stored favorite. Identifiers are strings. No bson value. */
export type FavoriteOfferRow = {
  _id: string;
  user_id: string;
  offer_id: string;
  createdAt?: Date;
  updatedAt?: Date;
} & Record<string, unknown>;

/**
 * An offer as the favorites list shows it: its `_id` and the card fields of
 * `FAVORITE_OFFER_CARD_FIELDS` that the stored offer has. No other field: no
 * tracking link, no commission list, no brand id.
 */
export type FavoriteCardOffer = { _id: string } & Record<string, unknown>;

/**
 * A favorite in the list, with its offer in `offer_id`:
 * - the offer, when it is stored;
 * - `null`, when the favorite names an offer that is not stored, or stores
 *   `null`;
 * - no `offer_id` at all, when the favorite stores none.
 * Every other field is the favorite's own, as stored.
 */
export type FavoriteWithOfferRow = Omit<FavoriteOfferRow, 'offer_id'> & {
  offer_id?: FavoriteCardOffer | null;
};

/** Which rows of a member's list one page holds. */
export interface FavoritePage {
  /** How many of the member's favorites come before the page. */
  skip: number;
  /** The most favorites the page holds. Callers send 1 or more. */
  limit: number;
}

/**
 * The offer fields a favorite card reads (#1414). The list shows the offer
 * through the same mapper the catalog uses, which gates on `disabled` and
 * `status`, so a disabled or rejected favorite must not render as live. Keep
 * this list aligned with what the app's `CatalogBrand` reads. The member's
 * rate is `commission_store` and `product_type`, never the partner's own
 * `commissions` (#3129).
 */
export const FAVORITE_OFFER_CARD_FIELDS = [
  'offer_name',
  'offer_id',
  'logo_desktop',
  'logo',
  'logo_mobile',
  'commission_store',
  'product_type',
  'offer_name_display',
  'offer_display_tags',
  'categories',
  'countries',
  'is_global',
  'status',
  'disabled',
] as const;

export abstract class OfferFavoritePort {
  /**
   * Whether this member has a favorite row for this offer. Reads at most one
   * row. An id that is not an id throws and reads nothing.
   */
  abstract isFavorite(userId: string, offerId: string): Promise<boolean>;

  /**
   * Stores one new favorite row for the pair and answers the row it stored:
   * `_id`, `user_id`, `offer_id` and the two stamps `createdAt` and
   * `updatedAt` (equal, and the time of the write). On MongoDB the row also
   * carries Mongoose's version field `__v`, and no other field.
   *
   * It never looks for a row first and never refuses one: a pair that already
   * has a row gets a second row, and two calls at once store two rows. The
   * toggle's own read (`isFavorite`) is what keeps the pair single when calls
   * come one after another, and it cannot when they overlap. It names no offer
   * check: an offer that is not stored is accepted. No other row is read or
   * written. An id that is not an id throws and stores nothing.
   */
  abstract addFavoriteOffer(
    userId: string,
    offerId: string,
  ): Promise<FavoriteOfferRow>;

  /**
   * Removes one favorite row of this member for this offer, and no other row,
   * and answers whether one was removed. A pair with no row answers `false`
   * and writes nothing. A pair stored twice loses one row and keeps the
   * other. An id that is not an id throws and writes nothing.
   */
  abstract removeFavoriteOffer(
    userId: string,
    offerId: string,
  ): Promise<boolean>;

  /**
   * One page of this member's favorites, each with its offer in `offer_id`
   * (see `FavoriteWithOfferRow`). Only this member's rows. No order is
   * promised, and none is sent. Each page is its own call: on the stores the
   * contract runs on, the pages of an unchanged list do not overlap and
   * together hold every favorite once, but a store that changed its plan
   * between two calls could repeat or skip a favorite. On MongoDB the order
   * is the order of the `favorite_user_offer_v1` index. `skip` past the list
   * answers `[]`. The offers are read once for the page, and not at all when
   * no favorite on it names one. A favorite that stores an offer id the store
   * cannot read as an id fails the whole page, as it always did.
   */
  abstract findFavoritesWithOffers(
    userId: string,
    page: FavoritePage,
  ): Promise<FavoriteWithOfferRow[]>;

  /**
   * How many favorite rows this member has: a pair stored twice counts
   * twice. An id that is not an id throws.
   */
  abstract countFavorites(userId: string): Promise<number>;
}
