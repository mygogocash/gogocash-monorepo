import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import {
  PushOutboxPort,
  type PushOutboxInsert,
  type PushOutboxRow,
} from './push-outbox.port';
import {
  PushOutbox,
  type PushOutboxDocument,
} from './schemas/push-outbox.schema';

/**
 * `PushOutboxPort` on MongoDB, the `push_outbox` collection. The queries are
 * the ones the dispatcher and the consumer ran themselves before the move.
 */
@Injectable()
export class MongoPushOutboxAdapter extends PushOutboxPort {
  constructor(
    @InjectModel(PushOutbox.name)
    private readonly outboxModel: Model<PushOutboxDocument>,
  ) {
    super();
  }

  async insertRetry(row: PushOutboxInsert): Promise<'inserted' | 'duplicate'> {
    try {
      await this.outboxModel.create(row);
      return 'inserted';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async claimNext(
    token: string,
    now: Date,
    leaseMs: number,
  ): Promise<PushOutboxRow | null> {
    const leased = await this.outboxModel.findOneAndUpdate(
      {
        $or: [
          { status: 'retryable', available_at: { $lte: now } },
          // A row whose lease expired: the previous drain died mid-flight. Safe
          // to re-lease, because the worst case is one duplicate push to one
          // device and the alternative is a permanently stuck row.
          { status: 'leased', lease_expires_at: { $lte: now } },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: token,
          lease_expires_at: new Date(now.getTime() + leaseMs),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { available_at: 1 } },
    );
    return leased ? (leased.toObject() as PushOutboxRow) : null;
  }

  async retryLater(
    id: Types.ObjectId,
    token: string,
    availableAt: Date,
    errorClass?: string,
  ): Promise<void> {
    await this.outboxModel.updateOne(
      { _id: id, lease_token: token },
      {
        $set: {
          status: 'retryable',
          available_at: availableAt,
          ...(errorClass ? { error_class: errorClass } : {}),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async settle(
    id: Types.ObjectId,
    token: string,
    status: 'completed' | 'quarantined',
    completedAt: Date,
    errorClass?: string,
  ): Promise<void> {
    await this.outboxModel.updateOne(
      { _id: id, lease_token: token },
      {
        $set: {
          status,
          completed_at: completedAt,
          ...(errorClass ? { error_class: errorClass } : {}),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async completeForDevices(
    deviceIds: readonly Types.ObjectId[],
    completedAt: Date,
  ): Promise<void> {
    await this.outboxModel.updateMany(
      {
        device_id: { $in: deviceIds },
        status: { $in: ['retryable', 'leased'] },
      },
      {
        $set: {
          status: 'completed',
          completed_at: completedAt,
          error_class: 'device_pruned',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async pruneCompleted(before: Date): Promise<void> {
    await this.outboxModel.deleteMany({
      status: 'completed',
      completed_at: { $lte: before },
    });
  }

  async ensureStorage(): Promise<void> {
    await this.outboxModel.createIndexes();
  }
}

/** The outbox port, on MongoDB, for a module's providers. */
export const PUSH_OUTBOX_PORT_PROVIDER: Provider = {
  provide: PushOutboxPort,
  useClass: MongoPushOutboxAdapter,
};
