import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The category integrity port (#6462 Part 8).
 *
 * `CategoryIntegrityService` reads the activation latch before a normal write,
 * reads a category's names, its retained aliases and the offers that reference
 * it for the reference counts, creates a category before activation, and, in
 * the enforced create and the legacy metadata update, reads and writes the
 * category and its aliases through it. `MongoCategoryIntegrityAdapter` is the
 * MongoDB side. A caller-owned MongoDB session stays on
 * `CategoryIntegrityCallerSession`, not here.
 *
 * The enforced create's and the metadata update's reads and writes run only
 * inside `TransactionPort.run` and take `tx: TransactionToken`. The latch read
 * and the legacy create run outside one. The reference-count reads take an
 * optional `tx`, and with one they read inside that transaction.
 *
 * Rows are plain objects. Ids are the values the caller stored, passed
 * through unchanged. A missing row is `null` or an empty list, an update that
 * matched nothing is `null`, and any store failure throws: none of them stands
 * in for a failure. Outside a transaction, the legacy create answers
 * `'duplicate'` for the duplicate key the store gave it (code 11000 on the
 * error itself), as the service read it before; inside a run, a write a unique
 * key refuses throws `DuplicateKeyError` and ends the run.
 */

/** The activation latch row, as stored. */
export type CategoryIntegrityLatchRow = {
  _id: unknown;
  key?: unknown;
  status?: unknown;
  migration_version?: unknown;
  [field: string]: unknown;
};

/** A category's names, as the reference counts read them. */
export type CategoryNamesRow = {
  _id: unknown;
  name?: unknown;
  name_normalized?: unknown;
};

/** A category as stored. A legacy row may lack any field but its id. */
export type CategoryRow = {
  _id: unknown;
  name?: unknown;
  name_normalized?: unknown;
  lifecycle_status?: unknown;
  revision?: unknown;
  image?: unknown;
  banner?: unknown;
  [field: string]: unknown;
};

/** A category source (an alias) as stored. */
export type CategorySourceRow = {
  _id: unknown;
  category_id?: unknown;
  source?: unknown;
  source_key?: unknown;
  request_key?: unknown;
  active?: unknown;
  tombstoned?: unknown;
  revision?: unknown;
  [field: string]: unknown;
};

/** The category the enforced create inserts, its fields in this order. */
export type CategoryInsert = {
  _id: unknown;
  name: string;
  name_normalized: string;
  lifecycle_status: 'active';
  revision: 1;
};

/**
 * A legacy alias, inserted once on its source key and never changed after:
 * an alias already stored for the key is left as it is.
 */
export type LegacyAliasReservation = {
  category_id: unknown;
  source_key: string;
  request_key: string;
};

/**
 * What a metadata update sets and clears, each in the order the caller built
 * it. An empty `set` still bumps the revision; `unset` is sent only when it
 * names a field.
 */
export type CategoryMetadataChange = {
  set: {
    name?: string;
    name_normalized?: string;
    image?: string;
    banner?: string;
  };
  unset: Record<string, 1>;
};

/** The legacy create's answer. */
export type LegacyCategoryCreate =
  { outcome: 'created'; category: CategoryRow } | { outcome: 'duplicate' };

export abstract class CategoryIntegrityPort {
  /**
   * The activation latch, read from the primary on every call (it is never
   * cached), or `null` when no row holds the key.
   */
  abstract activationLatch(): Promise<CategoryIntegrityLatchRow | null>;

  /** The category's names, or `null` when it is missing. */
  abstract categoryNames(
    categoryId: unknown,
    tx?: TransactionToken,
  ): Promise<CategoryNamesRow | null>;

  /** The distinct source keys of the category's aliases, in the store's order. */
  abstract aliasKeys(
    categoryId: unknown,
    tx?: TransactionToken,
  ): Promise<unknown[]>;

  /** The distinct ids of offers whose policy category id is this text. */
  abstract offerIdsByPolicyCategory(
    categoryIdText: string,
    tx?: TransactionToken,
  ): Promise<unknown[]>;

  /**
   * The distinct ids of offers whose normalized categories hold one of
   * `keys`, as a list or as a single value.
   */
  abstract offerIdsByNormalizedCategory(
    keys: string[],
    tx?: TransactionToken,
  ): Promise<unknown[]>;

  /**
   * Creates a category with this name only, outside any transaction, as the
   * legacy writer did before activation.
   */
  abstract createLegacyCategory(name: string): Promise<LegacyCategoryCreate>;

  /** The category that holds this normalized name, or `null`. */
  abstract categoryByNormalizedName(
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /** An alias with this source key from any source, or `null`. */
  abstract aliasByKey(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null>;

  /** Inserts the category and answers it as stored. */
  abstract insertCategory(
    category: CategoryInsert,
    tx: TransactionToken,
  ): Promise<CategoryRow>;

  /** Stores the legacy alias unless one is stored for its source key. */
  abstract reserveLegacyAlias(
    reservation: LegacyAliasReservation,
    tx: TransactionToken,
  ): Promise<void>;

  /** The category when it is active, or `null`. */
  abstract activeCategory(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /** Another category that holds this normalized name, or `null`. */
  abstract otherCategoryByNormalizedName(
    categoryId: unknown,
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /** A tombstoned alias with this source key, or `null`. */
  abstract tombstonedAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null>;

  /** An inactive alias with this source key, or `null`. */
  abstract inactiveAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null>;

  /** An alias with this source key that another category holds, or `null`. */
  abstract aliasOfAnotherCategory(
    sourceKey: string,
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null>;

  /**
   * Applies the change and bumps the revision, only while the category is
   * active and still at `expectedRevision`. Answers the category after the
   * update, or `null` when nothing matched.
   */
  abstract updateCategoryMetadata(
    categoryId: unknown,
    expectedRevision: unknown,
    change: CategoryMetadataChange,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;
}
