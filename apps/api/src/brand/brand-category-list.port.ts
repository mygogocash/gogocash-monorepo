/**
 * The category list a brand save checks its categories against (Neon move,
 * #6464 Part 2). `BrandCategoryResolver` reads categories only through it;
 * `MongoBrandCategoryListAdapter` is the MongoDB side, and every adapter runs
 * `brand-category-list.port.contract.ts`.
 *
 * Categories are written by the policy module (#6462) and read by the offer
 * module (#6463). Brand only reads them, inside its own adapter.
 */

/**
 * A category as the brand save reads it: plain and as stored, unchecked. The
 * id stays the store's own id (an `ObjectId` on MongoDB); `String(_id)` is its
 * 24-hex text. `name` is absent when the stored row has none, and is not
 * trimmed: the resolver drops a blank or non-text name itself.
 */
export type BrandCategoryListRow = {
  _id: unknown;
  name?: unknown;
};

export abstract class BrandCategoryListPort {
  /**
   * The categories the admin category list shows: lifecycle `active`, or no
   * lifecycle field at all (a legacy row). A retired or purging category is
   * absent, and so is one whose lifecycle is stored as `null`. Each row has
   * `_id` and, when stored, `name`, and no other field. No order is promised
   * and there is no limit.
   *
   * The read is bounded at five seconds: a read that runs past it throws. A
   * store failure throws too. An empty list is a real empty answer, never a
   * hidden failure.
   */
  abstract findListedCategories(): Promise<BrandCategoryListRow[]>;
}
