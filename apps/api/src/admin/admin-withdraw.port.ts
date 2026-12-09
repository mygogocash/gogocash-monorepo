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
 * The second slice (32e1) adds the withdrawal reads and writes of the
 * approval transaction (`updateRequestWithdraw`), each inside its run: the
 * withdrawal, its live companions, the status compare-and-set, and the two
 * companion updates. Later slices (32e2, 32f) add the member lock and the
 * saved-method, reservation and authoritative calls.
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
 * Transactions: the approval transaction's calls run only inside its run,
 * so each takes `tx: TransactionToken` first. A read with the token sees the
 * run's own writes; a write with the token commits or aborts with the run.
 * A duplicate key a write meets inside the run rejects with
 * `DuplicateKeyError`, spoils the token and ends the run, even when the
 * caller swallows it (#6557, #7278).
 *
 * Failures: a store failure rejects as the store threw it; no method answers
 * an empty list, null or a zero count for a database that is down. No method
 * throws at once, and none logs.
 */
import type { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { PayoutAccountRef } from 'src/withdraw/withdraw-returned';

export type ReservationReleaseAuditEntry = {
  actor_type: 'admin';
  actor_id: string;
  actor_label: string;
  action: 'withdraw.gogopass_benefit.released' | 'withdraw.fee_coupon.restored';
  entity_type: 'withdraw';
  entity_id: string;
  summary: string;
  metadata: Record<string, unknown>;
};

export interface ReleaseWithdrawReservationInRunInput {
  readonly withdrawId: Types.ObjectId;
  readonly couponId: unknown;
  readonly previousStatus: string | undefined;
  readonly nextStatus: string;
  readonly releaseLabel: string;
  readonly actor: {
    readonly actor_type: 'admin';
    readonly actor_id: string;
    readonly actor_label: string;
  };
  readonly appendActivity: (
    entry: ReservationReleaseAuditEntry,
  ) => Promise<void>;
}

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

/**
 * An update of the approval transaction, as the service builds it: the
 * fields to set, and the payout-details clock fields to remove when the
 * write is an ask (`withPayoutCorrectionClockReset`). The store casts each
 * field to its path's type and stamps `updatedAt`.
 */
export type WithdrawUpdate = Readonly<{
  $set: Readonly<Record<string, unknown>>;
  $unset?: Readonly<Record<string, ''>>;
}>;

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

  /**
   * Inside the run: the withdrawal with this `_id`, through the withdrawal
   * schema (its defaults and casts, every stored field but the two the
   * schema hides from every default read: `return_reason`,
   * `return_evidence_file`), as the hydrated document's `toObject()`. Null
   * when none has the id.
   */
  abstract withdrawInRun(
    tx: TransactionToken,
    id: unknown,
  ): Promise<AdminWithdrawRow | null>;

  /**
   * Inside the run: the companions of this parent that still settle (its
   * `parent_withdraw_id`, `mycashback_voided_at` null or missing), in any
   * status. Lean: each row as stored, without the two hidden return fields.
   * An empty list when none matches.
   */
  abstract liveCompanionsInRun(
    tx: TransactionToken,
    parentId: unknown,
  ): Promise<AdminWithdrawRow[]>;

  /**
   * Inside the run: applies `update` to the first withdrawal `cas` matches
   * (the service's compare-and-set: its `_id`, the status it read, and the
   * slip it read), and answers that withdrawal after the write, read as
   * `withdrawInRun` reads it. Null, with nothing written, when none matches:
   * the status or the slip changed since the read.
   */
  abstract casWithdrawInRun(
    tx: TransactionToken,
    cas: WithdrawFilter,
    update: WithdrawUpdate,
  ): Promise<AdminWithdrawRow | null>;

  /**
   * Inside the run: applies `update` to every live companion of this parent
   * whose `status` is `status` (a payout-details re-ask on the parent, which
   * keeps its status). A non-live companion, or one in another status, is
   * left as it is. Answers nothing: the re-ask does not read the count.
   */
  abstract correctCompanionPayoutsInRun(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<void>;

  /**
   * Inside the run: applies `update` to every live companion of this parent
   * whose `status` is `status` (the parent's status move), and answers how
   * many companions matched: the store's matched count, which counts a
   * companion the update left unchanged; its modified count when the store
   * answers no matched count; zero when it answers neither. A non-live
   * companion, or one in another status, is left as it is.
   */
  abstract moveCompanionStatusInRun(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<number>;

  /** Inside the run: lean owner user row for market scope and two-person checks. */
  abstract findWithdrawOwnerInRun(
    tx: TransactionToken,
    userId: unknown,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Inside the run: serializes payout approval on the member row when not
   * merged and not frozen. Rejects with `ConflictException` when merged.
   */
  abstract lockApprovedWithdrawMemberInRun(
    tx: TransactionToken,
    userId: unknown,
  ): Promise<'locked' | 'frozen' | 'not_found'>;

  /** Inside the run: increments withdraw_lock_seq when recording a bank return. */
  abstract lockReturnedWithdrawMemberInRun(
    tx: TransactionToken,
    userId: unknown,
  ): Promise<void>;

  /** Inside the run: flags saved payout methods matching `accounts` as returned. */
  abstract flagReturnedPayoutMethodsInRun(
    tx: TransactionToken,
    userId: unknown,
    accounts: readonly PayoutAccountRef[],
    now: Date,
  ): Promise<number>;

  /** Primary-read authoritative withdrawal document after an uncertain commit. */
  abstract findAuthoritativeWithdraw(
    withdrawId: unknown,
    includeReturnEvidence: boolean,
  ): Promise<AdminWithdrawRow | null>;

  /**
   * Releases a withdrawal's GoGoPass slot and fee coupon inside `tx` when the
   * status move warrants it, recording audit entries through `input.appendActivity`.
   */
  abstract releaseReservationInRun(
    tx: TransactionToken,
    input: ReleaseWithdrawReservationInRunInput,
  ): Promise<void>;
}
