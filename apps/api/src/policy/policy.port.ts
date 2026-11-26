import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The policy port (#6462 Part 11).
 *
 * `PolicyService` reads whether a category is active, reads one category's
 * policy and the policies of every active category, writes a category's
 * policy and deletes it through this port. `MongoPolicyAdapter` is the
 * MongoDB side; the `policies` and `categories` collections stay where they
 * are.
 *
 * A category is active when its `lifecycle_status` is `'active'` or when the
 * field is absent (a row written before lifecycles). A stored `null`, a
 * `'retired'` or a `'purging'` category is not active.
 *
 * Ids cross the port as text: a category id is the 24-hex text of the
 * category's ObjectId (the service has checked it). Rows are plain objects:
 * every ObjectId in a row leaves as its 24-hex text, dates stay dates, and
 * every other stored field leaves as stored, a field the schema no longer
 * names included.
 *
 * A missing row is `null` or an empty list, an update that matched nothing is
 * `null`, and any store failure throws: none of them stands in for a failure.
 * The two existence reads and the write take `tx: TransactionToken | null`:
 * with a token they run inside that transaction, with `null` outside any. In
 * a transaction, a write a unique key refuses throws `DuplicateKeyError` and
 * ends the run; outside one, the store's own error leaves as the store threw
 * it. The other reads and the delete run outside any transaction.
 */

/** One block of policy text (the banner or the terms), as the service stores it. */
export type PolicyContentRecord = {
  primary_locale: string;
  translations: Record<string, string>;
  content_source?: 'template' | 'template_plus' | 'custom';
  template_id?: string;
  additional_terms?: Record<string, string>;
};

/** A category's policy as stored. A legacy row may hold other fields. */
export type PolicyRow = {
  _id: unknown;
  category_id: unknown;
  banner?: unknown;
  terms?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  [field: string]: unknown;
};

/** What one upsert stores. */
export type PolicyWrite = {
  /** Stored as given, replacing the stored block. */
  banner?: PolicyContentRecord;
  terms?: PolicyContentRecord;
  /** Removes the stored block. */
  clearBanner?: boolean;
  clearTerms?: boolean;
  /**
   * Inserts a row when the category has none. `false` only updates a row
   * that is there, and answers `null` when none is.
   */
  insert: boolean;
};

export abstract class PolicyPort {
  /** Whether a category with this id is active. */
  abstract activeCategoryExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /** The category's policy, or `null` when it has none. */
  abstract categoryPolicy(categoryId: string): Promise<PolicyRow | null>;

  /**
   * The policies of every active category, the latest `updatedAt` first. With
   * no active category it answers `[]` and reads no policy.
   */
  abstract activeCategoryPolicies(): Promise<PolicyRow[]>;

  /** Whether the category has a policy row. */
  abstract policyExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Sets and clears the blocks `write` names on the category's policy,
   * stamps `updatedAt` (and `createdAt` on an insert), and answers the row
   * as it is after the write, or `null` when `write.insert` is `false` and
   * the category has no policy.
   */
  abstract writePolicy(
    categoryId: string,
    write: PolicyWrite,
    tx: TransactionToken | null,
  ): Promise<PolicyRow | null>;

  /** Deletes the category's policy. Answers whether a row was deleted. */
  abstract deletePolicy(categoryId: string): Promise<boolean>;
}
