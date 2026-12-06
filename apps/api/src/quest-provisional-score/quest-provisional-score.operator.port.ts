import type { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { QuestScoreProjectionEvidenceRow } from './quest-provisional-score.evidence';

export type QuestScoreFallbackOfferEvidenceRow = {
  _id: unknown;
  merchant_id?: unknown;
  extra_point?: unknown;
  disabled?: unknown;
  status?: unknown;
  updatedAt?: unknown;
};

/** A quest row as stored: a lean read, with no schema defaults filled in. */
export type QuestScoreOperatorQuestRow = Record<string, unknown> & {
  _id: Types.ObjectId;
};

/** A conversion row with only the fields the operator classifies and hashes. */
export type QuestScoreWindowConversionRow = Record<string, unknown> & {
  _id: Types.ObjectId;
};

/** The conversion time range the operator scans: start included, end excluded. */
export type QuestScoreConversionWindow = {
  start: Date;
  endExclusive: Date;
};

/**
 * A current score state row as stored, with only the fields a read selects
 * (and its id). A field the row does not store stays absent.
 */
export type QuestScoreStateRow = Record<string, unknown> & {
  _id: Types.ObjectId;
};

/** The event and state rows of one legacy canary seed, as the runtime builds them. */
export type QuestScoreLegacyCanarySeedRows = {
  event: Record<string, unknown>;
  state: Record<string, unknown>;
};

export type QuestScoreMoneyBoundarySnapshot = {
  users: Record<string, unknown>[];
  conversions: Record<string, unknown>[];
  points: Record<string, unknown>[];
  withdrawals: Record<string, unknown>[];
  cashbacks: Record<string, unknown>[];
};

/** Read the stored evidence the operator compares before and after a batch. */
export abstract class QuestProvisionalScoreOperatorPort {
  /**
   * Project only the hashed fields, keeping their stored types and absence.
   * Read cashbacks named in the listed users' `mycashback_linked_ids` arrays.
   * A non-array value contributes no ids. Return each matching row once, by ascending id.
   * An empty conversion ID list returns no conversions. An empty user ID list
   * returns no users, points, or withdrawals. With no linked IDs, no cashbacks
   * are returned.
   */
  abstract readMoneyBoundary(
    conversionIds: Types.ObjectId[],
    userIds: Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<QuestScoreMoneyBoundarySnapshot>;

  /** Read eligible fallback offers in unspecified order with the scoring economics hash fields. */
  abstract readFallbackOffers(
    tx?: TransactionToken,
  ): Promise<QuestScoreFallbackOfferEvidenceRow[]>;

  /**
   * Read one quest as stored, or null when no quest has that id. A text id is
   * read as the ObjectId it spells; text that spells no ObjectId is refused.
   */
  abstract readQuest(
    questId: Types.ObjectId | string,
    tx?: TransactionToken,
  ): Promise<QuestScoreOperatorQuestRow | null>;

  /**
   * Read the conversions whose stored `datetime_conversion` meets the window's
   * range, ascending by that time and then by id. The range is MongoDB's own
   * `$gte` start and `$lt` end: a stored date inside it matches, a missing
   * field or a value of another type does not, and an array matches when its
   * elements meet the start and the end (one element can meet both, or one
   * each) and comes back as the stored array, not as a date. The operator
   * quarantines such a row as `invalid_conversion_observed_at`, so a store
   * must return it and never drop it. An array row sorts by its least
   * element, as MongoDB sorts an array field ascending, among the dates and
   * the other arrays, with the id breaking a tie. Each row carries only the
   * fields the operator classifies and hashes, with their stored types; a
   * field the row does not store stays absent.
   */
  abstract readWindowConversions(
    window: QuestScoreConversionWindow,
    tx?: TransactionToken,
  ): Promise<QuestScoreWindowConversionRow[]>;

  /**
   * Read the quest's score states at one projection version, each with its
   * `conversion_id` and `source_payload_hash` as stored, in unspecified order.
   * The gap scan compares the hashes with the in-window conversions.
   */
  abstract readScoreStateSourceHashes(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreStateRow[]>;

  /**
   * Read the quest's score states at one projection version for the listed
   * conversions, each with its `conversion_id` and `score_active` as stored,
   * in unspecified order. An empty list returns no states.
   */
  abstract readScoreStateActivity(
    questId: Types.ObjectId,
    projectionVersion: number,
    conversionIds: Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<QuestScoreStateRow[]>;

  /**
   * Insert a legacy canary seed in the caller's transaction: the event row,
   * then the state row, each as one new document with the schema's casts,
   * validation and timestamps. A refused write (a duplicate event key or
   * state, a row the schema refuses) rejects with the store's own error and
   * leaves the abort to the caller.
   */
  abstract insertLegacyCanarySeed(
    seed: QuestScoreLegacyCanarySeedRows,
    tx: TransactionToken,
  ): Promise<void>;

  /** Read positive projections with an existing member, by descending score and ascending member id. */
  abstract readRankedProjections(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreProjectionEvidenceRow[]>;
}
