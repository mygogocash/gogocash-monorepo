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

  /** Read positive projections with an existing member, by descending score and ascending member id. */
  abstract readRankedProjections(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreProjectionEvidenceRow[]>;
}
