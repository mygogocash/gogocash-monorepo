import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import { MongoAdDoubleLedgerAdapter } from 'src/ads/ad-double-ledger.mongo.adapter';
import { reverseQuestTaskAdDoubleIfAwardReversed } from 'src/ads/ad-double-reversal';
import {
  duplicateIn,
  isMongoDuplicateKey,
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Point } from 'src/point/schemas/point.schema';

import {
  QUEST_OUTBOX_DRAIN_TRANSACTION_PORT,
  QuestOutboxDrainPort,
  type AdDoubleReversal,
  type IngestionRetryableInsert,
  type QuestEventIngestionState,
  type QuestOutboxDrainRow,
} from './quest-outbox-drain.port';
import { QuestEventIngestion } from './schemas/quest-event-ingestion.schema';
import { QuestOutbox } from './schemas/quest-outbox.schema';

const SETTLED = ['completed', 'ignored', 'quarantined'];

/**
 * The row as a plain object. `minimize: false` keeps an empty object inside
 * the Mixed `payload`, which the hydrated document the drain used to hand
 * the award still had.
 */
function plainRow(doc: unknown): QuestOutboxDrainRow {
  const value = doc as { toObject?: (options: object) => unknown };
  return (
    typeof value.toObject === 'function'
      ? value.toObject({ minimize: false })
      : doc
  ) as QuestOutboxDrainRow;
}

/**
 * `QuestOutboxDrainPort` on MongoDB (#6403 Part 3c-1). Each method is one of
 * the calls `QuestOutboxConsumerService` made on its models, with the same
 * filter, update and options.
 */
@Injectable()
export class MongoQuestOutboxDrainAdapter extends QuestOutboxDrainPort {
  constructor(
    @InjectModel(QuestOutbox.name)
    private readonly outbox: Model<QuestOutbox>,
    @InjectModel(QuestEventIngestion.name)
    private readonly ingestions: Model<QuestEventIngestion>,
    @InjectModel(Point.name) private readonly points: Model<Point>,
  ) {
    super();
  }

  async claimNext(
    leaseToken: string,
    now: Date,
    leaseExpiresAt: Date,
  ): Promise<QuestOutboxDrainRow | null> {
    const leased = await this.outbox.findOneAndUpdate(
      {
        $or: [
          {
            status: 'pending',
            $or: [
              { available_at: { $lte: now } },
              { available_at: { $exists: false } },
            ],
          },
          {
            status: 'retryable',
            $or: [
              { available_at: { $lte: now } },
              { available_at: { $exists: false } },
            ],
          },
          { status: 'leased', lease_expires_at: { $lte: now } },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: leaseToken,
          lease_expires_at: leaseExpiresAt,
        },
        $inc: { attempts: 1 },
        $unset: { last_error: 1 },
      },
      { returnDocument: 'after', sort: { createdAt: 1 } },
    );
    return leased ? plainRow(leased) : null;
  }

  async findOwned(
    id: Types.ObjectId,
    leaseToken: string,
    tx: TransactionToken,
  ): Promise<QuestOutboxDrainRow | null> {
    const session = mongoSessionOf(tx);
    const owned = await this.outbox.findOne(
      { _id: id, status: 'leased', lease_token: leaseToken },
      null,
      { session },
    );
    return owned ? plainRow(owned) : null;
  }

  async complete(
    id: Types.ObjectId,
    leaseToken: string,
    completedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    try {
      const completed = await this.outbox.updateOne(
        { _id: id, status: 'leased', lease_token: leaseToken },
        {
          $set: { status: 'completed', completed_at: completedAt },
          $unset: {
            lease_token: 1,
            lease_expires_at: 1,
            last_error: 1,
          },
        },
        { session },
      );
      return completed.matchedCount === 1;
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async release(
    id: Types.ObjectId,
    leaseToken: string,
    retryAt: Date,
    lastError: string,
  ): Promise<void> {
    await this.outbox.updateOne(
      { _id: id, status: 'leased', lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          available_at: retryAt,
          last_error: lastError,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async findIngestion(
    sourceType: string,
    sourceEventId: string,
  ): Promise<QuestEventIngestionState | null> {
    const existing = await this.ingestions.findOne({
      source_type: sourceType,
      source_event_id: sourceEventId,
    });
    return existing ? { _id: existing._id, status: existing.status } : null;
  }

  async markIngestionRetryableById(
    id: Types.ObjectId,
    errorCode: string,
  ): Promise<void> {
    await this.ingestions.updateOne(
      { _id: id, status: { $nin: SETTLED } },
      { $set: { status: 'retryable', error_code: errorCode } },
    );
  }

  async insertIngestionRetryableIfAbsent(
    sourceType: string,
    sourceEventId: string,
    errorCode: string,
  ): Promise<IngestionRetryableInsert> {
    try {
      await this.ingestions.updateOne(
        { source_type: sourceType, source_event_id: sourceEventId },
        {
          $setOnInsert: {
            source_type: sourceType,
            source_event_id: sourceEventId,
            status: 'retryable',
            error_code: errorCode,
          },
        },
        { upsert: true },
      );
      return 'applied';
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      return 'duplicate';
    }
  }

  async markIngestionRetryableByKey(
    sourceType: string,
    sourceEventId: string,
    errorCode: string,
  ): Promise<void> {
    await this.ingestions.updateOne(
      {
        source_type: sourceType,
        source_event_id: sourceEventId,
        status: { $nin: SETTLED },
      },
      { $set: { status: 'retryable', error_code: errorCode } },
    );
  }

  reverseAdDoubleIfAwardReversed(
    member: Types.ObjectId,
    identity: string,
  ): Promise<AdDoubleReversal> {
    return reverseQuestTaskAdDoubleIfAwardReversed({
      ledger: new MongoAdDoubleLedgerAdapter(this.points as never),
      member,
      identity,
    });
  }
}

export const QUEST_OUTBOX_DRAIN_PORT_PROVIDER: Provider = {
  provide: QuestOutboxDrainPort,
  useClass: MongoQuestOutboxDrainAdapter,
};

// The award inside the drain's transaction still writes on MongoDB through
// its native session, so the drain keeps a MongoDB transaction.
export const QUEST_OUTBOX_DRAIN_TRANSACTION_PORT_PROVIDER: Provider = {
  provide: QUEST_OUTBOX_DRAIN_TRANSACTION_PORT,
  useClass: MongoTransactionAdapter,
};
