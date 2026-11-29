import type { Quest } from 'src/point/schemas/quest.schema';

import type { QuestScoreProjectionEvidenceRow } from './quest-provisional-score.evidence';

/**
 * What the provisional-score read service reads (#6403 Part 5): the quest's
 * scoring configuration, the ranked board, and the admin status (job counts,
 * the oldest queued and the newest completed job, the evidence rows and the
 * three leases the scanners keep).
 *
 * Every method is a read and answers plain rows (no document methods). Ids
 * and dates keep the types the store holds: an ObjectId stays an ObjectId
 * and a Date a Date. A field a row does not hold is left out, never set to
 * null or a default. A store failure throws; no method answers empty, null
 * or zero for it.
 *
 * Quest and the users the board joins belong to other modules; this
 * module's MongoDB adapter is the only place they are read from here (the
 * rule for records another module owns, #6402 question 2 option A).
 */

/** A quest as stored, whole: the read service reads its scoring configuration. */
export type BoardQuestRow = Partial<Quest> & { _id?: unknown };

/** How many jobs of one quest hold one status (`_id` is the status, null when a job has none). */
export type JobStatusCount = { _id: unknown; count: number };

/** The oldest queued job: its id and the time it was created, when it has one. */
export type QueuedJobRow = { _id: unknown; createdAt?: Date };

/** The newest completed job: its id and the time it completed, when it has one. */
export type CompletedJobRow = { _id: unknown; completed_at?: Date };

/** One evidence row of the admin status: a member's score parts and when it was projected. */
export type AdminProjectionRow = QuestScoreProjectionEvidenceRow & {
  projected_at?: Date;
};

/** The conversion gap scan's lease, as far as the admin status reads it. */
export type GapScanLeaseStatus = { _id: unknown; last_completed_at?: Date };

/** The point gap scan's lease, as far as the admin status reads it. */
export type PointGapScanLeaseStatus = {
  _id: unknown;
  expires_at?: Date;
  point_scan_completed_at?: Date;
  last_completed_at?: Date;
  last_completed_id?: unknown;
  last_error_code?: string;
};

/** The authoritative reconciliation's lease, as far as the admin status reads it. */
export type ReconciliationLeaseStatus = {
  _id: unknown;
  reconciliation_high_water_id?: unknown;
  last_reconciliation_at?: Date;
  backoff_until?: Date;
  backoff_attempts?: number;
  last_error_code?: string;
};

export type BoardQuery = {
  /** The quest's id, 24 hex characters. */
  questId: string;
  projectionVersion: number;
  /** One member's row only, 24 hex characters. */
  userId?: string;
};

export abstract class QuestProvisionalScoreBoardPort {
  /** The quest with that id, whole, as stored; null when there is none. */
  abstract findQuestById(questId: string): Promise<BoardQuestRow | null>;

  /**
   * The board: the quest's members at this projection version with a score
   * above 0 (a score that is missing or not a number never ranks), highest
   * score first and, on a tie, the lower member id first. A row whose member
   * no longer exists is left out. Each row: `_id` and `user_id` (the member
   * id), `username` ('' when the member has none or a null one), `point`,
   * `extra_point_received`, `extra_point_referral`, `point_social_reward`,
   * `bonus_over_300_received` (each left out when the row lacks its source)
   * and `conversion` (always `[]`).
   */
  abstract boardRows(
    query: BoardQuery,
  ): Promise<Array<Record<string, unknown>>>;

  /** The quest's jobs counted by status, in no fixed order. */
  abstract countJobsByStatus(questId: string): Promise<JobStatusCount[]>;

  /**
   * The quest's pending, leased or retryable job created first (a job with
   * no creation time counts as the oldest); null when none is queued.
   */
  abstract findOldestQueuedJob(questId: string): Promise<QueuedJobRow | null>;

  /**
   * The evidence rows: the quest's members at this projection version with a
   * score above 0 whose member still exists, highest score first and, on a
   * tie, the lower member id first. Each row holds `user_id`, the five score
   * parts, `score`, `source_high_water` and `projected_at`, each when stored;
   * no `_id`.
   */
  abstract adminProjectionRows(
    questId: string,
    projectionVersion: number,
  ): Promise<AdminProjectionRow[]>;

  /** The conversion gap scan's lease (`_id` and `last_completed_at`); null when none. */
  abstract findGapScanLeaseStatus(): Promise<GapScanLeaseStatus | null>;

  /** The point gap scan's lease (`_id` and the five fields it reports); null when none. */
  abstract findPointGapScanLeaseStatus(): Promise<PointGapScanLeaseStatus | null>;

  /** The authoritative reconciliation's lease (`_id` and the five fields it reports); null when none. */
  abstract findReconciliationLeaseStatus(): Promise<ReconciliationLeaseStatus | null>;

  /**
   * The quest's completed job that completed last (a job with no completion
   * time counts as the earliest); null when none has completed.
   */
  abstract findLastCompletedJob(
    questId: string,
  ): Promise<CompletedJobRow | null>;
}

/**
 * The Nest argument is the port. A hand-built `new QuestProvisionalScoreReadService(models...)`
 * passes models, which do not speak the port.
 */
export function isBoardPort(
  value: unknown,
): value is QuestProvisionalScoreBoardPort {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.boardRows === 'function' &&
    typeof candidate.findOldestQueuedJob === 'function'
  );
}
