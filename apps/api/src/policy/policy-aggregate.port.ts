import type { TransactionToken } from 'src/data-access/transaction.port';

import type { PolicyTransactionCapability } from './policy-transaction-capability';

/**
 * The policy aggregate save's port, Part A (#6462 Part 12).
 *
 * `PolicyAggregateService` asks the store whether it can run transactions,
 * reads a save command by its request key (the replay read and the claim's
 * read), lists the commands whose lease ran out, makes the domain checks
 * before a save (the active category, its policy, a retired or taken source
 * identity, a category of the same name), and moves a command through its
 * states (claim, reclaim, fail, compensate) through this port.
 * `MongoPolicyAggregateAdapter` is the MongoDB side: the
 * `policy_lifecycle_commands`, `categories`, `policies` and
 * `policy_category_sources` collections stay where they are.
 *
 * A command's fenced writes match the attempt they act for (`request_key`,
 * `payload_hash` and `attempt_token`, all three) and the state the service
 * read; a write that matched nothing answers `null`, never an error. A lease
 * has run out when `lease_expires_at` is at or before `now`, or absent. A
 * command "carries media" when it stores `planned_asset.object_key` or
 * `upload_state`; a write that requires no media matches only a command that
 * stores neither.
 *
 * A category is active when its `lifecycle_status` is `'active'` or when the
 * field is absent (a row written before lifecycles); a stored `null`, a
 * `'retired'` or a `'purging'` category is not.
 *
 * Ids cross the port as text: a category id is the 24-hex text of its
 * ObjectId (the service made it from one). Rows leave as plain rows: every
 * ObjectId in a row as its 24-hex text, dates as dates, every other stored
 * field as stored, a field the schema no longer names included.
 *
 * Transactions: the writes that only run inside one take
 * `tx: TransactionToken`. The writes and reads that run in one or outside
 * any take `tx: TransactionToken | null`: with a token they run inside that
 * transaction (a read sees the run's own writes), with `null` outside any.
 * The reads that never run in one take no token. Inside a run, a write a
 * unique key refuses throws `DuplicateKeyError` and ends the run; any other
 * store failure, in a run or not, leaves as the store threw it. None of the
 * answers (`null`, `[]`) stands in for a failure.
 */

export type PolicyAggregateCommandStatus =
  'processing' | 'compensating' | 'committed' | 'failed';

/** A policy save command as stored. A legacy row may hold other fields. */
export type PolicyAggregateCommandRow = {
  _id?: unknown;
  request_key: string;
  payload_hash: string;
  category_id: unknown;
  status: PolicyAggregateCommandStatus;
  attempt_token: string;
  compensation_token?: string;
  lease_expires_at?: Date;
  attempts: number;
  upload_state?: 'planned' | 'confirmed';
  planned_asset?: unknown;
  response?: Record<string, unknown>;
  last_error?: string;
  [field: string]: unknown;
};

/** The attempt a fenced write acts for. */
export type PolicyAggregateAttemptFence = {
  request_key: string;
  payload_hash: string;
  attempt_token: string;
};

/** A new command, stored once by the first claim of its request key. */
export type PolicyAggregateNewCommand = {
  request_key: string;
  payload_hash: string;
  /** The 24-hex text of the category's id, stored as its ObjectId. */
  category_id: string;
  status: 'processing';
  attempt_token: string;
  lease_expires_at: Date;
  attempts: number;
};

/** What a claim of a new attempt stores: its token and its lease. */
export type PolicyAggregateAttemptClaim = {
  attempt_token: string;
  lease_expires_at: Date;
};

/** What a move to compensation stores beside `status: 'compensating'`. */
export type PolicyAggregateCompensationClaim = {
  compensation_token: string;
  last_error: string;
  lease_expires_at: Date;
};

/** What a renewed compensation lease stores. */
export type PolicyAggregateCompensationRenewal = {
  compensation_token: string;
  lease_expires_at: Date;
};

/** A row of the `categories`, `policies` or `policy_category_sources` collection, as stored. */
export type PolicyAggregateStoredRow = {
  _id?: unknown;
  [field: string]: unknown;
};

/** A legacy category as the duplicate-name check reads it: its id and name only. */
export type PolicyAggregateLegacyCategoryName = {
  _id: unknown;
  name?: unknown;
};

export abstract class PolicyAggregatePort {
  /** Whether the store can run the save's transactions: the `hello` reply, read. */
  abstract inspectTransactionCapability(): Promise<PolicyTransactionCapability>;

  /**
   * At most `limit` commands that are `processing` or `compensating` and
   * whose lease ran out at `now`, in the store's own order.
   */
  abstract expiredCommands(
    now: Date,
    limit: number,
  ): Promise<PolicyAggregateCommandRow[]>;

  /**
   * The command stored under exactly this request key (an equality, never an
   * operator), or `null`.
   */
  abstract commandByRequestKey(
    requestKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null>;

  /**
   * Stores the new command as given, its category id as the store's id.
   * Another command under the same request key refuses it: the run ends with
   * `DuplicateKeyError`.
   */
  abstract createCommand(
    command: PolicyAggregateNewCommand,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * The attempt's `processing` command whose lease ran out becomes `failed`
   * with `lastError`, and loses its lease. Answers the command after the
   * write, or `null`.
   */
  abstract failExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    lastError: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null>;

  /**
   * The attempt's `processing` command whose lease ran out, carrying no
   * media, gets the new attempt token and lease, one more attempt, and loses
   * its compensation token, its compensation claim time and its last error.
   * Answers the command after the write, or `null`.
   */
  abstract reclaimExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null>;

  /**
   * The attempt's `failed` command, carrying no media, becomes `processing`
   * with the new attempt token and lease, one more attempt, and loses its
   * compensation token, its compensation claim time and its last error.
   * Answers the command after the write, or `null`.
   */
  abstract reclaimFailedAttempt(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null>;

  /**
   * The attempt's `processing` command (whatever its lease) becomes
   * `compensating` with the claim, and loses its compensation claim time.
   * Answers the command after the write, or `null`.
   */
  abstract beginCompensation(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null>;

  /**
   * The attempt's `processing` command whose lease ran out, carrying media,
   * becomes `compensating` with the claim, and loses its compensation claim
   * time. Answers the command after the write, or `null`.
   */
  abstract moveExpiredToCompensation(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null>;

  /**
   * The attempt's `compensating` command that holds `compensationToken` and
   * whose lease ran out gets the renewal's token and lease, and loses its
   * compensation claim time. Answers the command after the write, or `null`.
   */
  abstract renewExpiredCompensation(
    fence: PolicyAggregateAttemptFence,
    compensationToken: string,
    now: Date,
    renewal: PolicyAggregateCompensationRenewal,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null>;

  /** The active category with this id, or `null`. */
  abstract activeCategory(
    categoryId: string,
  ): Promise<PolicyAggregateStoredRow | null>;

  /** The policy of the category with this id, or `null`. */
  abstract categoryPolicy(
    categoryId: string,
  ): Promise<PolicyAggregateStoredRow | null>;

  /** A tombstoned source identity under this key, or `null`. */
  abstract tombstonedSource(
    sourceKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null>;

  /**
   * An active source identity under this key, of any category but
   * `categoryId` (of any category at all when it is `null`), or `null`.
   */
  abstract activeSourceOfAnotherCategory(
    sourceKey: string,
    categoryId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null>;

  /**
   * An active category whose `name_normalized` is exactly this name, other
   * than `excludeId` (any, when it is `null`), or `null`.
   */
  abstract activeCategoryNamed(
    nameNormalized: string,
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null>;

  /**
   * The id and name of every active category that stores no
   * `name_normalized`, other than `excludeId` (all, when it is `null`), in
   * the store's own order.
   */
  abstract activeLegacyCategoryNames(
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateLegacyCategoryName[]>;
}
