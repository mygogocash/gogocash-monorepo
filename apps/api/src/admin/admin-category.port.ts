/**
 * AdminCategoryPort: the data-access port of the category update methods of
 * the root file `admin/admin.service.ts` (#6402 Part 28): `updateCategory`
 * (the audit's before), `updateCategoryLegacy` (the read and the save of the
 * legacy world) and `updateCategoryWithIntegrity` (the read that answers 404,
 * and the active read, the save by revision and the committed read of the
 * durable media write). `AdminService` makes these reads and writes only
 * through it, and `MongoAdminCategoryAdapter` is the MongoDB side; every
 * adapter runs `admin-category.port.contract.ts`. The category create, the
 * metadata save and the rename reservation stay with the policy module
 * (`CategoryIntegrityService`).
 *
 * Each method is one call the service sent before the move, call for call.
 * The categories belong to the offer module; the admin service reads and
 * writes them here as it did before the move (#6402 question 2, option A).
 * Who may save a category, what a save sets and every refusal are decided in
 * the service and are not changed here.
 *
 * Rows are plain objects (no document methods), with each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. A read the service made lean answers the row as stored (a number
 * where the schema says text, no default); a read it made through the schema
 * answers the schema's values (its defaults, and each value cast to its
 * field's type). A category id given to the port is its 24 hex characters,
 * in either case, except where a method says it takes the id as the admin
 * sent it.
 *
 * Transactions: a method that runs only inside the durable media write's run
 * takes `tx: TransactionToken`, and its write commits or aborts with that run.
 * A duplicate key the save meets inside the run rejects with
 * `DuplicateKeyError` and ends the run (#6557).
 *
 * Failures: a store failure rejects; no method answers null, a row or a named
 * result for a database that is down. No method throws at once, and none
 * logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

/** A stored category: plain, every field the read answers, each value as the store keeps it (or as the schema reads it, where a method says so). */
export type CategoryRow = { readonly _id: unknown } & Readonly<
  Record<string, unknown>
>;

/**
 * What the legacy save writes: the name only when one is given, and the image
 * and the banner always (each the new address, or the one the save read).
 */
export type LegacyCategoryEdit = {
  readonly name?: string;
  readonly image: unknown;
  readonly banner: unknown;
};

/**
 * The legacy save's answer: the category as written (null when no category
 * has the id), or `'duplicate'` when the store refused a save that carries a
 * name because another category holds that name.
 */
export type LegacyCategorySave =
  | { readonly outcome: 'saved'; readonly category: CategoryRow | null }
  | { readonly outcome: 'duplicate' };

export abstract class AdminCategoryPort {
  /**
   * The category of this id, every stored field as stored: no default filled
   * in, no value cast (the audit's before). The id goes to the store as the
   * admin sent it, and the store reads it as an id: a text that cannot be one
   * rejects. Null when no category has the id.
   */
  abstract storedCategory(id: string): Promise<CategoryRow | null>;

  /**
   * The category of this id as the category schema reads it back: every
   * stored field, with the schema's defaults for the fields the row lacks and
   * each value cast to its field's type (the legacy save's read, and the
   * enforced save's 404). The id goes to the store as the admin sent it; a
   * text that cannot be an id rejects. Null when no category has the id.
   */
  abstract categoryToEdit(id: string): Promise<CategoryRow | null>;

  /**
   * The legacy save: sets the edit's name (when it has one), image and banner
   * on the category of this id, each cast as the schema casts it, writes no
   * field whose value is undefined, stamps `updatedAt`, and changes no other
   * field and no other category. Answers the category as written, as the
   * category schema reads it back; `{ outcome: 'saved', category: null }`, and
   * nothing is written, when no category has the id.
   *
   * When the store refuses the save as a duplicate key and the edit carries a
   * name, it answers `{ outcome: 'duplicate' }` and nothing is written. Any
   * other refusal, a duplicate refused on a save that carries no name
   * included, rejects with the store's own error, as the service's save let
   * it through before the move.
   */
  abstract saveLegacyCategory(
    categoryId: string,
    edit: LegacyCategoryEdit,
  ): Promise<LegacyCategorySave>;

  /**
   * The category of this id while it is active (`lifecycle_status` stored as
   * `'active'`), every stored field as stored, read inside the run of `tx`
   * (it sees the run's own writes). Null when no category has the id, or
   * when it is retired, purging or has no lifecycle stored.
   */
  abstract activeCategoryInRun(
    categoryId: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /**
   * The enforced save by revision, inside the run of `tx`: only while the
   * category of this id is active and still stores `revision` (the value as
   * the active read answered it; the store casts it as the schema's number
   * before it compares, so a revision stored as text never matches), sets
   * the fields of `set`, raises the stored revision by one, stamps
   * `updatedAt`, and changes no other field and no other category. Answers
   * the category as written, every field as stored. Null, and nothing is
   * written, when the category is gone, no longer active or at another
   * revision. Given no revision (the active read found none stored), it
   * matches only a category that stores none, and the save stores revision
   * 1. A duplicate key rejects with `DuplicateKeyError` and ends the run.
   */
  abstract saveCategoryAtRevision(
    categoryId: string,
    revision: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /**
   * The category of this id, every stored field as stored, read from the
   * primary (the durable media write's committed owner). Null when no
   * category has the id.
   */
  abstract committedCategory(categoryId: string): Promise<CategoryRow | null>;
}
