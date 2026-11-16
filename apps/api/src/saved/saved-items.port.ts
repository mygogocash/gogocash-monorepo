import type { SavedItemKind } from './schemas/saved-item.schema';

/**
 * The saved-items port of the data-access layer (#6397 Part 2).
 * SavedItemsService reads and writes a member's hearts through it.
 * MongoSavedItemsAdapter is the MongoDB side. SavedItemsMemberDataPort is
 * the export and erasure side, so the PDPA module does not register the
 * shop catalogue.
 *
 * A shop id is Involve's shopId. A missing shop is false. insertIfAbsent
 * answers 'duplicate' when the unique (member, kind, ref) fence refuses a
 * second insert, and 'inserted' when this call stored the row or found it
 * already there. Any other store failure throws.
 */

export type SavedWriteResult = 'inserted' | 'duplicate';

export type SavedKey = {
  userId: string;
  kind: SavedItemKind;
  ref: string;
};

/** One page row: the ref and when it was saved. Plain, not a document. */
export type SavedPageRow = {
  ref: string;
  createdAt: Date;
};

export abstract class SavedItemsPort {
  /** Whether this Involve shop id is in the catalogue. Throws when the store cannot be read. */
  abstract shopExists(shopId: number): Promise<boolean>;

  /** Whether this member already saved this ref. Throws when the store cannot be read. */
  abstract itemExists(key: SavedKey): Promise<boolean>;

  /** How many rows this member holds of this kind. Throws when the store cannot be read. */
  abstract countKind(userId: string, kind: SavedItemKind): Promise<number>;

  /**
   * Store the row if the unique fence does not already hold it. 'duplicate'
   * is the fence refusing a second insert. Any other store error is rethrown.
   */
  abstract insertIfAbsent(key: SavedKey): Promise<SavedWriteResult>;

  /** Delete that one row. A missing row is still success. A store error is rethrown. */
  abstract deleteOne(key: SavedKey): Promise<void>;

  /**
   * The page of refs, newest first, plus the unpaged total. Rows are plain
   * and carry ref and createdAt. A store error is rethrown.
   */
  abstract page(
    userId: string,
    kind: SavedItemKind,
    skip: number,
    limit: number,
  ): Promise<{ total: number; rows: SavedPageRow[] }>;
}
