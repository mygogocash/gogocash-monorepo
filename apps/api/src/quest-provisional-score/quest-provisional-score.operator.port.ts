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

  /** Read positive projections with an existing member, by descending score and ascending member id. */
  abstract readRankedProjections(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreProjectionEvidenceRow[]>;
}
