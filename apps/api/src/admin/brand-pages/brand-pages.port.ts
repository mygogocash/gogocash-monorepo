import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * BrandPagesPort: the data-access port of `BrandPagesService` (#6402 Part
 * 40a), the admin brand list, the brand page and its four saves (Brand info,
 * the main link, the program order and the system's daily pick). The service
 * reads and writes offers, brands, coupons and the fee rate only through it;
 * `MongoBrandPagesAdapter` is the MongoDB side, and every adapter runs
 * `brand-pages.port.contract.ts`. The takeover line (`program-takeover.ts`)
 * Every production file in `admin/brand-pages/` reads and writes through it
 * (#6402 Part 40b).
 *
 * Each method is one query the service sent before the move, call for call
 * (same filter, projection, update and options). Two pairs of the service's
 * calls were the same query and share one method: the list and the summary
 * both read every offer (`everyOffer`), and the Brand info save wrote the same
 * update with and without a transaction (`writeBrandInfo`). Offers, brands,
 * coupons and the fee rate belong to other modules; the brand pages read and
 * write them here as they did before the move (#6402 question 2, option A).
 * Who may see or save what is decided in the service and is not changed here.
 *
 * Rows: no store document and no BSON value crosses the port. An ObjectId
 * leaves as its text (24 lower-case hex characters), wherever it sits in a
 * row; dates stay dates and every other stored value is answered as stored.
 * A read answers the fields it names and no other. An id a method takes is
 * the text a row of this port gave: a read hands it to the store as the
 * service did, and a write stores it as an ObjectId, the type every writer of
 * these fields stores.
 *
 * Main links and saved orders (`main_links`, `program_orders`): a write that
 * replaces a country's entries keeps every entry of the other countries as it
 * is stored at the time of the write (not as it was read), in its stored
 * order, a null entry included, and adds the new entries after them, each
 * exactly as given. Every write stamps the brand's `updatedAt`.
 *
 * Transactions: only `writeBrandInfo` takes a token. With a token it runs
 * inside that transaction; with `null` (the legacy world, where the
 * category-integrity switch is off and no transaction exists) it runs on its
 * own. Leaving the token out is a type error. Every other method runs outside
 * any transaction, as it did.
 *
 * Failures: a store failure rejects; no method answers an empty list, `false`,
 * `null` or `'missing'` for a database that is down. No method throws at once,
 * and none logs. No method catches a store error: a write a unique key
 * refuses (another brand's slug in `writeBrandSlug`) rejects with the store's
 * own error, as the service's call did.
 */

/** A stored row as a read selected it: the named fields, its ids as text. */
export type BrandPageRow = { readonly _id: string } & Readonly<
  Record<string, unknown>
>;

/** A main link of a brand (`main_links`): one country's pick, its offer id as text. */
export type MainLinkEntry = {
  readonly country: string;
  readonly offer_id: string;
  readonly set_by?: string;
  readonly set_at?: Date;
};

/** A saved program order of a brand (`program_orders`), its offer ids as text. */
export type ProgramOrderEntry = {
  readonly country: string;
  offer_ids?: string[];
  readonly in_use_offer_id?: string | null;
  readonly set_by?: string;
  readonly set_at?: Date;
};

/** The system's pick of a main link: every field set, so it can be taken back exactly. */
export type SystemPick = {
  readonly country: string;
  readonly offer_id: string;
  readonly set_by: string;
  readonly set_at: Date;
};

/**
 * What must still be true for the system's pick to be saved:
 * - No saved program order exists for `pick.country`.
 * - For `pick.country` in `main_links`: when `replacing` is omitted or empty,
 *   no entry exists for `pick.country`; when `replacing` is non-empty (#3883
 *   Option A: replacing a broken stored pick or a prior system pick), every
 *   stored entry for `pick.country` still matches `replacing` exactly.
 * - For `brandWide` (`ALL`) entries in `main_links` naming any of `offerIds`
 *   (the links that work in `pick.country`): none exists except any exact
 *   broken entries already seen and listed in `allowedBrandWide`.
 */
export type SystemPickGuard = {
  readonly brandWide: string;
  readonly offerIds: readonly string[];
  readonly replacing?: readonly MainLinkEntry[];
  readonly allowedBrandWide?: readonly MainLinkEntry[];
};

/** One main-link save (Make main link, or an order move that changes the Primary). */
export type MainLinksChange = {
  /** Countries whose main links `mainLinks` replace. */
  readonly cleared: readonly string[];
  readonly mainLinks: readonly MainLinkEntry[];
  /** Saved orders replaced, one per country; none leaves the orders as stored. */
  readonly orders: readonly ProgramOrderEntry[];
};

/** The Brand info fields one save writes into every link of the brand. */
export type BrandInfoPatch = {
  offer_name_display?: string;
  is_platform?: boolean;
  offer_display_tags?: unknown;
};

/** One brand as the program-takeover check reads it. */
export type TakeoverBrandRow = {
  readonly _id: string;
  readonly brand_name?: string;
  readonly program_orders?: readonly ProgramOrderEntry[];
};

/**
 * The saved order the takeover snapshot write still expects: the country, when
 * it was saved, whether it held an in-use id, that id, and the one to store.
 */
export type ProgramInUseSnapshot = {
  readonly country: string;
  readonly setAt: Date | null;
  readonly knownPrevious: boolean;
  readonly previousInUseOfferId: string | null;
  readonly nextInUseOfferId: string | null;
};

export abstract class BrandPagesPort {
  // -------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------

  /**
   * Every offer, cut to the list fields (`BRAND_PAGE_OFFER_FIELDS`), in the
   * order the store keeps them. The brand list and its summary read this.
   */
  abstract everyOffer(): Promise<BrandPageRow[]>;

  /**
   * The brands with these ids, cut to the page fields
   * (`BRAND_PAGE_BRAND_FIELDS`), in the order the store keeps them. An id no
   * brand has is skipped; an empty list answers no brand.
   */
  abstract brandsByIds(brandIds: readonly string[]): Promise<BrandPageRow[]>;

  /** One brand, cut to the page fields; null when no brand has the id. */
  abstract brandForPage(brandId: string): Promise<BrandPageRow | null>;

  /**
   * Every link of one brand (an offer whose `brand_id` is the brand's id, as
   * an id), cut to the list fields and the link-health fields
   * (`LINK_HEALTH_FIELDS`), in the order the store keeps them.
   */
  abstract offersOfBrand(brandId: string): Promise<BrandPageRow[]>;

  /**
   * Whether another brand holds `slug`: as its current `brand_slug` or among
   * its retired `former_slugs`. The brand `brandId` itself never counts.
   */
  abstract slugTakenByAnotherBrand(
    slug: string,
    brandId: string,
  ): Promise<boolean>;

  /**
   * The coupons of these offers that are not archived (no `archived_at`
   * field at all: a stored null counts as archived), whole, in the order the
   * store keeps them.
   */
  abstract unarchivedCouponsOf(
    offerIds: readonly string[],
  ): Promise<Array<Readonly<Record<string, unknown>>>>;

  /** The first fee-rate row the store keeps, whole (its `system` is the fee); null when there is none. */
  abstract firstFeeRate(): Promise<Readonly<Record<string, unknown>> | null>;

  /** Every brand id that holds at least one saved program order. */
  abstract brandsWithSavedProgramOrders(): Promise<readonly string[]>;

  /**
   * One brand for the program-takeover check: its id, its name and its saved
   * orders; null when no brand has the id.
   */
  abstract brandForProgramTakeover(
    brandId: string,
  ): Promise<TakeoverBrandRow | null>;

  /**
   * Every link of the brand, cut to the list fields and `partner_hidden_reason`,
   * in the order the store keeps them.
   */
  abstract offersForProgramTakeover(brandId: string): Promise<BrandPageRow[]>;

  /**
   * Live partner offers with a brand id, cut to the multi-link auto-pick
   * fields, in the order the store keeps them.
   */
  abstract multiLinkAutoPickCandidates(): Promise<BrandPageRow[]>;

  /** The `brand_id` of each offer named, as text; an offer not found is skipped. */
  abstract brandIdsOfOffers(
    offerIds: readonly string[],
  ): Promise<readonly string[]>;

  /** One offer's `brand_id`, as text; null when it is missing or the offer is not found. */
  abstract brandIdOfOffer(offerId: string): Promise<string | null>;

  /**
   * Every brand id whose saved orders name the offer in `offer_ids`; ids only.
   */
  abstract brandsWithOfferInProgramOrders(
    offerId: string,
  ): Promise<readonly string[]>;

  // -------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------

  /**
   * Sets a brand's `brand_slug` and `former_slugs`, with the schema's
   * validators. `'missing'` when no brand has the id: nothing is written.
   */
  abstract writeBrandSlug(
    brandId: string,
    slug: string,
    formerSlugs: readonly string[],
  ): Promise<'written' | 'missing'>;

  /**
   * Writes `patch`, and nothing else, into every one of the offers in one
   * write: inside the transaction of `tx`, or on its own with `null`.
   */
  abstract writeBrandInfo(
    offerIds: readonly string[],
    patch: BrandInfoPatch,
    tx: TransactionToken | null,
  ): Promise<void>;

  /** Replaces the saved order of `order.country` with `order`, in one write. */
  abstract replaceProgramOrder(
    brandId: string,
    order: ProgramOrderEntry,
  ): Promise<void>;

  /**
   * Replaces the main links of the `cleared` countries with `mainLinks`, and
   * the saved orders of the orders' countries with `orders`, in one write.
   */
  abstract replaceMainLinks(
    brandId: string,
    change: MainLinksChange,
  ): Promise<void>;

  /**
   * Sets `pick` as the only main link of `pick.country`, in one write, only
   * while `guard` holds. Answers whether the write changed the brand: false
   * when the guard no longer held or no brand has the id.
   */
  abstract saveSystemPick(
    brandId: string,
    pick: SystemPick,
    guard: SystemPickGuard,
  ): Promise<boolean>;

  /**
   * Takes the system's pick back: removes every main link equal to `pick` in
   * its country, offer id, who and when, and nothing else. When `restore` is
   * non-empty (rolling back a replacement pick), restores those entries only
   * while `pick` is still stored, so a concurrent write is never overwritten.
   */
  abstract takeBackSystemPick(
    brandId: string,
    pick: SystemPick,
    restore?: readonly MainLinkEntry[],
  ): Promise<void>;

  /**
   * Sets the in-use offer id on the saved order that still matches the
   * snapshot; answers whether the store changed the brand.
   */
  abstract moveProgramInUseSnapshot(
    brandId: string,
    snapshot: ProgramInUseSnapshot,
  ): Promise<boolean>;
}
