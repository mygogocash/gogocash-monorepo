import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import type { QuestBannerKey } from './quest-media.validation';
import {
  QuestMediaWritePort,
  type QuestMediaWriteAttempt,
  type QuestMediaWriteCommandRow,
  type QuestMediaWriteJournalEntry,
} from './quest-media-write.port';
import {
  QuestMediaWriteCommand,
  type QuestMediaWriteCommandDocument,
} from './schemas/quest-media-write-command.schema';

function attemptFilter(attempt: QuestMediaWriteAttempt) {
  return {
    request_key: attempt.requestKey,
    payload_hash: attempt.payloadHash,
    attempt_token: attempt.attemptToken,
  };
}

/** MongoDB command journal for the quest media write (#6403 Part 12b-1). */
@Injectable()
export class MongoQuestMediaWriteAdapter extends QuestMediaWritePort {
  constructor(
    @InjectModel(QuestMediaWriteCommand.name)
    private readonly commandModel: Model<QuestMediaWriteCommandDocument>,
  ) {
    super();
  }

  ensureIndexes(): Promise<void> {
    return this.commandModel.createIndexes();
  }

  async commandByRequestKey(
    requestKey: string,
  ): Promise<QuestMediaWriteCommandRow | null> {
    return (await this.commandModel
      .findOne({ request_key: requestKey })
      .read('primary')
      .lean()) as QuestMediaWriteCommandRow | null;
  }

  async insertCommand(
    row: QuestMediaWriteJournalEntry,
  ): Promise<'inserted' | 'duplicate'> {
    try {
      await this.commandModel.create(row);
      return 'inserted';
    } catch (error) {
      if ((error as { code?: number } | null)?.code === 11000) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async retryFailedCommand(
    failed: QuestMediaWriteAttempt,
    row: QuestMediaWriteJournalEntry,
  ): Promise<'replaced' | 'lost'> {
    const replaced = await this.commandModel.findOneAndUpdate(
      { ...attemptFilter(failed), status: 'failed' },
      { $set: row },
      { returnDocument: 'after' },
    );
    return replaced ? 'replaced' : 'lost';
  }

  async confirmUpload(
    attempt: QuestMediaWriteAttempt,
    role: QuestBannerKey,
    objectKey: string,
    leaseUntil: Date,
  ): Promise<'confirmed' | 'lost'> {
    const confirmed = await this.commandModel.findOneAndUpdate(
      {
        ...attemptFilter(attempt),
        status: 'uploading',
        planned_assets: {
          $elemMatch: {
            role,
            upload_state: 'planned',
            'asset.object_key': objectKey,
          },
        },
      },
      {
        $set: {
          'planned_assets.$.upload_state': 'confirmed',
          lease_expires_at: leaseUntil,
        },
      },
      { returnDocument: 'after' },
    );
    return confirmed ? 'confirmed' : 'lost';
  }

  async beginCommit(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
  ): Promise<'committing' | 'lost'> {
    const committing = await this.commandModel.findOneAndUpdate(
      {
        ...attemptFilter(attempt),
        status: 'uploading',
        'planned_assets.upload_state': { $not: { $eq: 'planned' } },
      },
      { $set: { status: 'committing', lease_expires_at: leaseUntil } },
      { returnDocument: 'after' },
    );
    return committing ? 'committing' : 'lost';
  }

  async beginCompensation(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
    lastError: string,
  ): Promise<void> {
    await this.commandModel.findOneAndUpdate(
      {
        ...attemptFilter(attempt),
        status: { $in: ['uploading', 'committing', 'compensating'] },
      },
      {
        $set: {
          status: 'compensating',
          lease_expires_at: leaseUntil,
          last_error: lastError,
        },
      },
      { returnDocument: 'after' },
    );
  }

  async markFailed(
    attempt: QuestMediaWriteAttempt,
    lastError: string,
  ): Promise<void> {
    await this.commandModel.findOneAndUpdate(
      { ...attemptFilter(attempt), status: 'compensating' },
      {
        $set: { status: 'failed', last_error: lastError },
        $unset: { lease_expires_at: 1 },
      },
      { returnDocument: 'after' },
    );
  }
}

export const QUEST_MEDIA_WRITE_PORT_PROVIDER: Provider = {
  provide: QuestMediaWritePort,
  useClass: MongoQuestMediaWriteAdapter,
};
