/**
 * SearchTermsPort: the data-access port of the featured search terms and the
 * search blacklist of `admin/search` (#6402 Part 25a). `SearchService` reads
 * and writes those two collections only through it.
 * `MongoSearchTermsAdapter` is the MongoDB side, and every adapter runs
 * `search-terms.port.contract.ts`. The service's search rules, boost rules
 * and shop reads are not here: Part 25b moves them.
 *
 * Every method is a call the service sent before the move, call for call.
 *
 * Rows: a row is the stored record with every field it holds, as stored. A
 * field it lacks is absent, and one stored as null stays null. The record's
 * id crosses as text, never as a store type: the 24 hex characters of an
 * ObjectId, and `String(_id)` of any other id (#6852 review, N1).
 *
 * Ids: every id a method takes is 24 hex characters; the service checks the
 * id an admin sent (`requireObjectIdHex`) before it calls the port.
 *
 * Failures: every method that sends a command rejects when the store is down;
 * none answers an empty list, null or a zero for it. (An empty reorder or
 * import sends no command, so it settles without the store.) A write the
 * store refuses (an add whose term is missing or empty, or a blacklist term
 * already listed) rejects with the store's own error and stores nothing; the
 * service lets that error escape, as it always did (the route answers 500).
 * No method logs.
 *
 * Each method sends its command when it is called and settles when the store
 * answers. No method runs inside a transaction.
 */

/** A featured search term, as stored. */
export type FeaturedTermRow = {
  _id: string;
  term?: string;
  sort_order?: number;
  is_active?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
  [field: string]: unknown;
};

/** The fields an admin gives a featured term. */
export type FeaturedTermFields = {
  term?: string;
  sort_order?: number;
  is_active?: boolean;
};

/** A blacklisted search term, as stored. */
export type BlacklistRow = {
  _id: string;
  term?: string;
  reason?: string;
  createdAt?: Date;
  updatedAt?: Date;
  [field: string]: unknown;
};

/** The fields an admin gives a blacklist entry. */
export type BlacklistEntryFields = {
  term: string;
  reason?: string;
};

/** What one import did. */
export type BlacklistImportResult = {
  /** Terms the import added. */
  inserted: number;
  /** Terms already listed whose entry the import changed (its `updatedAt` moved). */
  touched: number;
};

export abstract class SearchTermsPort {
  /**
   * Every featured term, `sort_order` going up; a term with no `sort_order`
   * (missing or null) comes first. Terms that tie come in no promised order.
   */
  abstract listFeaturedTerms(): Promise<FeaturedTermRow[]>;

  /**
   * Adds a term with `fields` as given, `sort_order` 0 and `is_active` true
   * where `fields` leaves them out, and `createdAt` and `updatedAt` at the
   * time of the write. Answers the term as stored. A missing or empty `term`
   * is refused.
   */
  abstract addFeaturedTerm(
    fields: FeaturedTermFields,
  ): Promise<FeaturedTermRow>;

  /** The term with this id, or null when none has it. */
  abstract featuredTerm(id: string): Promise<FeaturedTermRow | null>;

  /**
   * Sets exactly `fields` on the term with this id, and its `updatedAt` to the
   * time of the write, even when `fields` is empty or holds the stored
   * values. Values are stored as given, with no check of the term's rules.
   * Answers the term after the write, or null when none has this id; nothing
   * is then written or created. `fields` is the object the caller keeps for
   * its own record of what changed, so an adapter never changes it.
   */
  abstract updateFeaturedTerm(
    id: string,
    fields: FeaturedTermFields,
  ): Promise<FeaturedTermRow | null>;

  /** Deletes the term with this id. No term with this id is not an error. */
  abstract deleteFeaturedTerm(id: string): Promise<void>;

  /**
   * Sets each listed term's `sort_order` to its position in `ids` (0 for the
   * first) and its `updatedAt` to the time of the write, one id after
   * another, so an id listed twice ends at its last position. A term not
   * listed is not changed, an id no term has changes nothing and creates
   * nothing, and an empty list writes nothing.
   */
  abstract reorderFeaturedTerms(ids: readonly string[]): Promise<void>;

  /**
   * Every blacklist entry, newest `createdAt` first; an entry with no
   * `createdAt` (missing or null) comes last. Entries that tie come in no
   * promised order.
   */
  abstract listBlacklist(): Promise<BlacklistRow[]>;

  /**
   * Adds an entry with `fields` as given, and `createdAt` and `updatedAt` at
   * the time of the write. Answers the entry as stored. A missing or empty
   * `term`, or a `term` already listed with exactly that text (case and
   * spaces count), is refused.
   */
  abstract addBlacklistEntry(
    fields: BlacklistEntryFields,
  ): Promise<BlacklistRow>;

  /** The entry with this id, or null when none has it. */
  abstract blacklistEntry(id: string): Promise<BlacklistRow | null>;

  /** Deletes the entry with this id. No entry with this id is not an error. */
  abstract deleteBlacklistEntry(id: string): Promise<void>;

  /**
   * For each of `terms` in order: when no entry has exactly that term, adds
   * one with `reason` and `createdAt` and `updatedAt` at the time of the
   * write; when one has, sets only its `updatedAt` to that time (its term and
   * reason stay). Each term is written as given, with no check of the entry's
   * rules. An empty list writes nothing and answers zeros.
   */
  abstract importBlacklist(
    terms: readonly string[],
    reason: string,
  ): Promise<BlacklistImportResult>;
}
