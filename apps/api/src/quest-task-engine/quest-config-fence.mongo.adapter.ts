import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';

import {
  QUEST_CONFIG_TRANSACTION_PORT,
  QuestConfigFencePort,
  type QuestConfigWindow,
  type QuestFreezeCandidate,
  type SourceConfigFenceRecord,
} from './quest-config-fence.port';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';
import { QuestAccountTransition } from './schemas/quest-account-transition.schema';
import { QuestConversionTransition } from './schemas/quest-conversion-transition.schema';
import { QuestSourceConfigFence } from './schemas/quest-source-config-fence.schema';
import { QuestTaskProgress } from './schemas/quest-task-progress.schema';

@Injectable()
export class MongoQuestConfigFenceAdapter extends QuestConfigFencePort {
  constructor(
    @InjectModel(Quest.name) private readonly quests: Model<Quest>,
    @InjectModel(QuestSourceConfigFence.name)
    private readonly fences: Model<QuestSourceConfigFence>,
    @InjectModel(QuestTaskProgress.name)
    private readonly progress: Model<QuestTaskProgress>,
    @InjectModel(Point.name) private readonly points: Model<Point>,
    @InjectModel(QuestAccountTransition.name)
    private readonly accountTransitions: Model<QuestAccountTransition>,
    @InjectModel(QuestConversionTransition.name)
    private readonly conversionTransitions: Model<QuestConversionTransition>,
  ) {
    super();
  }

  async readSourceFence(
    tx: TransactionToken,
  ): Promise<SourceConfigFenceRecord | null> {
    const session = mongoSessionOf(tx);
    return this.fences
      .findOne({
        _id: QUEST_TASK_V2_CANONICAL_FENCE_ID,
        fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID,
      })
      .session(session)
      .lean();
  }

  async advanceSourceFence(
    revision: number,
    tx: TransactionToken,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    const touched = await this.fences.updateOne(
      {
        _id: QUEST_TASK_V2_CANONICAL_FENCE_ID,
        fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID,
        revision,
      },
      { $inc: { revision: 1 } },
      { upsert: false, session },
    );
    return touched.matchedCount === 1 && touched.modifiedCount === 1;
  }

  async findFreezeCandidates(
    qualifyingAt: Date,
    tx: TransactionToken,
  ): Promise<QuestFreezeCandidate[]> {
    const session = mongoSessionOf(tx);
    const quests = await this.quests.find(
      {
        reward_model: 'task_v2',
        publication_status: { $ne: 'draft' },
        start_date: { $lte: qualifyingAt },
        end_date: { $gte: qualifyingAt },
      },
      '_id config_revision task_v2_state_frozen_at',
      { session },
    );
    return quests.map(({ _id, config_revision, task_v2_state_frozen_at }) => ({
      _id,
      config_revision,
      task_v2_state_frozen_at,
    }));
  }

  async freezeQuest(
    questId: Types.ObjectId,
    revision: number,
    qualifyingAt: Date,
    frozenAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    const result = await this.quests.updateOne(
      {
        _id: questId,
        reward_model: 'task_v2',
        publication_status: { $ne: 'draft' },
        config_revision: revision,
        start_date: { $lte: qualifyingAt },
        end_date: { $gte: qualifyingAt },
        $or: [
          { task_v2_state_frozen_at: { $exists: false } },
          { task_v2_state_frozen_at: null },
        ],
      },
      {
        $set: {
          task_v2_state_frozen_at: frozenAt,
          task_v2_state_frozen_revision: revision,
          task_v2_state_frozen_reason: 'outbox',
        },
      },
      { session },
    );
    return result.matchedCount === 1;
  }

  async readConfigWindow(
    questId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<QuestConfigWindow | null> {
    const session = mongoSessionOf(tx);
    const quest = await this.quests.findById(questId, null, { session });
    if (!quest) return null;
    const {
      start_date,
      end_date,
      task_v2_state_frozen_at,
      task_v2_state_frozen_reason,
    } = quest;
    return {
      start_date,
      end_date,
      task_v2_state_frozen_at,
      task_v2_state_frozen_reason,
    };
  }

  async hasProgress(
    questId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    return Boolean(
      await this.progress.findOne({ quest_id: questId }, '_id', { session }),
    );
  }

  async hasAward(questId: string, tx: TransactionToken): Promise<boolean> {
    const session = mongoSessionOf(tx);
    return Boolean(
      await this.points.findOne(
        { idempotency_key: new RegExp(`^quest:${questId}:task:`) },
        '_id',
        { session },
      ),
    );
  }

  async hasAccountSource(
    start: Date,
    end: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    return Boolean(
      await this.accountTransitions.findOne(
        { occurred_at: { $gte: start, $lte: end } },
        '_id',
        { session },
      ),
    );
  }

  async hasConversionSource(
    start: Date,
    end: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    return Boolean(
      await this.conversionTransitions.findOne(
        {
          quarantined: { $ne: true },
          'current.datetime_conversion': { $gte: start, $lte: end },
        },
        '_id',
        { session },
      ),
    );
  }
}

export const QUEST_CONFIG_FENCE_PORT_PROVIDER: Provider = {
  provide: QuestConfigFencePort,
  useClass: MongoQuestConfigFenceAdapter,
};

// The config mutation callback still writes on MongoDB through its native session.
export const QUEST_CONFIG_TRANSACTION_PORT_PROVIDER: Provider = {
  provide: QUEST_CONFIG_TRANSACTION_PORT,
  useClass: MongoTransactionAdapter,
};
