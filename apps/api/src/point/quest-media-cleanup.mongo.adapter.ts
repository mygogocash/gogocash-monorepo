import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  QuestMediaCleanupPort,
  type QuestMediaCleanupRow,
  type QuestMediaCleanupTombstone,
} from './quest-media-cleanup.port';
import { questMediaLiveReferenceClauses } from './quest-media.validation';
import { Quest } from './schemas/quest.schema';
import {
  QuestMediaCleanup,
  type QuestMediaCleanupDocument,
} from './schemas/quest-media-cleanup.schema';
import {
  QuestMediaWriteCommand,
  type QuestMediaWriteCommandDocument,
} from './schemas/quest-media-write-command.schema';

/**
 * A hydrated claim leaves as its plain object, with the schema's casts kept.
 * A row that is plain already (a unit spec's stand-in) stays as it is.
 */
function asPlainRow(claimed: object): QuestMediaCleanupRow {
  const document = claimed as { toObject?: () => unknown };
  return (
    document.toObject ? document.toObject() : claimed
  ) as QuestMediaCleanupRow;
}

/**
 * `QuestMediaCleanupPort` on MongoDB (#6403 Part 12a). Each method sends the
 * query `QuestMediaCleanupService` sent before the move, call for call: the
 * same filters, updates, options, sort, limit, `read('primary')` and lean or
 * hydrated read. The claim was a hydrated read and answers `toObject()`.
 * A store error is rethrown as it came.
 */
@Injectable()
export class MongoQuestMediaCleanupAdapter extends QuestMediaCleanupPort {
  constructor(
    @InjectModel(QuestMediaCleanup.name)
    private readonly cleanupModel: Model<QuestMediaCleanupDocument>,
    @InjectModel(QuestMediaWriteCommand.name)
    private readonly commandModel: Model<QuestMediaWriteCommandDocument>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
  ) {
    super();
  }

  // Not async: a synchronous throw and the promise's timing stay as the
  // service saw them before the move.
  ensureIndexes(): Promise<void> {
    return this.cleanupModel.createIndexes();
  }

  async recordTombstone(tombstone: QuestMediaCleanupTombstone): Promise<void> {
    await this.cleanupModel.updateOne(
      {
        cleanup_key: tombstone.cleanupKey,
        'asset.object_key': tombstone.asset.object_key,
      },
      {
        $setOnInsert: {
          quest_id: tombstone.questId,
          cleanup_key: tombstone.cleanupKey,
          payload_hash: tombstone.payloadHash,
          replacement_revision: tombstone.replacementRevision,
          reason: tombstone.reason,
          asset: tombstone.asset,
          status: 'pending',
          attempts: 0,
        },
      },
      { upsert: true },
    );
  }

  async hasPendingTombstones(cleanupKey: string): Promise<boolean> {
    return (
      (await this.cleanupModel.countDocuments({
        cleanup_key: cleanupKey,
        status: 'pending',
      })) > 0
    );
  }

  async pendingTombstones(
    cleanupKey: string,
    afterId: Types.ObjectId | undefined,
    limit: number,
  ): Promise<QuestMediaCleanupRow[]> {
    const filter: Record<string, unknown> = {
      cleanup_key: cleanupKey,
      status: 'pending',
    };
    if (afterId) filter._id = { $gt: afterId };
    return (await this.cleanupModel
      .find(filter)
      .sort({ _id: 1 })
      .limit(limit)
      .read('primary')
      .lean()) as QuestMediaCleanupRow[];
  }

  async claimTombstone(
    id: Types.ObjectId,
    workerToken: string,
    now: Date,
    leaseUntil: Date,
  ): Promise<QuestMediaCleanupRow | null> {
    const claimed = await this.cleanupModel.findOneAndUpdate(
      {
        _id: id,
        status: 'pending',
        $and: [
          {
            $or: [
              { lease_expires_at: { $lte: now } },
              { lease_expires_at: { $exists: false } },
            ],
          },
          {
            $or: [
              { delete_confirm_after: { $lte: now } },
              { delete_confirm_after: { $exists: false } },
            ],
          },
        ],
      },
      {
        $set: {
          worker_token: workerToken,
          lease_expires_at: leaseUntil,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' },
    );
    return claimed ? asPlainRow(claimed) : null;
  }

  async ownerCommandHolds(
    asset: Parameters<QuestMediaCleanupPort['ownerCommandHolds']>[0],
  ): Promise<boolean> {
    const sourceCommand = await this.commandModel
      .findOne({
        request_key: asset.owner_key,
        attempt_token: asset.owner_attempt_token,
        planned_assets: {
          $elemMatch: {
            'asset.object_key': asset.object_key,
            'asset.url': asset.url,
          },
        },
      })
      .read('primary')
      .lean();
    return Boolean(sourceCommand);
  }

  async questStillReferences(url: string): Promise<boolean> {
    const currentReference = await this.questModel
      .findOne({
        // Derived from the slot registry, never hand-written. A slot missing
        // from this guard makes the worker delete an R2 object a live quest
        // still references — silent data loss. Covered by
        // quest-media-slots.contract-parity.spec.ts.
        $or: questMediaLiveReferenceClauses(url),
      })
      .read('primary')
      .lean();
    return Boolean(currentReference);
  }

  async markFirstDeleteDone(
    id: Types.ObjectId,
    workerToken: string,
    doneAt: Date,
    confirmAfter: Date,
  ): Promise<void> {
    await this.cleanupModel.updateOne(
      { _id: id, status: 'pending', worker_token: workerToken },
      {
        $set: {
          initial_delete_completed_at: doneAt,
          delete_confirm_after: confirmAfter,
        },
        $unset: {
          worker_token: 1,
          lease_expires_at: 1,
          last_error: 1,
        },
      },
    );
  }

  async markTombstoneDeleted(
    id: Types.ObjectId,
    workerToken: string,
    deletedAt: Date,
  ): Promise<void> {
    await this.cleanupModel.updateOne(
      { _id: id, status: 'pending', worker_token: workerToken },
      {
        $set: { status: 'deleted', deleted_at: deletedAt },
        $unset: { worker_token: 1, lease_expires_at: 1, last_error: 1 },
      },
    );
  }

  async releaseTombstone(
    id: Types.ObjectId,
    workerToken: string,
    lastError: string,
  ): Promise<void> {
    await this.cleanupModel.updateOne(
      { _id: id, status: 'pending', worker_token: workerToken },
      {
        $set: { last_error: lastError },
        $unset: { worker_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async dueTombstones(limit: number): Promise<QuestMediaCleanupRow[]> {
    return (await this.cleanupModel
      .find({
        status: 'pending',
        $and: [
          {
            $or: [
              { lease_expires_at: { $lte: new Date() } },
              { lease_expires_at: { $exists: false } },
            ],
          },
          {
            $or: [
              { delete_confirm_after: { $lte: new Date() } },
              { delete_confirm_after: { $exists: false } },
            ],
          },
        ],
      })
      .sort({ _id: 1 })
      .limit(limit)
      .read('primary')
      .lean()) as QuestMediaCleanupRow[];
  }
}

import { QuestMediaCleanupPostgresAdapter } from './quest-media-cleanup.postgres.adapter';

export const QUEST_MEDIA_CLEANUP_PORT_PROVIDER: Provider = {
  provide: QuestMediaCleanupPort,
  useFactory: (
    pool: Pool | null | undefined,
    cleanupModel: Model<QuestMediaCleanupDocument> | undefined,
    commandModel: Model<QuestMediaWriteCommandDocument> | undefined,
    questModel: Model<Quest> | undefined,
  ): QuestMediaCleanupPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new QuestMediaCleanupPostgresAdapter(pool);
    }
    if (!cleanupModel || !commandModel || !questModel) {
      throw new Error(
        'MongoQuestMediaCleanupAdapter requires QuestMediaCleanup, QuestMediaWriteCommand, and Quest models when DATA_STORE is mongo.',
      );
    }
    return new MongoQuestMediaCleanupAdapter(
      cleanupModel,
      commandModel,
      questModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(QuestMediaCleanup.name), optional: true },
    { token: getModelToken(QuestMediaWriteCommand.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
  ],
};
