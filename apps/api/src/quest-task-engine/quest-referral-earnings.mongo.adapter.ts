import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Quest } from 'src/point/schemas/quest.schema';
import { User } from 'src/user/schemas/user.schema';

import type { ReferralEarningsRow } from './quest-referral-earnings';
import {
  QuestReferralEarningsPort,
  type QuestReferralEarningsQuest,
  type QuestReferralEarningsUsername,
} from './quest-referral-earnings.port';
import { PostgresQuestReferralEarningsAdapter } from './quest-referral-earnings.postgres.adapter';
import { QuestTaskProgress } from './schemas/quest-task-progress.schema';

@Injectable()
export class MongoQuestReferralEarningsAdapter extends QuestReferralEarningsPort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(QuestTaskProgress.name)
    private readonly progressModel: Model<QuestTaskProgress>,
  ) {
    super();
  }

  async questWithTaskOffers(
    questId: Types.ObjectId,
  ): Promise<QuestReferralEarningsQuest | null> {
    return (await this.questModel
      .findById(questId)
      .populate({ path: 'tasks.offer', select: 'countries_iso countries' })
      .lean()) as unknown as QuestReferralEarningsQuest | null;
  }

  async friendReferralRows(
    questId: Types.ObjectId,
    limit: number,
  ): Promise<ReferralEarningsRow[]> {
    return (await this.progressModel
      .find(
        { quest_id: questId, task_type: 'friend_referral' },
        {
          beneficiary_user_id: 1,
          referee_user_id: 1,
          progress_scope_key: 1,
          active_award: 1,
          award_epoch: 1,
          cap_reason: 1,
          active_awarded_points: 1,
        },
      )
      .limit(limit)
      .lean()) as unknown as ReferralEarningsRow[];
  }

  async usernames(
    userIds: Types.ObjectId[],
  ): Promise<QuestReferralEarningsUsername[]> {
    return (await this.userModel
      .find({ _id: { $in: userIds } }, { username: 1 })
      .lean()) as unknown as QuestReferralEarningsUsername[];
  }

  async countAwaitingPhone(from: Date, to: Date): Promise<number> {
    return this.userModel.countDocuments({
      referred_by: { $exists: true, $nin: [null, ''] },
      createdAt: { $gte: from, $lte: to },
      verified_phone_e164: { $exists: false },
    });
  }
}

export const QUEST_REFERRAL_EARNINGS_PORT_PROVIDER: FactoryProvider = {
  provide: QuestReferralEarningsPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(QuestTaskProgress.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    questModel?: Model<Quest>,
    userModel?: Model<User>,
    progressModel?: Model<QuestTaskProgress>,
  ): QuestReferralEarningsPort => {
    if (resolveDataStoreConfig().store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresQuestReferralEarningsAdapter(pool);
    }
    if (!questModel || !userModel || !progressModel) {
      throw new Error(
        'Quest, User, and QuestTaskProgress Mongoose models are required when DATA_STORE=mongo',
      );
    }
    return new MongoQuestReferralEarningsAdapter(
      questModel,
      userModel,
      progressModel,
    );
  },
};
