import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  QuestOutboxPort,
  type QuestOutboxInsertResult,
  type QuestOutboxWrite,
} from './quest-outbox.port';
import {
  QuestOutbox,
  type QuestOutboxDocument,
} from './schemas/quest-outbox.schema';

/**
 * `QuestOutboxPort` on MongoDB, the `quest_outbox` collection (#6403
 * Part 1). Each method sends the command the caller sent before the move:
 * - `createIfAbsent`: `create(row)`. A duplicate key (11000 or 11001) is
 *   `{ created: false }`. Anything else is rethrown.
 * - `upsertIfAbsent`: `updateOne` on `{ source_type, source_event_id }`
 *   with `{ $setOnInsert: row }` and `{ upsert: true }`. `created` is
 *   `upsertedCount === 1`. A duplicate key raised by a lost race is
 *   `{ created: false }`.
 * - `hasSourceEventOrLegacy`: `findOne` exact, then `findOne` with
 *   `$regex` of the legacy pattern. Both `.select('_id').lean()`.
 * - `findExistingSourceEventIds`: `find` with `$in`,
 *   `.select({ source_event_id: 1, _id: 0 }).lean()`.
 * - `findRetryableIds`: `find({ status: 'retryable' })` sorted by
 *   `available_at` then `createdAt`, limited, `.select('_id')`, not lean.
 * - `requeueRetryable`: `updateMany` on those ids AND `status: 'retryable'`,
 *   `$set` of `available_at`.
 */
@Injectable()
export class MongoQuestOutboxAdapter extends QuestOutboxPort {
  constructor(
    @InjectModel(QuestOutbox.name)
    private readonly outboxModel: Model<QuestOutboxDocument>,
  ) {
    super();
  }

  async createIfAbsent(
    row: QuestOutboxWrite,
  ): Promise<QuestOutboxInsertResult> {
    try {
      await this.outboxModel.create(row);
      return { created: true };
    } catch (error) {
      if (isMongoDuplicateKey(error)) return { created: false };
      throw error;
    }
  }

  async upsertIfAbsent(
    row: QuestOutboxWrite,
  ): Promise<QuestOutboxInsertResult> {
    try {
      const result = await this.outboxModel.updateOne(
        { source_type: row.source_type, source_event_id: row.source_event_id },
        { $setOnInsert: row },
        { upsert: true },
      );
      return { created: result.upsertedCount === 1 };
    } catch (error) {
      if (isMongoDuplicateKey(error)) return { created: false };
      throw error;
    }
  }

  async hasSourceEventOrLegacy(
    sourceType: string,
    sourceEventId: string,
    legacyPattern: string,
  ): Promise<boolean> {
    const exact = await this.outboxModel
      .findOne({
        source_type: sourceType,
        source_event_id: sourceEventId,
      })
      .select('_id')
      .lean();
    if (exact) return true;
    const legacy = await this.outboxModel
      .findOne({
        source_type: sourceType,
        source_event_id: { $regex: legacyPattern },
      })
      .select('_id')
      .lean();
    return legacy != null;
  }

  async findExistingSourceEventIds(
    sourceType: string,
    sourceEventIds: readonly string[],
  ): Promise<string[]> {
    const rows = await this.outboxModel
      .find({
        source_type: sourceType,
        source_event_id: { $in: sourceEventIds },
      })
      .select({ source_event_id: 1, _id: 0 })
      .lean();
    return rows.map((row) => row.source_event_id);
  }

  async findRetryableIds(limit: number): Promise<Types.ObjectId[]> {
    const rows = await this.outboxModel
      .find({ status: 'retryable' })
      .sort({ available_at: 1, createdAt: 1 })
      .limit(limit)
      .select('_id');
    return rows.map((row) => row._id);
  }

  async requeueRetryable(ids: readonly Types.ObjectId[]): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.outboxModel.updateMany(
      { _id: { $in: ids }, status: 'retryable' },
      { $set: { available_at: new Date() } },
    );
    return result.modifiedCount;
  }
}

/** The QuestOutbox port, on MongoDB, for a module's providers. */
export const QUEST_OUTBOX_PORT_PROVIDER: Provider = {
  provide: QuestOutboxPort,
  useClass: MongoQuestOutboxAdapter,
};
