import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { Quest } from 'src/point/schemas/quest.schema';

import { SHARE_QUEST_FIELDS } from './share-card';
import { SharePort, type ShareQuestRow } from './share.port';

const SHARE_QUEST_SELECT = SHARE_QUEST_FIELDS.join(' ');

/**
 * `SharePort` on MongoDB (#6397 Part 1). The quest read is the one
 * ShareService sent before the move: a published row, the named select,
 * lean. A draft and a missing id are null. A store error is rethrown.
 */
@Injectable()
export class MongoShareAdapter extends SharePort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
  ) {
    super();
  }

  async findPublishedQuest(questId: string): Promise<ShareQuestRow | null> {
    const row = await this.questModel
      .findOne({ _id: questId, publication_status: { $ne: 'draft' } })
      .select(SHARE_QUEST_SELECT)
      .lean();
    return (row as ShareQuestRow | null) ?? null;
  }
}

/** The share port, on MongoDB, for the share module's providers. */
export const SHARE_PORT_PROVIDER: Provider = {
  provide: SharePort,
  useClass: MongoShareAdapter,
};
