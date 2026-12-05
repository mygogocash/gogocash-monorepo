import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  QuestAutoClosePort,
  type QuestAutoCloseCandidateRow,
} from './quest-auto-close.port';
import { Quest } from './schemas/quest.schema';

@Injectable()
export class MongoQuestAutoCloseAdapter extends QuestAutoClosePort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
  ) {
    super();
  }

  async questsNotClosed(): Promise<QuestAutoCloseCandidateRow[]> {
    return (await this.questModel
      .find(
        { status: { $ne: 'close' } },
        {
          _id: 1,
          status: 1,
          start_date: 1,
          end_date: 1,
          campaign_revision: 1,
        },
      )
      .lean()) as unknown as QuestAutoCloseCandidateRow[];
  }
}

export const QUEST_AUTO_CLOSE_PORT_PROVIDER: Provider = {
  provide: QuestAutoClosePort,
  useClass: MongoQuestAutoCloseAdapter,
};
