/**
 * CategoryOrderPort: the data-access port of `admin/category-order` (#6402
 * Part 26). `CategoryOrderService` reads and writes the categories only
 * through it. `MongoCategoryOrderAdapter` is the MongoDB side, and every
 * adapter runs `category-order.port.contract.ts`.
 *
 * Every method is a call the service sent before the move, call for call.
 * Which order is accepted, the order before the save and the audit row stay
 * in the service.
 *
 * Ids: a category's id crosses as text: the 24 hex characters of an
 * ObjectId, and `String(_id)` of any other stored id. `setPositions` takes
 * the ids `activeCategories` answered.
 *
 * Failures: every method that sends a command rejects when the store is
 * down; `activeCategories` never answers an empty list for it. A write the
 * store refuses rejects with the store's own error, and the service lets it
 * escape, as it always did (the route answers 500). No method logs.
 *
 * Each method sends its command when it is called and settles when the store
 * answers. Neither runs inside a transaction.
 */

/** An active category: its id and its stored display position. */
export type ActiveCategoryRow = {
  /** The category's id, as text. */
  _id: string;
  /**
   * The position as stored: absent when the category has none, and null
   * when it is stored as null.
   */
  sort_order?: number | null;
};

export abstract class CategoryOrderPort {
  /**
   * Every active category: one whose `lifecycle_status` is exactly
   * `'active'`, or one with no `lifecycle_status` at all (rows from before
   * the field). A category with any other status, null included, is left
   * out. Each row holds the id and the stored `sort_order`, and nothing
   * else. Rows come in no promised order.
   */
  abstract activeCategories(): Promise<ActiveCategoryRow[]>;

  /**
   * Sets each listed category's `sort_order` to its position in `ids` (0 for
   * the first) and its `updatedAt` to the time of the write, one id after
   * another, whatever the category's status, so an id listed twice ends at
   * its last position. A category not listed is not changed, an id no
   * category has changes nothing and creates nothing, and an empty list
   * writes nothing. `ids` is the caller's own list: an adapter never changes
   * it.
   */
  abstract setPositions(ids: readonly string[]): Promise<void>;
}
