/**
 * AdminWithdrawPort: the data-access port of the withdrawal calls in the root
 * file `admin/admin.service.ts` (#6405 Part 32d). This first slice holds the
 * six reads of the operator withdrawal list and its summary cards, all sent
 * outside any transaction:
 * - the list's search (`buildWithdrawSearchClauses`): the members who have a
 *   withdrawal in scope, then those of them whose email or username matches;
 * - the list's page and its count (`getWithdrawAll`);
 * - the summary's parent rows (`getWithdrawSummary`);
 * - the live MyCashback companions of a set of parents, read by both.
 *
 * Later slices (32e, 32f) add the approval transaction's reads and writes.
 * `MongoAdminWithdrawAdapter` is the MongoDB side; every adapter runs
 * `admin-withdraw.port.contract.ts`. `AdminService` keeps sending its own
 * calls until Part 33c moves it onto this port.
 *
 * Each method is one call the service sends today, call for call. The
 * filters (the market scope, the status and method filters, the search
 * clauses), the paging and the sort direction are built by the service and
 * given to the port as they are; who may list what is decided there and is
 * not changed here. The service skips the companion read when it has no
 * parent; the port does not skip it.
 *
 * Rows are plain objects (no document methods), with each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. A read the service made lean answers each row as stored, without the
 * schema's defaults or casts. The page read, which the service did not make
 * lean, answers each row through the withdrawal schema (its defaults and
 * casts, and every stored field, declared or not), as the document's
 * `toObject()` was, with `user_id` populated.
 *
 * Order: only the page is sorted (by `createdAt`, with no tie-break). Every
 * other list comes in the order the store returns it, which no caller may
 * rely on.
 *
 * Failures: a store failure rejects as the store threw it; no method answers
 * an empty list or a zero count for a database that is down. No method throws
 * at once, and none logs.
 */

/** A Mongo filter on the `withdraws` collection, as the service builds it. */
export type WithdrawFilter = Record<string, unknown>;

/**
 * The search pattern the service matches a member's email and username
 * with: an escaped literal and its regular-expression options.
 */
export type MemberSearchPattern = Readonly<{
  $regex: string;
  $options: string;
}>;

/** The page of the operator list: rows to skip, rows to answer, and the `createdAt` direction. */
export type WithdrawPaging = Readonly<{
  skip: number;
  limit: number;
  sortDirection: 1 | -1;
}>;

/**
 * Which fields a companion read answers:
 * - `'all'`: every stored field, except the two the schema hides from every
 *   default read (`return_reason`, `return_evidence_file`), as the list
 *   reads companions;
 * - `'summary'`: `_id`, `parent_withdraw_id`, `amount_total` and `status`
 *   only, each when stored, as the summary reads them.
 */
export type CompanionFields = 'all' | 'summary';

/**
 * A stored withdrawal as a read answers it: plain, each value as the read
 * answers it (stored for a lean read, through the schema for the page). The
 * fields present depend on the read; a narrow read answers only its own.
 */
export type AdminWithdrawRow = Readonly<Record<string, unknown>>;

/**
 * The member a page row's `user_id` is populated with: `_id`, `username`,
 * `email` and `address` only, through the member schema (an absent `address`
 * reads as the schema's default, `''`; an absent `username` or `email` is
 * left out). `null` when no member has the row's `user_id`.
 */
export type PopulatedWithdrawer = Readonly<{
  _id: unknown;
  username?: unknown;
  email?: unknown;
  address?: unknown;
}> | null;

/** A page row: an `AdminWithdrawRow` whose `user_id` is the populated member. */
export type AdminWithdrawPageRow = AdminWithdrawRow &
  Readonly<{ user_id: PopulatedWithdrawer }>;

export abstract class AdminWithdrawPort {
  /**
   * The distinct `user_id` values of the withdrawals `scope` matches, each
   * once, as stored (`distinct('user_id', scope)`). An empty list when none
   * matches.
   */
  abstract withdrawerIds(scope: WithdrawFilter): Promise<unknown[]>;

  /**
   * The `_id` of each member whose `_id` is one of `ids` and whose `email`
   * or `username` matches `pattern` (a lean read of `_id` only). An empty
   * list when none matches, `ids` included.
   */
  abstract matchingWithdrawers(
    ids: readonly unknown[],
    pattern: MemberSearchPattern,
  ): Promise<unknown[]>;

  /**
   * One page of the withdrawals `filter` matches, sorted by `createdAt` in
   * `paging.sortDirection`, after skipping `paging.skip` rows and keeping at
   * most `paging.limit`. Each row comes through the withdrawal schema with
   * every stored field, `return_reason` and `return_evidence_file` included
   * when stored, and `user_id` populated (`PopulatedWithdrawer`). An empty
   * list when none is on the page.
   */
  abstract withdrawPage(
    filter: WithdrawFilter,
    paging: WithdrawPaging,
  ): Promise<AdminWithdrawPageRow[]>;

  /** How many withdrawals `filter` matches, without paging. Zero when none. */
  abstract countWithdraws(filter: WithdrawFilter): Promise<number>;

  /**
   * The companions of the given parents that still settle: rows whose
   * `parent_withdraw_id` is one of `parentIds` and whose
   * `mycashback_voided_at` is null or missing. Lean: each row as stored,
   * with the fields `fields` names. An empty list when none matches,
   * `parentIds` included.
   */
  abstract liveCompanionsOf(
    parentIds: readonly unknown[],
    fields: CompanionFields,
  ): Promise<AdminWithdrawRow[]>;

  /**
   * The withdrawals `filter` matches, each with `_id`, `status`, `method`,
   * `amount_total`, `percent_fee`, `withdraw_fee_final`, `currency`,
   * `bank_name` and `createdAt` only, each when stored. Lean: each value as
   * stored. An empty list when none matches.
   */
  abstract withdrawSummaryParents(
    filter: WithdrawFilter,
  ): Promise<AdminWithdrawRow[]>;
}
