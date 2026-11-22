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
 * Since #6462 Part 9 it also serves the policy-category assignment (the
 * revision touches, the retained alias), the policy content mutation's
 * revision read and compare-and-set, and the Involve category assignment
 * (the alias tombstones and the Involve alias and tombstone).
 *
 * Since #6462 Part 10 it also serves the lifecycle commands (`deleteContent`,
 * `retire`, `purge`): the command's reads, insert and commit, the category's
 * reads at a revision, and the content delete's, the retire's and the purge's
 * writes on the category, its policies and its aliases. The service no longer
 * holds a model or a connection.
 *
 * The enforced create's, the metadata update's, the Part 9 runs' and the
 * lifecycle run's reads and writes run only inside `TransactionPort.run` and
 * take `tx: TransactionToken`. The latch read and the legacy create run
 * outside one. The reference-count reads, `activeCategory` and
 * `lifecycleCommand` take an optional `tx`, and with one they read inside that
 * transaction.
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

/**
 * An Involve alias, inserted once on its source key and never changed after:
 * an Involve alias already stored for the key is left as it is (#6462 Part 9).
 */
export type InvolveAliasReservation = {
  category_id: unknown;
  source_key: string;
  request_key: string;
};

/**
 * An Involve tombstone, inserted once on its source key, inactive and
 * tombstoned from its first write. An Involve alias already stored for the
 * key is left as it is.
 */
export type InvolveTombstoneReservation = InvolveAliasReservation & {
  retired_at: Date;
};

/** A lifecycle command as stored (#6462 Part 10). */
export type LifecycleCommandRow = {
  _id: unknown;
  request_key?: unknown;
  payload_hash?: unknown;
  category_id?: unknown;
  operation?: unknown;
  status?: unknown;
  attempt_token?: unknown;
  response?: unknown;
  [field: string]: unknown;
};

/** The operations a lifecycle command carries out. */
export type LifecycleOperation = 'delete-content' | 'retire' | 'purge';

/** The command a lifecycle run inserts before its writes, its fields in this order. */
export type LifecycleCommandInsert = {
  request_key: string;
  payload_hash: string;
  category_id: unknown;
  operation: LifecycleOperation;
  status: 'processing';
  attempt_token: string;
  attempts: 1;
};

/** The attempt that owns a processing command: its key, hash, operation and token. */
export type LifecycleCommandOwner = {
  request_key: string;
  payload_hash: string;
  operation: LifecycleOperation;
  attempt_token: string;
};

/** What a retire stamps on the category. */
export type CategoryRetirement = {
  retired_at: Date;
  purge_after: Date;
};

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

  /**
   * The category when it is active, or `null`. With `tx` it reads inside that
   * transaction; without one, outside any (the content mutation's revision
   * read, #6462 Part 9).
   */
  abstract activeCategory(
    categoryId: unknown,
    tx?: TransactionToken,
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

  // #6462 Part 9: the policy-category assignment, the policy content
  // mutation and the Involve category assignment, inside a run.

  /**
   * Bumps the category's revision while it is active at revision 1 or more,
   * and answers it after the update, or `null` when nothing matched.
   */
  abstract touchActiveCategory(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /**
   * The same touch, for the category that holds this normalized name.
   */
  abstract touchActiveCategoryByName(
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /** An active alias with this source key that is not tombstoned, or `null`. */
  abstract retainedAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null>;

  /**
   * Bumps the revision only while the category is active and still at
   * `expectedRevision`. Answers the category after the update, or `null`
   * when nothing matched.
   */
  abstract bumpCategoryRevision(
    categoryId: unknown,
    expectedRevision: number,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /**
   * Marks every alias of the category inactive and tombstoned, retired at
   * `retiredAt`, and bumps each one's revision.
   */
  abstract retireCategoryAliases(
    categoryId: unknown,
    retiredAt: Date,
    tx: TransactionToken,
  ): Promise<void>;

  /** Stores the Involve alias unless one is stored for its source key. */
  abstract reserveInvolveAlias(
    reservation: InvolveAliasReservation,
    tx: TransactionToken,
  ): Promise<void>;

  /** Stores the Involve tombstone unless an Involve alias holds its key. */
  abstract reserveInvolveTombstone(
    reservation: InvolveTombstoneReservation,
    tx: TransactionToken,
  ): Promise<void>;

  // #6462 Part 10: the lifecycle commands. The command read takes an
  // optional `tx`; the rest run only inside the lifecycle run.

  /**
   * The lifecycle command that holds this request key, or `null`. Without
   * `tx` it reads outside any transaction (the replay read before the run,
   * and again after a duplicate ends it).
   */
  abstract lifecycleCommand(
    requestKey: string,
    tx?: TransactionToken,
  ): Promise<LifecycleCommandRow | null>;

  /**
   * The category in `lifecycleStatus` and still at `expectedRevision`, or
   * `null`.
   */
  abstract categoryAtRevision(
    categoryId: unknown,
    lifecycleStatus: 'active' | 'retired',
    expectedRevision: number,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /** The category in any state, or `null` when it is missing. */
  abstract categoryById(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /**
   * Inserts the processing command. A request key another command holds is
   * a unique key: it throws `DuplicateKeyError` and ends the run.
   */
  abstract insertLifecycleCommand(
    command: LifecycleCommandInsert,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * Marks the processing command the attempt owns committed, with its
   * response. Answers the command after the update, or `null` when nothing
   * matched (another attempt took it over).
   */
  abstract commitLifecycleCommand(
    owner: LifecycleCommandOwner,
    response: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<LifecycleCommandRow | null>;

  /**
   * Clears the banner and its asset and bumps the revision, only while the
   * category is active and still at `expectedRevision`. Answers the category
   * after the update, or `null` when nothing matched.
   */
  abstract clearCategoryContent(
    categoryId: unknown,
    expectedRevision: number,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /** Deletes the category's policy and answers how many were deleted. */
  abstract deleteCategoryPolicy(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<number>;

  /**
   * Retires the category, stamping both times, and bumps the revision, only
   * while it is active and still at `expectedRevision`. Answers the category
   * after the update, or `null` when nothing matched.
   */
  abstract retireCategory(
    categoryId: unknown,
    expectedRevision: number,
    retirement: CategoryRetirement,
    tx: TransactionToken,
  ): Promise<CategoryRow | null>;

  /** Deletes every policy of the category. */
  abstract deleteCategoryPolicies(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * Deletes the category only while it is retired, still at
   * `expectedRevision`, and its retention ended at or before `purgeBy`.
   * Answers how many were deleted.
   */
  abstract purgeRetiredCategory(
    categoryId: unknown,
    expectedRevision: number,
    purgeBy: Date,
    tx: TransactionToken,
  ): Promise<number>;

  /**
   * Marks every alias of the category inactive and tombstoned, purged at
   * `purgedAt`, and bumps each one's revision.
   */
  abstract purgeCategoryAliases(
    categoryId: unknown,
    purgedAt: Date,
    tx: TransactionToken,
  ): Promise<void>;
}
