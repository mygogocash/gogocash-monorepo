/**
 * The discover section's port of the data-access layer (#6557 Q1B-2).
 * `DiscoverService` reads and writes the `discoversections` collection only
 * through it; `MongoDiscoverSectionAdapter` is the MongoDB side, and every
 * adapter runs the shared contract in `discover-section.port.contract.ts`.
 *
 * `findByType` and `findByTypeAndItem` map stored rows to plain values with
 * `id`, `version`, and item `_id` omitted (matching what the item schema's
 * `_id: false` exposes). `replaceItems` carries the `id` and `version`
 * precondition and answers `'stale'` when another write moved first.
 */

export type DiscoverSectionItemRow = {
  offer_id: string;
  sort_order: number;
  custom_title: string;
};

export type StoredDiscoverSectionRawItem = DiscoverSectionItemRow & {
  _id?: unknown;
};

/** A discover section as stored on the wire for list/item-mutation responses. */
export type StoredDiscoverSectionRow = {
  _id?: unknown;
  type: string;
  title: string;
  sort_order: number;
  is_active: boolean;
  items: StoredDiscoverSectionRawItem[];
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** A discover section mapped for guarded reorder and before-item reads. */
export type StoredDiscoverSection = {
  id: string;
  type: string;
  title: string;
  sort_order: number;
  is_active: boolean;
  /**
   * Items in stored order. Stored item `_id` values are omitted so reads match
   * what the schema (`_id: false`) exposes on hydrated items.
   */
  items: DiscoverSectionItemRow[];
  /** Opaque to the service: hand it back to `replaceItems`. */
  version: number;
};

export type NewDiscoverSectionItem = {
  offer_id: string;
  custom_title?: string;
};

export type UpdateDiscoverSectionItem = {
  custom_title?: string;
  sort_order?: number;
};

export abstract class DiscoverSectionPort {
  /** Every stored section, sorted ascending by `sort_order`. */
  abstract listSections(): Promise<StoredDiscoverSectionRow[]>;

  /**
   * The section with this exact `type` (`_id` mapped to `id`, `__v` mapped to
   * `version`, and item `_id` omitted), or null.
   */
  abstract findByType(type: string): Promise<StoredDiscoverSection | null>;

  /**
   * The section with this exact `type` containing an item whose `_id` matches
   * `itemId` (item `_id` omitted from mapped items), or null.
   */
  abstract findByTypeAndItem(
    type: string,
    itemId: string,
  ): Promise<StoredDiscoverSection | null>;

  /**
   * Replaces `items` on section `id` if its version is still `version`,
   * advancing the version and `updatedAt`. Validates each item against the
   * store's rules and throws on an invalid item. Answers `'stale'` when no
   * row matched `id` at `version`.
   */
  abstract replaceItems(
    id: string,
    version: number,
    items: readonly DiscoverSectionItemRow[],
  ): Promise<'replaced' | 'stale'>;

  /**
   * Appends an item (`sort_order: 999`, defaulting falsy `custom_title` to
   * `''`) to the section of `type`, creating the section with defaults if
   * absent, and bumps the version. Returns the stored section after the write.
   */
  abstract addItem(
    type: string,
    item: NewDiscoverSectionItem,
  ): Promise<StoredDiscoverSectionRow | null>;

  /**
   * Updates only the defined fields (`custom_title`, `sort_order`) on the item
   * whose `_id` is `itemId` in section `type`. Does not bump the version.
   * Returns the stored section after the write, or null when missing.
   */
  abstract updateItem(
    type: string,
    itemId: string,
    data: UpdateDiscoverSectionItem,
  ): Promise<StoredDiscoverSectionRow | null>;

  /**
   * Removes any item whose `_id` is `itemId` from section `type`. Updates
   * `updatedAt` when the section exists even if no item matched. Does not
   * bump the version. Returns the stored section after the write, or null
   * when the section does not exist.
   */
  abstract removeItem(
    type: string,
    itemId: string,
  ): Promise<StoredDiscoverSectionRow | null>;
}
