import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoEq } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import type { QuestMediaCleanupRow } from './quest-media-cleanup.port';
import {
  QuestMediaQaPort,
  type QuestMediaQaCommandFence,
  type QuestMediaQaCommandRow,
  type QuestMediaQaIntents,
  type QuestMediaQaQuest,
  type QuestMediaQaQuestRow,
} from './quest-media-qa.port';
import { Quest } from './schemas/quest.schema';
import {
  QuestMediaCleanup,
  type QuestMediaCleanupDocument,
} from './schemas/quest-media-cleanup.schema';
import {
  QuestMediaWriteCommand,
  type QuestMediaWriteCommandDocument,
} from './schemas/quest-media-write-command.schema';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The marker-owned QA quest's filter, in the key order sent before the move. */
function qaQuestFilter(quest: QuestMediaQaQuest) {
  return {
    _id: mongoEq(quest.questId),
    qa_marker: mongoEq(quest.qaMarker),
    media_command_key: mongoEq(quest.requestKey),
    media_attempt_token: quest.attemptToken,
    campaign_revision: quest.revision,
  };
}

/** The committed QA commands' filter, in the key order sent before the move. */
function intentFilter(intents: QuestMediaQaIntents) {
  return {
    quest_id: mongoEq(intents.questId),
    status: 'committed' as const,
    qa_marker: mongoEq(intents.qaMarker),
    qa_cleanup_nonce_hash: intents.nonceHash,
  };
}

/**
 * `QuestMediaQaPort` on MongoDB (#6403 Part 12c). Each method sends the query
 * `QuestMediaQaService` sent before the move, call for call: the same
 * filters (the `mongoEq` wrappers where they were), updates, options and
 * `read('primary')` and lean reads; the counts send no read preference, as
 * before. A store error is rethrown as it came.
 */
@Injectable()
export class MongoQuestMediaQaAdapter extends QuestMediaQaPort {
  constructor(
    @InjectModel(QuestMediaWriteCommand.name)
    private readonly commandModel: Model<QuestMediaWriteCommandDocument>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
    @InjectModel(QuestMediaCleanup.name)
    private readonly cleanupModel: Model<QuestMediaCleanupDocument>,
  ) {
    super();
  }

  async commandByRequestKey(
    requestKey: string,
  ): Promise<QuestMediaQaCommandRow | null> {
    return (await this.commandModel
      .findOne({ request_key: requestKey })
      .read('primary')
      .lean()) as QuestMediaQaCommandRow | null;
  }

  async questOfCommand(
    questId: Types.ObjectId,
    requestKey: string,
    attemptToken: string,
  ): Promise<QuestMediaQaQuestRow | null> {
    return (await this.questModel
      .findOne({
        _id: questId,
        media_command_key: requestKey,
        media_attempt_token: attemptToken,
      })
      .read('primary')
      .lean()) as QuestMediaQaQuestRow | null;
  }

  async pendingCleanupOfRequest(requestKey: string): Promise<number> {
    return this.cleanupModel.countDocuments({
      $or: [
        { cleanup_key: requestKey },
        {
          cleanup_key: {
            $regex: `^qa-cleanup:${escapeRegex(requestKey)}:`,
          },
        },
      ],
      status: 'pending',
    });
  }

  async qaTombstones(
    cleanupKey: string,
    questId: Types.ObjectId,
    revision: number,
  ): Promise<QuestMediaCleanupRow[]> {
    return (await this.cleanupModel
      .find({
        cleanup_key: cleanupKey,
        quest_id: questId,
        replacement_revision: revision,
        reason: 'qa-acceptance',
      })
      .read('primary')
      .lean()) as QuestMediaCleanupRow[];
  }

  async committedQaCommand(
    requestKey: string,
    questId: Types.ObjectId,
    qaMarker: string,
  ): Promise<QuestMediaQaCommandRow | null> {
    return (await this.commandModel
      .findOne({
        request_key: mongoEq(requestKey),
        quest_id: mongoEq(questId),
        status: 'committed',
        qa_marker: mongoEq(qaMarker),
      })
      .read('primary')
      .lean()) as QuestMediaQaCommandRow | null;
  }

  async qaQuest(
    quest: QuestMediaQaQuest,
  ): Promise<QuestMediaQaQuestRow | null> {
    return (await this.questModel
      .findOne(qaQuestFilter(quest))
      .read('primary')
      .lean()) as QuestMediaQaQuestRow | null;
  }

  async deleteQaQuest(quest: QuestMediaQaQuest): Promise<'deleted' | 'stale'> {
    const deleted = await this.questModel.findOneAndDelete(
      qaQuestFilter(quest),
    );
    return deleted ? 'deleted' : 'stale';
  }

  async deletedTombstoneCount(cleanupKey: string): Promise<number> {
    return this.cleanupModel.countDocuments({
      cleanup_key: cleanupKey,
      status: 'deleted',
    });
  }

  async markQaObjectsDeleted(
    fence: QuestMediaQaCommandFence,
    at: Date,
  ): Promise<'marked' | 'lost'> {
    const marked = await this.commandModel.findOneAndUpdate(
      {
        request_key: mongoEq(fence.requestKey),
        quest_id: mongoEq(fence.questId),
        attempt_token: fence.attemptToken,
        status: 'committed',
        qa_marker: mongoEq(fence.qaMarker),
        qa_cleanup_nonce_hash: fence.nonceHash,
      },
      { $set: { qa_cleanup_objects_deleted_at: at } },
      { returnDocument: 'after' },
    );
    return marked ? 'marked' : 'lost';
  }

  async pendingTombstonesOfQuest(questId: Types.ObjectId): Promise<number> {
    return this.cleanupModel.countDocuments({
      quest_id: mongoEq(questId),
      status: 'pending',
    });
  }

  async deleteTombstonesOfQuest(questId: Types.ObjectId): Promise<number> {
    const deleted = await this.cleanupModel.deleteMany({
      quest_id: mongoEq(questId),
    });
    return deleted.deletedCount;
  }

  async tombstonesOfQuest(questId: Types.ObjectId): Promise<number> {
    return this.cleanupModel.countDocuments({
      quest_id: mongoEq(questId),
    });
  }

  async deleteQaCommands(intents: QuestMediaQaIntents): Promise<number> {
    const deleted = await this.commandModel.deleteMany(intentFilter(intents));
    return deleted.deletedCount;
  }

  async qaCommandCount(intents: QuestMediaQaIntents): Promise<number> {
    return this.commandModel.countDocuments(intentFilter(intents));
  }
}

import { QuestMediaQaPostgresAdapter } from './quest-media-qa.postgres.adapter';

export const QUEST_MEDIA_QA_PORT_PROVIDER: Provider = {
  provide: QuestMediaQaPort,
  useFactory: (
    pool: Pool | null | undefined,
    commandModel: Model<QuestMediaWriteCommandDocument> | undefined,
    questModel: Model<Quest> | undefined,
    cleanupModel: Model<QuestMediaCleanupDocument> | undefined,
  ): QuestMediaQaPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new QuestMediaQaPostgresAdapter(pool);
    }
    if (!commandModel || !questModel || !cleanupModel) {
      throw new Error(
        'MongoQuestMediaQaAdapter requires QuestMediaWriteCommand, Quest, and QuestMediaCleanup models when DATA_STORE is mongo.',
      );
    }
    return new MongoQuestMediaQaAdapter(commandModel, questModel, cleanupModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(QuestMediaWriteCommand.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(QuestMediaCleanup.name), optional: true },
  ],
};
