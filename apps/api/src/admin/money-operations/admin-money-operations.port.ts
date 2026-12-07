import type { QuarantineEvidenceLookups } from 'src/involve/quarantine-evidence';
import type { MyCashbackObservation } from 'src/user/mycashback-adjudication-observations';

import type {
  AdminMoneyOperation,
  AdminMoneyOperationKind,
  AdminMoneyOperationPreview,
  AdminMoneyOperationStatus,
  AdminMoneyPreviewKind,
} from './schemas/admin-money-operation.schema';

/**
 * #6405 Part 3 (first slice): the run journal and the previews behind the
 * admin money operations (`admin_money_operations` and
 * `admin_money_operation_previews`). `AdminMoneyOperationsService` moved
 * onto it in Part 4a. Part 4b adds the service's conversion and
 * missing-order claim reads (`conversions`, `missingorders`), all but the
 * cohort aggregation. `MongoAdminMoneyOperationsAdapter` is the only file
 * that holds these models.
 *
 * - **Fences.** A run's `idempotency_key` is unique, and so is its
 *   `lock_key` while its status is `running`. A preview's `token` is unique.
 *   They hold only once `ensureIndexes` has succeeded: both collections are
 *   created without indexes on deploy.
 * - **Rows.** A read answers the stored row as a plain object with every
 *   stored field, or null when no row matches. Ids stay as the store holds
 *   them.
 * - **No transaction.** None of these calls joins a run of
 *   `TransactionPort`: the journal records a run, it is not part of the
 *   run's writes.
 * - **Failures.** A store failure rejects. No method answers null,
 *   `'duplicate'` or `'not_running'` because the store failed.
 */

/**
 * #6405 Part 4b: a conversion or a missing-order claim as read: a plain
 * object holding the fields the read names (and `_id`, unless it says
 * otherwise), each as stored. A field the row does not hold is absent.
 */
export type MoneyOperationConversionRow = Record<string, unknown>;
export type MoneyOperationClaimRow = Record<string, unknown>;

/** One page of a list: `skip` rows passed over, at most `limit` answered. */
export type MoneyOperationPage = { skip: number; limit: number };

/** A stored run, as read. */
export type MoneyOperationRunRow = AdminMoneyOperation & { _id: unknown };

/** A stored preview, as read. */
export type MoneyOperationPreviewRow = AdminMoneyOperationPreview & {
  _id: unknown;
};

/** A run as it starts: the store writes it with status `running`. */
export type NewMoneyOperationRun = {
  idempotency_key: string;
  operation: AdminMoneyOperationKind;
  lock_key: string;
  actor_id: string;
  actor_label: string;
  reason: string;
  params_key: string;
  preview_token: string;
  started_at: Date;
};

/** A preview as it is saved. */
export type NewMoneyOperationPreview = {
  token: string;
  kind: AdminMoneyPreviewKind;
  actor_id: string;
  params_key: string;
  state_hash: string;
  summary: Record<string, unknown>;
  expires_at: Date;
};

/**
 * How a run ended: its status, and its result, before and after or its
 * error, with `finished_at`. Every key is a field of the run.
 */
export type MoneyOperationOutcome = {
  status: AdminMoneyOperationStatus;
} & Record<string, unknown>;

export abstract class AdminMoneyOperationsPort {
  /**
   * Builds both collections' indexes: the unique `idempotency_key`, the
   * unique running `lock_key`, the operation and start-time index, the
   * unique preview `token` and the preview expiry on `expires_at`. Safe to
   * call again. Rejects when either build fails.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * Saves one preview, checked against the schema (every field required,
   * `kind` one of the preview kinds). A token already stored, or a row the
   * schema refuses, rejects with the store's own error.
   */
  abstract insertPreview(row: NewMoneyOperationPreview): Promise<void>;

  /** The preview with this token, expired or not, or null. */
  abstract findPreview(token: string): Promise<MoneyOperationPreviewRow | null>;

  /** The run with this request id, whatever its status, or null. */
  abstract findRun(
    idempotencyKey: string,
  ): Promise<MoneyOperationRunRow | null>;

  /** The run holding this lock (status `running`), or null. */
  abstract findRunningRun(
    lockKey: string,
  ): Promise<MoneyOperationRunRow | null>;

  /**
   * Stores a new run with status `running`, checked against the schema.
   * `'duplicate'` when a unique fence refuses it: the request id is taken,
   * or another run holds the lock. Nothing is stored then. Any other
   * failure, a row the schema refuses included, rejects with the store's
   * own error.
   */
  abstract startRun(
    row: NewMoneyOperationRun,
  ): Promise<'started' | 'duplicate'>;

  /**
   * Appends one entry to the run's `progress`, in order, whatever its
   * status. No run with this request id: nothing is written.
   */
  abstract pushRunProgress(
    idempotencyKey: string,
    entry: Record<string, unknown>,
  ): Promise<void>;

  /**
   * Sets the outcome's fields on the run only while it is `running`.
   * `'not_running'` when no run with this request id is running (it ended,
   * was ended as stale, or does not exist); nothing is written then.
   */
  abstract finishRun(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<'finished' | 'not_running'>;

  /**
   * Keeps a late finish beside an `abandoned` run, in `late_outcome`. A run
   * with any other status, or none, is left as it is.
   */
  abstract recordLateOutcome(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<void>;

  /**
   * Ends the run with this request id as stale when it is still `running`
   * and started before `startedBefore`: status `abandoned`, `finished_at`
   * `now`, error `lock expired`. That frees its lock. A run that finished,
   * or started at or after `startedBefore`, is left as it is.
   */
  abstract abandonStaleRun(
    idempotencyKey: string,
    startedBefore: Date,
    now: Date,
  ): Promise<void>;

  // ---------------------------------------------------------------------------
  // #6405 Part 4b: the conversion and missing-order claim reads. Each reads
  // outside any transaction and answers plain rows; a store failure rejects,
  // never an empty list, a zero count or null.
  // ---------------------------------------------------------------------------

  /**
   * The held conversions (status `quarantined`) whose `flag_reason` is one
   * of `reasons`, oldest `createdAt` first, at most `limit`. Each row holds
   * the held list's fields: the ids, offer, member, amounts, status, reason,
   * dates, release and keep records, `raw`, `merchant_id` and `source`.
   */
  abstract findHeldConversions(
    reasons: readonly string[],
    limit: number,
  ): Promise<MoneyOperationConversionRow[]>;

  /**
   * One page of the held conversions (status `quarantined`) with this exact
   * `flag_reason`, by `createdAt` then `_id`, and how many there are in all.
   * Each row holds the Unclaimed list's fields (ids, source, offer, market,
   * amounts, dates, `raw.original_conversion_status` and every order-number
   * key).
   */
  abstract findHeldConversionPage(
    flagReason: string,
    page: MoneyOperationPage,
  ): Promise<{ rows: MoneyOperationConversionRow[]; total: number }>;

  /**
   * The missing-order claims whose status is not `rejected` (a claim with no
   * status included), at most `limit`, with their ids, member, order ids,
   * status, offer snapshot and `createdAt`. The read gives up and rejects
   * once it has run for `maxTimeMs`.
   */
  abstract findOpenClaims(
    limit: number,
    maxTimeMs: number,
  ): Promise<MoneyOperationClaimRow[]>;

  /**
   * The order-number keys of the Involve conversion (`source` `involve`, or
   * none) with this `conversion_id`, or null. `conversionId` is cast as the
   * schema casts it; text that is not a number rejects.
   */
  abstract findInvolveConversionOrderKeys(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null>;

  /**
   * The status of the Involve conversion (`source` `involve`, or none) with
   * this `conversion_id`, as `{ conversion_status }` with no `_id`, or null.
   */
  abstract findInvolveConversionStatus(
    conversionId: number,
  ): Promise<{ conversion_status?: unknown } | null>;

  /**
   * How many conversions of this `source` were made from `from` to `to`,
   * both included, and of this `offerId` when one is given.
   */
  abstract countConversionsMadeBetween(filter: {
    source: string;
    from: Date;
    to: Date;
    offerId?: number;
  }): Promise<number>;

  /**
   * The conversion with this `conversion_id`, every stored field, or null.
   * `conversionId` is cast as the schema casts it; text that is not a number
   * rejects.
   */
  abstract findConversion(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null>;

  /** Aggregated cohort stats for Involve audit (`cohortStats`). */
  abstract aggregateCohortStats(
    cohort: string,
  ): Promise<Record<string, unknown>[]>;

  /** Funded MyCashback accounts unlinked from any member (`listStrandedMyCashbackAccounts`). */
  abstract listStrandedMyCashbackAccounts(): Promise<Record<string, unknown>[]>;

  /** Member `_id` + `username` for held conversion rows. */
  abstract findMemberUsernamesByIds(
    ids: readonly unknown[],
  ): Promise<Array<{ _id: unknown; username?: unknown }>>;

  /** Contested MyCashback link candidate users by id. */
  abstract findContestUsersByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]>;

  /** Click and brand lookups behind quarantined-conversion evidence (`listHeldConversions`, `previewHeldConversion`). */
  abstract quarantineEvidenceLookups(
    clicks: boolean,
  ): QuarantineEvidenceLookups;

  /** Contested MyCashback link evidence (`observeMyCashbackAccount`). */
  abstract observeMyCashbackAccount(
    accountId: string,
  ): Promise<MyCashbackObservation>;

  /** Executes `work` inside one store transaction, passing an opaque session handle. */
  abstract runInTransaction<T>(
    work: (txSession: unknown) => Promise<T>,
  ): Promise<T>;

  /** Links a MyCashback account onto a member inside a transaction and appends optional audit inside that transaction. */
  abstract adjudicateMyCashbackLink(input: {
    userId: string;
    accountId: string;
    linkedBy: string;
    afterLink?: (txSession: unknown) => Promise<void>;
  }): Promise<'linked' | 'user_gained_link' | 'account_already_owned'>;
}
