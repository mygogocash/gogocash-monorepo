import type { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';

export const QUEST_CONFIG_TRANSACTION_PORT = Symbol(
  'QUEST_CONFIG_TRANSACTION_PORT',
);

export type SourceConfigFenceRecord = {
  _id?: unknown;
  fence_key?: unknown;
  revision?: unknown;
};

export type QuestFreezeCandidate = {
  _id: Types.ObjectId;
  config_revision?: number;
  task_v2_state_frozen_at?: Date;
};

export type QuestConfigWindow = {
  start_date: Date;
  end_date: Date;
  task_v2_state_frozen_at?: Date;
  task_v2_state_frozen_reason?: string;
};

/** The source/config fence and the reads that decide whether an edit can run. */
export abstract class QuestConfigFencePort {
  abstract readSourceFence(
    tx: TransactionToken,
  ): Promise<SourceConfigFenceRecord | null>;
  /** True only if the singleton matched the read revision and advanced. */
  abstract advanceSourceFence(
    revision: number,
    tx: TransactionToken,
  ): Promise<boolean>;
  abstract findFreezeCandidates(
    qualifyingAt: Date,
    tx: TransactionToken,
  ): Promise<QuestFreezeCandidate[]>;
  /** True if the same revision and eligible, unfrozen window still match. */
  abstract freezeQuest(
    questId: Types.ObjectId,
    revision: number,
    qualifyingAt: Date,
    frozenAt: Date,
    tx: TransactionToken,
  ): Promise<boolean>;
  abstract readConfigWindow(
    questId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<QuestConfigWindow | null>;
  abstract hasProgress(
    questId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<boolean>;
  /** Uses the caller's quest ID spelling in the ledger key prefix. */
  abstract hasAward(questId: string, tx: TransactionToken): Promise<boolean>;
  abstract hasAccountSource(
    start: Date,
    end: Date,
    tx: TransactionToken,
  ): Promise<boolean>;
  abstract hasConversionSource(
    start: Date,
    end: Date,
    tx: TransactionToken,
  ): Promise<boolean>;
}
