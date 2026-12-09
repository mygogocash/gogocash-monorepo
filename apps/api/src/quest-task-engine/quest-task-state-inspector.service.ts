import { Inject, Injectable } from '@nestjs/common';
import { isValidObjectId, Types, type ClientSession } from 'mongoose';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isMongoTransactionToken,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import type {
  QuestTaskCandidateWindow,
  QuestTaskStateInspection,
  QuestTaskStateInspector,
} from 'src/point/quest-task.contract';

import {
  QUEST_CONFIG_TRANSACTION_PORT,
  QuestConfigFencePort,
} from './quest-config-fence.port';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QuestTaskTransactionService } from './quest-task-transaction.service';

@Injectable()
export class QuestTaskStateInspectorService implements QuestTaskStateInspector {
  constructor(
    @Inject(QUEST_CONFIG_TRANSACTION_PORT)
    private readonly transaction: TransactionPort,
    private readonly fencePort: QuestConfigFencePort,
    private readonly transactions: QuestTaskTransactionService,
    private readonly revisionFence: QuestRevisionFenceService,
  ) {}

  async withTaskConfigEditFence<T>(
    questId: string,
    operation: (
      state: QuestTaskStateInspection,
      session: ClientSession,
    ) => Promise<T>,
    candidateWindow?: QuestTaskCandidateWindow,
  ): Promise<T> {
    // This is deliberately before the callback. A disabled feature or a
    // standalone Mongo must never persist a task-v2 configuration that its
    // source writers cannot execute transactionally.
    await this.transactions.assertEnabledAndReady();
    if (!isValidObjectId(questId)) {
      throw new Error(`Invalid quest task-state id: ${questId}`);
    }

    const id = new Types.ObjectId(questId);
    let operationError: unknown;
    try {
      return await this.transaction.run(async (tx) => {
        operationError = undefined;
        // Source transactions write this same singleton row. MongoDB therefore
        // serializes source commits and config inspection/CAS without freezing
        // unrelated future quests.
        await this.revisionFence.touchSourceConfigFenceInSession(tx);
        const quest = await this.fencePort.readConfigWindow(id, tx);
        if (!quest) throw new Error(`Quest ${questId} disappeared.`);
        const start = new Date(candidateWindow?.start_at ?? quest.start_date);
        const end = new Date(candidateWindow?.end_at ?? quest.end_date);
        if (
          Number.isNaN(start.getTime()) ||
          Number.isNaN(end.getTime()) ||
          start > end
        ) {
          throw new Error('Quest task-v2 candidate window is invalid.');
        }
        const [hasProgress, hasAward, accountSource, conversionSource] =
          await Promise.all([
            this.fencePort.hasProgress(id, tx),
            this.fencePort.hasAward(questId, tx),
            this.fencePort.hasAccountSource(start, end, tx),
            this.fencePort.hasConversionSource(start, end, tx),
          ]);
        const state: QuestTaskStateInspection = {
          has_outbox: Boolean(
            (quest.task_v2_state_frozen_at &&
              quest.task_v2_state_frozen_reason === 'outbox') ||
            accountSource ||
            conversionSource,
          ),
          has_progress: hasProgress,
          has_award: hasAward,
        };
        try {
          const session = isMongoTransactionToken(tx)
            ? mongoSessionOf(tx)
            : (tx as unknown as ClientSession);
          return await operation(state, session);
        } catch (error) {
          operationError = error;
          throw error;
        }
      });
    } catch (error) {
      // Native-session callers receive the same error the edit raised, after
      // the transaction runner has finished rolling back.
      if (
        error instanceof DuplicateKeyError &&
        operationError !== undefined &&
        error.cause === operationError
      ) {
        throw operationError;
      }
      throw error;
    }
  }
}
