import type { Types } from 'mongoose';

/**
 * The one lease row of the quest provisional-score re-pull
 * (`QuestProvisionalScoreReconciliationService`). Other leases share its
 * collection under other keys.
 */
export const RECONCILIATION_LEASE_KEY =
  'quest-provisional-score:authoritative-reconciliation:v1';

/**
 * The re-pull's lease row as the store answers it after a take: every stored
 * field, with the schema's defaults filled in. The service reads the cycle
 * fields below.
 */
export type QuestProvisionalScoreReconciliationLease = {
  owner_token: string;
  reconciliation_cursor_id?: Types.ObjectId;
  reconciliation_high_water_id?: Types.ObjectId;
  last_reconciliation_at?: Date;
  backoff_until?: Date;
  backoff_attempts?: number;
  [field: string]: unknown;
};

export type ReconciliationScopeQuery = {
  questId: Types.ObjectId | string;
  policy: string;
  states: readonly string[];
  projectionVersion: number;
  windowStartAt: Date;
  windowEndExclusiveAt: Date;
  arrivalGraceEndAt: Date;
};

export type ReconciliationCandidateFilter = {
  windowStart: Date;
  windowEnd: Date;
  statuses: readonly string[];
};

export type ReconciliationCandidate = {
  _id: Types.ObjectId;
  conversion_id: number;
};

export type ReconciliationFailureUpdate = {
  expiresAt: Date;
  backoffUntil: Date;
  backoffAttempts: number;
  lastErrorCode: string;
};

/**
 * #6405 Part 19a & 19b: the lease, scope eligibility read, candidate conversion
 * reads, write fence, and backoff write of `QuestProvisionalScoreReconciliationService`.
 */
export abstract class QuestProvisionalScoreReconciliationPort {
  /**
   * Takes the lease for `ownerToken` until `expiresAt`, creating the row when
   * there is none. It is taken only when it has run out (`expires_at` at or
   * before `now`, or absent), is not backing off (`backoff_until` at or
   * before `now`, or absent), and either has a cycle open (the
   * `reconciliation_high_water_id` field is present, whatever it holds: a
   * stored null counts as present) or finished its last cycle at or before
   * `cycleCutoff` (or never). Answers the row after the take, or null when it
   * was not taken: another run holds it, or two runs created it at once and
   * the other one won.
   */
  abstract takeLease(
    ownerToken: string,
    now: Date,
    expiresAt: Date,
    cycleCutoff: Date,
  ): Promise<QuestProvisionalScoreReconciliationLease | null>;

  /**
   * Opens a cycle up to `highWater`: sets it, `expiresAt` and zero backoff
   * attempts, and clears the cursor, the backoff time and the error code.
   * False when the lease is not held by `ownerToken`.
   */
  abstract startCycle(
    ownerToken: string,
    highWater: Types.ObjectId,
    expiresAt: Date,
  ): Promise<boolean>;

  /**
   * Moves `expires_at` to `expiresAt`. False when the lease is not held by
   * `ownerToken` or has run out (`expires_at` at or before `now`).
   */
  abstract renewLease(
    ownerToken: string,
    now: Date,
    expiresAt: Date,
  ): Promise<boolean>;

  /**
   * Saves `cursor` as the last conversion done, with `expiresAt` and zero
   * backoff attempts, and clears the backoff time and the error code. False
   * when the lease is not held by `ownerToken`.
   */
  abstract checkpoint(
    ownerToken: string,
    cursor: Types.ObjectId,
    expiresAt: Date,
  ): Promise<boolean>;

  /**
   * Closes the cycle at `now`: records it as the last cycle, gives the lease
   * back (expires at `now`), zeroes the backoff attempts and clears the
   * cursor, the high-water id, the backoff time and the error code. Changes
   * nothing when the lease is not held by `ownerToken`.
   */
  abstract completeCycle(ownerToken: string, now: Date): Promise<void>;

  /**
   * Gives the lease back at `now` and keeps the cycle open. Changes nothing
   * when the lease is not held by `ownerToken`.
   */
  abstract releaseLease(ownerToken: string, now: Date): Promise<void>;

  /**
   * Gives the lease back at `now` with the error code
   * `grace_closed_incomplete`, keeping the cycle where it stopped. Changes
   * nothing when the lease is not held by `ownerToken`.
   */
  abstract markGraceClosedIncomplete(
    ownerToken: string,
    now: Date,
  ): Promise<void>;

  /** #6405 Part 19b: true when the pinned scope quest is eligible to reconcile. */
  abstract isScopeQuestEligible(
    scope: ReconciliationScopeQuery,
  ): Promise<boolean>;

  /** #6405 Part 19b: newest unresolved candidate conversion in the window. */
  abstract latestCandidate(
    filter: ReconciliationCandidateFilter,
  ): Promise<ReconciliationCandidate | null>;

  /** #6405 Part 19b: ascending batch of candidate conversions up to `highWater`. */
  abstract candidates(
    filter: ReconciliationCandidateFilter,
    highWater: Types.ObjectId,
    cursor?: Types.ObjectId,
    limit?: number,
  ): Promise<ReconciliationCandidate[]>;

  /** #6405 Part 19b: in-transaction compare-and-set lease fence check. */
  abstract assertLeaseFenceInRun(
    ownerToken: string,
    expiresAt: Date,
    sessionOrTx: unknown,
    callTimeoutMs?: number,
  ): Promise<boolean>;

  /** #6405 Part 19b: out-of-transaction lease ownership check. */
  abstract assertLeaseFenceHeld(
    ownerToken: string,
    callTimeoutMs?: number,
  ): Promise<boolean>;

  /** #6405 Part 19b: releases the lease with backoff state after a failed run. */
  abstract persistFailure(
    ownerToken: string,
    update: ReconciliationFailureUpdate,
  ): Promise<void>;
}
