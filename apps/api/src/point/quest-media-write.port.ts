import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import type { QuestBannerKey } from './quest-media.validation';
import type { Quest } from './schemas/quest.schema';

export type QuestMediaWriteAttempt = {
  requestKey: string;
  payloadHash: string;
  attemptToken: string;
};

export type QuestMediaWriteCommandRow = {
  request_key: string;
  payload_hash: string;
  quest_id: Types.ObjectId;
  expected_revision: number;
  expected_config_revision?: number;
  economic_change?: boolean;
  task_v2_economic_change?: boolean;
  status: 'uploading' | 'committing' | 'compensating' | 'committed' | 'failed';
  attempt_token: string;
  attempts: number;
  planned_assets: Array<{
    role: QuestBannerKey;
    folder: 'quests';
    asset: CommandOwnedStoredMediaAsset;
    upload_state: 'planned' | 'confirmed';
  }>;
  superseded_assets?: CommandOwnedStoredMediaAsset[];
  committed_revision?: number;
  replacement_cleanup_completed_at?: Date;
  qa_marker?: string;
  qa_cleanup_nonce_hash?: string;
};

export type QuestMediaWriteJournalEntry = QuestMediaWriteCommandRow & {
  lease_expires_at: Date;
};

/**
 * The quest write of one media attempt (#6403 Part 12b-2): its fences, the
 * admin's patch and the uploaded assets, by banner role, in upload order.
 */
export type QuestMediaCommit = {
  questId: Types.ObjectId;
  expectedRevision: number;
  expectedConfigRevision: number;
  economicChange: boolean;
  taskV2EconomicChange: boolean;
  requireDraftPublication: boolean;
  requestKey: string;
  attemptToken: string;
  qaMarker?: string;
  questPatch: Record<string, unknown>;
  assets: Array<{ role: QuestBannerKey; asset: CommandOwnedStoredMediaAsset }>;
};

/**
 * The command journal and the quest commit of a quest media write. Store
 * failures propagate.
 */
export abstract class QuestMediaWritePort {
  abstract ensureIndexes(): Promise<void>;

  /** Reads the primary and returns a plain row. */
  abstract commandByRequestKey(
    requestKey: string,
  ): Promise<QuestMediaWriteCommandRow | null>;

  /** A duplicate insert leaves the first attempt intact. */
  abstract insertCommand(
    row: QuestMediaWriteJournalEntry,
  ): Promise<'inserted' | 'duplicate'>;

  /** Replaces only the identified failed attempt. */
  abstract retryFailedCommand(
    failed: QuestMediaWriteAttempt,
    row: QuestMediaWriteJournalEntry,
  ): Promise<'replaced' | 'lost'>;

  /** Confirms one planned asset of the current uploading attempt. */
  abstract confirmUpload(
    attempt: QuestMediaWriteAttempt,
    role: QuestBannerKey,
    objectKey: string,
    leaseUntil: Date,
  ): Promise<'confirmed' | 'lost'>;

  /** Moves an uploading attempt to committing when no upload is planned. */
  abstract beginCommit(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
  ): Promise<'committing' | 'lost'>;

  /** An uploading, committing or already compensating attempt can compensate. */
  abstract beginCompensation(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
    lastError: string,
  ): Promise<void>;

  /** Marks a compensating attempt failed. A missed fence has no effect. */
  abstract markFailed(
    attempt: QuestMediaWriteAttempt,
    lastError: string,
  ): Promise<void>;

  /** The quest as stored, read on the primary, or null (#6403 Part 12b-2). */
  abstract currentQuest(questId: Types.ObjectId): Promise<Quest | null>;

  /**
   * Writes the admin's patch and the assets onto the quest when every fence
   * of `commit` still holds. An expected revision of 0 creates a missing
   * quest. Answers the saved quest as a plain row, or `'stale'` when a fence
   * no longer holds. Outside a transaction a unique-key refusal is `'stale'`;
   * inside one (`tx`) it throws `DuplicateKeyError`, which ends the run.
   */
  abstract commitQuestMedia(
    commit: QuestMediaCommit,
    tx: TransactionToken | null,
  ): Promise<Quest | 'stale'>;

  /** The quest this command's attempt wrote, read on the primary, or null. */
  abstract acceptedQuest(
    command: QuestMediaWriteCommandRow,
  ): Promise<Quest | null>;

  /** Marks the identified attempt committed at `revision` and drops its lease. */
  abstract markCommitted(
    attempt: QuestMediaWriteAttempt,
    revision: number,
  ): Promise<void>;

  /** Stamps the replacement clean-up of a committed attempt as done. */
  abstract recordReplacementCleanupDone(
    attempt: QuestMediaWriteAttempt,
    at: Date,
  ): Promise<void>;

  /**
   * Unfinished attempts whose lease has passed at `now` or is absent, read on
   * the primary in `_id` order, at most `limit`.
   */
  abstract expiredCommands(
    now: Date,
    limit: number,
  ): Promise<QuestMediaWriteCommandRow[]>;

  /**
   * Committed attempts with superseded assets whose replacement clean-up is
   * not stamped, read on the primary in `_id` order, at most `limit`.
   */
  abstract commandsAwaitingReplacementCleanup(
    limit: number,
  ): Promise<QuestMediaWriteCommandRow[]>;
}
