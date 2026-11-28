import type { TransactionToken } from 'src/data-access/transaction.port';

import type { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';

/**
 * The provisional-score queue's store (#6403 Part 5): what the coordinator
 * reads and enqueues, what its conversion gap scan reads and checkpoints,
 * how the worker claims and settles a job, and the two reads of the prize
 * check.
 *
 * Reads answer plain rows (no document methods) with the types the store
 * holds: an ObjectId stays an ObjectId and a Date a Date, and a field a row
 * lacks is left out. An id the port answered (a job's `_id`, a state's
 * `conversion_id`, a lease's cursor) goes back to it as it was answered. A
 * store failure throws; no method answers empty, null, zero or false for
 * one. Job writes are compare-and-set on the job's id, `status: 'leased'`
 * and the lease token, and answer whether they matched where the caller
 * reads it. A write that takes a transaction token runs in that
 * transaction and is undone with it.
 *
 * Conversion and Quest belong to other modules; this module's MongoDB
 * adapter is the only place they are read from here (the rule for records
 * another module owns, #6402 question 2 option A).
 */

/** A conversion's provider address, as `canonicalConversionAddress` gives it. */
export type ConversionAddress = {
  source: string;
  provider_account: string;
  provider_conversion_id: string;
};

/** A durable conversion, whole, as stored. */
export type StoredConversion = Record<string, unknown>;

/** A quest the coordinator may enqueue for: its id and scoring configuration. */
export type EnqueueQuestRow = { _id: unknown; provisional_scoring?: unknown };

export type EnqueueQuestQuery = {
  /** The allowlisted quests, 24 hex characters each. */
  questIds: readonly string[];
  /** When the conversion was observed: the quest's grace must end after it. */
  observedAt: Date;
  /** When the conversion happened, if known: the quest's window must hold it. */
  conversionAt: Date | null;
  /** Quests that already scored the conversion, as `distinctScoredQuestIds` answered them. */
  scoredQuestIds: readonly unknown[];
};

/** One job to store unless its key is already stored. */
export type PendingJob = {
  jobKey: string;
  /** 24 hex characters. */
  questId: string;
  /** 24 hex characters. */
  conversionId: string;
  sourcePayloadHash: string;
  observedAt: Date;
  sourceAuthoritative: boolean;
  /** Stored only when given. */
  sourceTransitionVersion?: number;
};

/** The gap scan's lease as stored, whole, while this owner holds it. */
export type HeldGapScanLease = Record<string, unknown> & {
  last_completed_at?: Date;
  last_completed_id?: unknown;
};

export type GapScanPageQuery = {
  /** Conversions updated after this instant. */
  from: Date;
  /** ... and at or before this one. */
  now: Date;
  /** When set, a conversion updated exactly at `from` with a greater id is taken too. */
  cursorId?: unknown;
  limit: number;
};

export type GapScanCheckpoint = {
  /** The scan's lease key. */
  leaseKey: string;
  ownerToken: string;
  highWaterAt: Date;
  /** Stored as the cursor only when `hasMore`. */
  highWaterId?: unknown;
  /** A full page: keep the cursor. Otherwise the cursor is removed. */
  hasMore: boolean;
};

/** A job the worker claimed, whole, as stored after the claim. */
export type ClaimedScoreJob = QuestProvisionalScoreJob & {
  _id: unknown;
  createdAt?: Date;
  updatedAt?: Date;
};

export type JobClaim = {
  /** A job is due when it is available at or before this instant, or its lease expired by then. */
  now: Date;
  leaseToken: string;
  leaseExpiresAt: Date;
};

/** A scored order of the prize check: its member and conversion ids. */
export type ActiveScoreState = {
  _id: unknown;
  user_id?: unknown;
  conversion_id?: unknown;
};

export type ActiveScoreStateQuery = {
  /** 24 hex characters. */
  questId: string;
  projectionVersion: number;
  /** 24 hex characters each. */
  userIds: readonly string[];
};

/** An order's id and its status as stored (left out when the order has none). */
export type OrderStatusRow = { _id: unknown; conversion_status?: unknown };

export abstract class QuestProvisionalScoreQueuePort {
  // --- the prize check

  /**
   * The quest's active scored orders at this projection version for these
   * members (`score_active` exactly true): `_id`, `user_id` and
   * `conversion_id`, each when stored.
   */
  abstract findActiveScoreStates(
    query: ActiveScoreStateQuery,
  ): Promise<ActiveScoreState[]>;

  /** These orders' statuses (`_id` and `conversion_status`), for the ids stored; in no fixed order. */
  abstract findConversionStatuses(
    conversionIds: readonly unknown[],
  ): Promise<OrderStatusRow[]>;

  // --- the coordinator

  /**
   * The durable conversion at this provider address, or, when
   * `legacyConversionId` is given, an Involve conversion with that numeric
   * id stored with `source: 'involve'` or no source; the first such
   * conversion stored, whole; null when none.
   */
  abstract findPersistedConversion(
    address: ConversionAddress,
    legacyConversionId: number | null,
  ): Promise<StoredConversion | null>;

  /** Which of these quests already hold a score state for the conversion (each id once). */
  abstract distinctScoredQuestIds(
    questIds: readonly string[],
    conversionId: string,
  ): Promise<unknown[]>;

  /**
   * The allowlisted quests on the tracked-pending policy, in the shadow or
   * live state, whose arrival grace ends after `observedAt`, and whose
   * window holds `conversionAt` or which already scored the conversion:
   * `_id` and `provisional_scoring`. The caller gives at least one of the
   * two: a conversion time or a scored quest.
   */
  abstract findEnqueueQuests(
    query: EnqueueQuestQuery,
  ): Promise<EnqueueQuestRow[]>;

  /**
   * Stores each job as pending, attempt 0, available at its observation,
   * unless a job with its key is stored; a stored job is left as it is, but
   * for its update time, and a field it lacks stays missing. The jobs go to
   * the store as one unordered write.
   */
  abstract upsertPendingJobs(jobs: readonly PendingJob[]): Promise<void>;

  /** The lease of `leaseKey` while `ownerToken` holds it, whole; null when it does not. */
  abstract findHeldGapScanLease(
    leaseKey: string,
    ownerToken: string,
  ): Promise<HeldGapScanLease | null>;

  /**
   * The next page of conversions to scan, whole: updated after `from` and
   * at or before `now` (and, from a cursor, updated exactly at `from` with a
   * greater id), oldest update first and, on a tie, the lower id first; at
   * most `limit`.
   */
  abstract findGapScanConversions(
    query: GapScanPageQuery,
  ): Promise<StoredConversion[]>;

  /**
   * Moves the gap scan's checkpoint on the lease of `leaseKey` while
   * `ownerToken` holds it, and clears its error. True when the lease was this owner's.
   */
  abstract checkpointGapScan(checkpoint: GapScanCheckpoint): Promise<boolean>;

  /** Records the gap scan's failure on the lease of `leaseKey` while `ownerToken` holds it. */
  abstract markGapScanFailed(
    leaseKey: string,
    ownerToken: string,
    errorCode: string,
  ): Promise<void>;

  // --- the worker

  /**
   * Claims the due job created first (a pending or retryable job available
   * by `now`, or one with no availability; or a leased job whose lease
   * expired by `now`): leases it to `leaseToken` until `leaseExpiresAt`,
   * adds one attempt and clears its error. The job as stored after the
   * claim; null when no job is due.
   */
  abstract claimNextJob(claim: JobClaim): Promise<ClaimedScoreJob | null>;

  /** Settles a leased job as superseded by a newer snapshot of its order. */
  abstract markJobSuperseded(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
  ): Promise<void>;

  /** Whether the job is still leased to `leaseToken`, read in the transaction. */
  abstract findOwnedJob(
    jobId: unknown,
    leaseToken: string,
    tx: TransactionToken,
  ): Promise<boolean>;

  /** Completes a leased job in the transaction. True when it was still leased to `leaseToken`. */
  abstract completeJobInTransaction(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean>;

  /** Settles a leased job as quarantined with `errorCode`. */
  abstract quarantineJob(
    jobId: unknown,
    leaseToken: string,
    errorCode: string,
    completedAt: Date,
  ): Promise<void>;

  /** Returns a leased job to the queue as retryable from `retryAt`. */
  abstract retryJob(
    jobId: unknown,
    leaseToken: string,
    retryAt: Date,
  ): Promise<void>;

  /**
   * Completes a leased job outside a transaction, keeping `observationCode`
   * as its code when given and clearing its code when not. True when it was
   * still leased to `leaseToken`.
   */
  abstract completeJob(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
    observationCode?: string,
  ): Promise<boolean>;
}

/**
 * The Nest argument is the port. A hand-built
 * `new QuestProvisionalScoreCoordinator(models...)` passes models (or an
 * empty stand-in), which do not speak the port.
 */
export function isQueuePort(
  value: unknown,
): value is QuestProvisionalScoreQueuePort {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.claimNextJob === 'function' &&
    typeof candidate.upsertPendingJobs === 'function'
  );
}
