import type { Types } from 'mongoose';

import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import type { QuestBannerKey } from './quest-media.validation';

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

/** The command journal for a quest media write. Store failures propagate. */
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
}
