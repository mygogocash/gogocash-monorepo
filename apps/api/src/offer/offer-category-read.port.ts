/**
 * The category reads behind the offer module's category lists (#6463 Part 9):
 * `GET /offer/get-category/list`, `GET /offer/admin/category/list` and
 * `GET /offer/admin/category/list/summary`, and the terms category the shop
 * page follows (`GET /offer/:id`, #6463 Part 10). `MongoOfferCategoryReadAdapter`
 * is the MongoDB side. Every adapter runs `offer-category-read.port.contract.ts`.
 *
 * Categories are written by the policy module (#6462). This port only reads
 * them. The display order, the public projection and the summary stay in
 * `OfferService`.
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates.
 * A store failure, or a read past its time bound, throws. An empty list is a
 * real empty answer, never a hidden failure.
 */

/** What the category summary reads of each listed category. */
export type OfferCategorySummaryRow = {
  _id: string;
  name?: unknown;
  sort_order?: number | null;
  createdAt?: Date;
};

/**
 * A stored category as the admin list shows it: the summary fields and every
 * other stored field. Identifiers are strings. The named fields keep their
 * types when the admin list spreads a row and the display order reads one.
 */
export type OfferCategoryRow = OfferCategorySummaryRow &
  Record<string, unknown>;

export abstract class OfferCategoryReadPort {
  /**
   * The categories the lists show: lifecycle `active`, or no lifecycle field
   * at all (a legacy row). A retired or purging category is absent. A
   * non-empty `search` keeps the categories whose name contains it, read as
   * plain text (not as a pattern), ignoring case, and never trimmed. An empty
   * `search` keeps them all. Every stored field comes back. No order is
   * promised and there is no limit: the service orders the rows for display.
   */
  abstract findActive(search: string): Promise<OfferCategoryRow[]>;

  /**
   * The same categories as `findActive` for the same `search`, with `_id`,
   * `name`, `sort_order` and `createdAt` only. No order promised. The read is
   * bounded at five seconds, and a read that runs past it throws.
   */
  abstract findActiveForSummary(
    search: string,
  ): Promise<OfferCategorySummaryRow[]>;

  /**
   * The categories the lists show (the lifecycle rule of `findActive`) whose
   * whole name, trimmed, is `name` trimmed, ignoring case: "fashion" finds
   * "Fashion" and " FASHION ", not "Fashion Week" or "Sea fashion". A pattern
   * character in `name` is plain text. The summary fields only (`_id`, `name`,
   * `sort_order`, `createdAt`). Two categories can share a name that way, so
   * the answer can hold several, in no promised order: the service picks the
   * first in display order. The read is bounded at two seconds, and a read that
   * runs past it throws.
   */
  abstract findActiveByName(name: string): Promise<OfferCategorySummaryRow[]>;
}
