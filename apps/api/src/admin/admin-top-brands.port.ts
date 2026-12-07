import type { TopBrandConfigLike } from 'src/offer/top-brand.contract';

/**
 * AdminTopBrandsPort: the data-access port of the Top brands half of the root
 * file `admin/admin.service.ts` (#6402 Part 27c): the homepage Top brands
 * config the admin editor reads and saves, and the offer and brand reads that
 * `getTopBrands` and `saveTopBrands` make around it. `AdminService` reads and
 * writes the config only through it, and `MongoAdminTopBrandsAdapter` is the
 * MongoDB side; every adapter runs `admin-top-brands.port.contract.ts`.
 *
 * What is NOT here, on purpose:
 * - the offer check a save makes first (`AdminCuratedListsPort.curatableOffers`,
 *   Part 27b);
 * - the `extra_store` flags a save mirrors onto the offers, and the four
 *   membership syncs of the offer save and the offer review: those stay on
 *   the offer module's bridge (`offer/top-brand-membership.ts`) until Part 43.
 *
 * Each method is one call the service sent before the move, call for call.
 * The config, the offers and the brands belong to the offer and brand
 * modules; the admin service reads and writes them here as it did before the
 * move (#6402 question 2, option A). Who may read or write a config is
 * decided in the service and is not changed here.
 *
 * Rows: no store document and no ObjectId crosses the port. An id leaves as
 * its text (24 lower-case hex characters for an ObjectId), wherever it sits in
 * the row; dates stay dates, and every other stored value is answered as
 * stored, a number, a decimal or a text alike (every read here is lean: no
 * schema default is filled in and no stored field is dropped, except by a
 * read's own field list). An offer or
 * brand id is taken as the admin sent it: the store casts it, so an upper-case
 * id finds its row, and an id that cannot be a row's id rejects the read that
 * names it.
 *
 * Failures: a store failure rejects; no method answers an empty list or
 * `null` for a database that is down. No method throws at once, and none logs.
 */

/**
 * Which config a read or a write means:
 * - `any-market`: no market clause at all, so the FIRST config the store holds,
 *   whatever its market (a config with no market, or a null one, included);
 * - `market`: the config of that market only, matched exactly.
 */
export type TopBrandScope =
  | { readonly by: 'any-market' }
  | { readonly by: 'market'; readonly market: string };

/**
 * A stored Top brands config as stored: every stored field, no default filled
 * in, its ids as text. The list fields the service reads are named.
 */
export type TopBrandConfigRow = { readonly _id: string } & Readonly<
  TopBrandConfigLike & Record<string, unknown>
>;

/** One entry of a list a save stores: an offer id, its canonical brand id when it has one, and a cashback label. */
export type TopBrandListEntry = {
  offerId: string;
  brandId?: string;
  cashback: string;
};

/**
 * An offer as the Top brands editor reads it: every stored field, a field the
 * offer schema does not name included, none defaulted and none cast; its ids
 * as text. The fields the service reads are named.
 */
export type ListedOfferRow = {
  readonly _id: string;
  readonly brand_id?: unknown;
  readonly commission_store?: unknown;
  readonly product_type?: unknown;
} & Readonly<Record<string, unknown>>;

/** A brand as the editor reads it: its id and the presentation fields below, the ones the row stores. */
export type ListedBrandRow = {
  readonly _id: string;
  readonly brand_name?: unknown;
  readonly logo?: unknown;
  readonly logo_asset?: unknown;
  readonly logo_circle?: unknown;
  readonly logo_circle_asset?: unknown;
  readonly banner?: unknown;
  readonly banner_asset?: unknown;
};

/** What a save reads of an offer to attach its brand: the id and the brand id the row stores. */
export type OfferBrandLinkRow = {
  readonly _id: string;
  readonly brand_id?: string | null;
};

/** What the activity panel reads of an offer: the id, the name and the brand id the row stores. */
export type ActivityOfferRow = {
  readonly _id: string;
  readonly offer_name?: string | null;
  readonly brand_id?: string | null;
};

/** What the activity panel reads of a brand: the id and the name the row stores. */
export type ActivityBrandRow = {
  readonly _id: string;
  readonly brand_name?: string | null;
};

export abstract class AdminTopBrandsPort {
  /**
   * Trim the offer id. Enabling adds it to both device lists of the first
   * config (creating the config if absent), mirrors desktop to the legacy
   * list on a write, and refuses a full list that needs a new entry.
   * Disabling pulls the id from all three lists of the first config.
   * A blank id is ignored and store errors reject the operation.
   */
  abstract syncOfferTopBrandMembership(
    offerId: string,
    enabled: boolean,
  ): Promise<void>;

  /**
   * Set `extra_store` for the given valid offer ids, then clear it on other
   * flagged offers, across all markets. With no valid ids, only clear the
   * flagged offers. Store errors reject and completed writes stand.
   */
  abstract mirrorTopBrandExtraStoreFlags(
    memberOfferIds: readonly string[],
  ): Promise<void>;

  /**
   * The config a scope means, or `null` when the store holds none. For
   * `any-market` it is the first config the store holds (the first one
   * stored, not the one with the lowest id or the first market); for
   * `market`, the first config of that market.
   */
  abstract topBrandConfig(
    scope: TopBrandScope,
  ): Promise<TopBrandConfigRow | null>;

  /**
   * Sets the config's `brands` and `brandsDesktop` to `desktop` and its
   * `brandsMobile` to `mobile` (and, in a market scope, its market), and
   * stamps `updatedAt`; changes no other field of it and no other config. In
   * the `any-market` scope the config written is the first the store holds,
   * whatever its market, and its market is left as it is. With no config in
   * the scope, inserts one holding those lists, the scope's market (Thailand's,
   * `TH`, for the `any-market` scope), `createdAt` and `updatedAt`.
   *
   * Answers the config as it was BEFORE this write (what it held when this
   * write took it, so two saves racing never both answer the same previous
   * lists), or `null` when the write inserted one. Any failure rejects, and
   * nothing is answered for a write the store did not make.
   */
  abstract writeTopBrandLists(
    scope: TopBrandScope,
    desktop: TopBrandListEntry[],
    mobile: TopBrandListEntry[],
  ): Promise<TopBrandConfigRow | null>;

  /**
   * The offers of these ids, each once, in no promised order (the service
   * keys them by id). An id no offer has answers nothing.
   */
  abstract listedOffers(offerIds: readonly string[]): Promise<ListedOfferRow[]>;

  /**
   * The id and the name, logo, round logo and banner fields (each with its
   * stored media asset) of the brands of these ids, each once, in no promised
   * order; no other field. An id no brand has answers nothing.
   */
  abstract listedBrands(brandIds: readonly string[]): Promise<ListedBrandRow[]>;

  /**
   * The id and brand id of the offers of these ids, each once, in no promised
   * order; no other field. An id no offer has answers nothing.
   */
  abstract offerBrandLinks(
    offerIds: readonly string[],
  ): Promise<OfferBrandLinkRow[]>;

  /**
   * The id, name and brand id of the offers of these ids, each once, in no
   * promised order; no other field. An id no offer has answers nothing.
   */
  abstract activityOffers(
    offerIds: readonly string[],
  ): Promise<ActivityOfferRow[]>;

  /**
   * The id and name of the brands of these ids, each once, in no promised
   * order; no other field. An id no brand has answers nothing.
   */
  abstract activityBrands(
    brandIds: readonly string[],
  ): Promise<ActivityBrandRow[]>;
}
