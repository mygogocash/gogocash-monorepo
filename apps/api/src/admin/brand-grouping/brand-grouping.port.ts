import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CategoryMediaAsset } from 'src/offer/schemas/category.schema';

import type {
  BrandGroupingBrandSnapshot,
  BrandGroupingStatus,
  BrandGroupingUndoResult,
} from './brand-grouping.schema';

/**
 * BrandGroupingPort: the data-access port of `BrandGroupingService` (#6402
 * Part 37), the admin tool that groups links (offers) into one brand, with a
 * preview, an idempotent Apply and an Undo. The service reads and writes
 * offers, brands, brand routes and grouping records only through it;
 * `MongoBrandGroupingAdapter` is the MongoDB side, and every adapter runs
 * `brand-grouping.port.contract.ts`. The brand join (`BrandJoinService`) has
 * its own port since Part 38 (`brand-join.port.ts`). The Involve duplicate
 * helpers (`involve-duplicate.ts`, Part 39) have not moved: they still take
 * the offer model, which this port's adapter hands them.
 *
 * Each method is one call the service sent before the move, call for call
 * (same filter, projection, sort, limit, options and chain). Offers, brands
 * and routes belong to other modules; the grouping tool reads and writes them
 * here as it did before the move (#6402 question 2, option A). Who may group
 * what is decided in the service and is not changed here.
 *
 * Rows: no store document and no BSON value crosses the port. An id leaves
 * as its text (24 lower-case hex characters for an ObjectId), wherever it sits
 * in a row, and every id the port takes is that text; dates stay dates and
 * every other stored value is answered as stored. A read answers the fields it
 * names and no other.
 *
 * Transactions: a method that takes `tx: TransactionToken | null` runs inside
 * that transaction, or on its own when it gets `null` (the legacy world, where
 * the category-integrity switch is off and no transaction exists). Leaving the
 * token out is a type error. A method with no `tx` is a read outside any
 * transaction, or a put-back that only runs after a legacy failure.
 *
 * Failures: a store failure rejects; no method answers an empty list, `false`
 * or `null` for a database that is down. No method throws at once, and none
 * logs. The two creates (`createBrand`, `createGrouping`) are the only writes
 * a unique key can refuse: they reject with `DuplicateKeyError`, in a
 * transaction (which ends it) and outside one. Every other store error
 * reaches the caller as the store threw it.
 */

/** The media fields grouping writes on a brand and Undo puts back. */
export type MediaField = 'logo' | 'banner';

/**
 * Which fields of an offer a read answers (and no other, `_id` apart):
 * - `planner`: what the preview planner reads: the programme's name, source,
 *   state, countries, terms, rates, caps, brand and media, and its Involve
 *   campaign id;
 * - `markets`: `countries` and `countries_iso`, which the market checks read.
 */
export type OfferFields = 'planner' | 'markets';

/** A stored offer or brand as a read selected it: the named fields, its ids as text. */
export type StoredRow = { readonly _id: string } & Readonly<
  Record<string, unknown>
>;
export type OfferRow = StoredRow;
export type BrandRow = StoredRow;

/** An offer's `source` and Involve campaign id, as the duplicate checks read them. */
export type InvolveOfferRow = {
  readonly _id: string;
  readonly source?: unknown;
  readonly offer_id?: unknown;
};

/** What a brand slug read answers of the brand that holds it. */
export type BrandSlugRow = {
  readonly _id: string;
  readonly brand_name?: string;
};

/** A brand route's brand and link. */
export type RouteRow = {
  readonly _id: string;
  readonly brand_id: string;
  readonly integration_id: string;
};

export type GroupingLinkRow = {
  readonly offer_id: string;
  /** The link's brand before grouping; null when it had none. */
  readonly before_brand_id: string | null;
};

export type GroupingActorRow = { readonly id: string; readonly label: string };

/** A grouping record as stored: every field, its ids as text. */
export type GroupingRow = {
  readonly _id: string;
  readonly request_id: string;
  readonly payload_hash: string;
  readonly country: string;
  readonly brand_id: string;
  readonly brand_created: boolean;
  readonly links: readonly GroupingLinkRow[];
  readonly brand_before: BrandGroupingBrandSnapshot | null;
  readonly brand_after: BrandGroupingBrandSnapshot;
  readonly status: BrandGroupingStatus;
  readonly applied_by: GroupingActorRow;
  readonly applied_at: Date;
  readonly undone_by?: GroupingActorRow | null;
  readonly undone_at?: Date | null;
  readonly undo_result?: BrandGroupingUndoResult | null;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
  readonly __v?: number;
};

/** What Apply stores: the record without the fields the store adds. */
export type NewGrouping = Pick<
  GroupingRow,
  | 'request_id'
  | 'payload_hash'
  | 'country'
  | 'brand_id'
  | 'brand_created'
  | 'links'
  | 'brand_before'
  | 'brand_after'
  | 'status'
  | 'applied_by'
  | 'applied_at'
>;

/** An image a new brand takes from a link: its address and, when it has one, its record. */
export type BrandMediaInput = {
  readonly url: string;
  readonly asset?: CategoryMediaAsset;
};

/** A brand grouping creates: a brand with a name, a slug, a market and the images it takes. */
export type NewBrand = {
  /** From `newBrandId()`. */
  readonly _id: string;
  readonly brand_name: string;
  readonly brand_slug: string;
  readonly default_country: string;
  readonly logo?: BrandMediaInput;
  readonly banner?: BrandMediaInput;
};

/**
 * Which groupings a list means:
 * - `every-market`: every grouping;
 * - `market`: the groupings of that market only, matched exactly;
 * - `markets`: the groupings of any of those markets (none for an empty list).
 */
export type GroupingScope =
  | { readonly by: 'every-market' }
  | { readonly by: 'market'; readonly market: string }
  | { readonly by: 'markets'; readonly markets: readonly string[] };

/**
 * A stored brand held whole, so it can be put back exactly as it was, every
 * field it had (one the schema does not name included). Opaque: only the
 * adapter that made it reads it, and only the adapter's own `reinsertBrand`
 * and `putBrandBack` take it.
 */
export interface BrandCopy {
  readonly kind: 'brand-copy';
}

export abstract class BrandGroupingPort {
  // ---------------------------------------------------------------------
  // Reads outside a transaction
  // ---------------------------------------------------------------------

  /**
   * The grouping record of this Apply request id, or null. The request id is
   * matched exactly.
   */
  abstract findGroupingByRequest(
    requestId: string,
  ): Promise<GroupingRow | null>;

  /**
   * The grouping record of this id, or null. An id that cannot be an
   * ObjectId's rejects.
   */
  abstract findGrouping(groupingId: string): Promise<GroupingRow | null>;

  /**
   * The groupings the scope means, newest `applied_at` first, at most `limit`
   * of them.
   */
  abstract listGroupings(
    scope: GroupingScope,
    limit: number,
  ): Promise<GroupingRow[]>;

  /**
   * The offers of these ids, each once, in no promised order, with the fields
   * named. An id no offer has answers nothing. An id that cannot be an
   * ObjectId's rejects.
   */
  abstract offersByIds(
    offerIds: readonly string[],
    fields: OfferFields,
  ): Promise<OfferRow[]>;

  /** The offers whose brand is this one, in no promised order, with the fields named. */
  abstract offersOfBrand(
    brandId: string,
    fields: OfferFields,
  ): Promise<OfferRow[]>;

  /**
   * The offers whose brand is any of these, in no promised order, with the
   * `planner` fields.
   */
  abstract offersOfBrands(brandIds: readonly string[]): Promise<OfferRow[]>;

  /**
   * The brand of this id with the fields the planner and the market checks
   * read (its name, slug, markets, media, main links and program orders, and
   * whether it is switched off), or null.
   */
  abstract brandById(brandId: string): Promise<BrandRow | null>;

  /** The brands of these ids, each once, in no promised order, with the same fields. */
  abstract brandsByIds(brandIds: readonly string[]): Promise<BrandRow[]>;

  /**
   * The brand that holds this slug (as given: the planner has made it), with
   * its id and name, or null. When two hold it, the first the store gives.
   */
  abstract brandBySlug(slug: string): Promise<BrandSlugRow | null>;

  /**
   * The brand routes whose brand is any of `brandIds` AND whose link is any of
   * `offerIds`, with their brand and link; no other field. A route is read
   * only when both of its ids are in their lists.
   */
  abstract routesBetween(
    brandIds: readonly string[],
    offerIds: readonly string[],
  ): Promise<RouteRow[]>;

  /**
   * The ids of those `rows` whose Involve duplicate row (another row of the
   * same campaign: the synced `involve` row and a legacy row with no source)
   * is in a brand other than `brandId` (in any brand when `brandId` is null).
   * Read only: it is the preview's blocker (#5549).
   */
  abstract offersSplitFromDuplicate(
    rows: readonly InvolveOfferRow[],
    brandId: string | null,
  ): Promise<ReadonlySet<string>>;

  // ---------------------------------------------------------------------
  // Reads inside the write unit
  // ---------------------------------------------------------------------

  /**
   * How many brand routes of this brand point at this link. In a transaction
   * the count sees the transaction's own writes.
   */
  abstract countRoutesToLink(
    brandId: string,
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<number>;

  /** How many brand routes this brand has. */
  abstract countRoutes(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number>;

  /** How many offers name this brand. */
  abstract countLinks(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number>;

  /**
   * How many applied groupings moved a link out of this brand: those whose
   * status is `applied` and whose links name it as `before_brand_id`.
   */
  abstract countGroupingsMovingOut(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number>;

  /**
   * The id, `source` and campaign id (`offer_id`) of the offers of these ids,
   * in no promised order; no other field.
   */
  abstract involveFieldsOf(
    offerIds: readonly string[],
    tx: TransactionToken | null,
  ): Promise<InvolveOfferRow[]>;

  /** The brand held whole, or null when it is not there. */
  abstract copyBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<BrandCopy | null>;

  /**
   * Which of `rows` would be split from its Involve duplicate by putting it in
   * `brandId`, and where that duplicate is, as ids for a refusal's words; null
   * when none would be (#5549).
   */
  abstract duplicateHeldElsewhere(
    rows: readonly InvolveOfferRow[],
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<{ row: string; duplicate: string; brand: string } | null>;

  // ---------------------------------------------------------------------
  // Writes inside the write unit
  // ---------------------------------------------------------------------

  /** A new brand id: 24 hex characters no brand has, as an ObjectId's. */
  abstract newBrandId(): string;

  /**
   * Creates the brand: a brand of that name and slug, in that market, not
   * global, with an empty description and no categories, and the images it
   * takes. Rejects with `DuplicateKeyError` when the store refuses it as a
   * second brand of one slug (in a transaction that ends it).
   */
  abstract createBrand(
    brand: NewBrand,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * Sets each of `fields` (and its `_asset`) on the brand to the value in
   * `to`, only while the brand still holds `from`'s value in each of them
   * (a missing value matches a null one). Answers whether the brand matched.
   */
  abstract setBrandMedia(
    brandId: string,
    fields: readonly MediaField[],
    from: BrandGroupingBrandSnapshot,
    to: BrandGroupingBrandSnapshot,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Moves a link into `to`, only while the link is still in `from` (in no
   * brand when `from` is null). Answers whether the link matched.
   */
  abstract moveLink(
    offerId: string,
    from: string | null,
    to: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Holds the Involve duplicate rows of `rows` for `brandId`: a write on each
   * duplicate that matches only while it is in no brand or in `brandId`, and
   * changes only its `updatedAt`. Answers false, having written nothing to a
   * duplicate it did not match, when one is in another brand (#5549).
   */
  abstract holdDuplicates(
    rows: readonly InvolveOfferRow[],
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Touches the brand (its `updatedAt`), only while it is not switched off.
   * Answers whether the brand matched: writing it makes a racing delete
   * conflict with the unit.
   */
  abstract touchLiveBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Stores the grouping record and answers its id. Rejects with
   * `DuplicateKeyError` when the store refuses it as a second record of one
   * request id (in a transaction that ends it).
   */
  abstract createGrouping(
    record: NewGrouping,
    tx: TransactionToken | null,
  ): Promise<string>;

  /**
   * Puts a link back: out of `from` (the grouped brand), only while it is
   * still there, into `to`, or into no brand when `to` is null. Answers
   * whether the link matched.
   */
  abstract revertLink(
    offerId: string,
    from: string,
    to: string | null,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /** Deletes the brand of this id. Deletes no other. */
  abstract deleteBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * Stores the brand copy again, exactly as it was. In a transaction it
   * commits with the unit.
   */
  abstract reinsertBrand(
    copy: BrandCopy,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * Puts the brand's `fields` back to `restore`'s values (a field `restore`
   * lacks is removed), only while the brand still holds `expected`'s value in
   * each of them. Answers whether the brand matched.
   */
  abstract restoreBrandMedia(
    brandId: string,
    fields: readonly MediaField[],
    expected: BrandGroupingBrandSnapshot,
    restore: BrandGroupingBrandSnapshot,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Marks an applied grouping undone: its status, the admin, the time and the
   * result, only while it is still applied. Answers the record as it is then,
   * or null when it was not applied (undone meanwhile, or gone).
   */
  abstract markUndone(
    groupingId: string,
    by: GroupingActorRow,
    at: Date,
    result: BrandGroupingUndoResult,
    tx: TransactionToken | null,
  ): Promise<GroupingRow | null>;

  // ---------------------------------------------------------------------
  // Put-backs after a legacy failure (no transaction, so no token)
  // ---------------------------------------------------------------------

  /** Deletes the brand grouping created. */
  abstract discardBrand(brandId: string): Promise<void>;

  /**
   * Puts the brand's `fields` back to `snapshot`'s values (a field it lacks is
   * removed), whatever the brand holds now. Answers whether the brand matched.
   */
  abstract putBrandMediaBack(
    brandId: string,
    fields: readonly MediaField[],
    snapshot: BrandGroupingBrandSnapshot,
  ): Promise<boolean>;

  /**
   * Puts a link back out of the grouped brand `from`, only while it is still
   * there, into `to`, or into no brand when `to` is null. Answers whether the
   * link matched.
   */
  abstract putLinkBack(
    offerId: string,
    from: string,
    to: string | null,
  ): Promise<boolean>;

  /** Deletes the grouping record Apply stored. */
  abstract discardGrouping(groupingId: string): Promise<void>;

  /**
   * Moves a link into `to`, only while it is still in `from` (in no brand when
   * `from` is null): the move Undo made, undone. Answers whether the link
   * matched.
   */
  abstract regroupLink(
    offerId: string,
    from: string | null,
    to: string,
  ): Promise<boolean>;

  /** Stores the brand copy again, exactly as it was. */
  abstract putBrandBack(copy: BrandCopy): Promise<void>;

  /**
   * Marks the grouping applied again and removes who undid it, when and the
   * result. Answers whether the record matched.
   */
  abstract reopenGrouping(groupingId: string): Promise<boolean>;
}
