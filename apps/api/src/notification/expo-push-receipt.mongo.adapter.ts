import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  ExpoPushReceiptPort,
  type ExpoPushReceiptRow,
} from './expo-push-receipt.port';
import {
  ExpoPushReceipt,
  type ExpoPushReceiptDocument,
} from './schemas/expo-push-receipt.schema';

/**
 * `ExpoPushReceiptPort` on MongoDB, the `expo_push_receipts` collection. The
 * queries are the ones `ExpoReceiptReconcilerService` ran itself before the
 * move.
 */
@Injectable()
export class MongoExpoPushReceiptAdapter extends ExpoPushReceiptPort {
  constructor(
    @InjectModel(ExpoPushReceipt.name)
    private readonly receiptModel: Model<ExpoPushReceiptDocument>,
  ) {
    super();
  }

  async ensureStorage(): Promise<void> {
    await this.receiptModel.createIndexes();
  }

  async recordPending(
    tickets: ReadonlyArray<{ receiptId: string; deviceId: Types.ObjectId }>,
    availableAt: Date,
  ): Promise<void> {
    await this.receiptModel.bulkWrite(
      tickets.map(({ receiptId, deviceId }) => ({
        updateOne: {
          filter: { receipt_id: receiptId },
          update: {
            $setOnInsert: {
              receipt_id: receiptId,
              device_id: deviceId,
              status: 'pending',
              attempts: 0,
              available_at: availableAt,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  async claimNext(
    token: string,
    now: Date,
    leaseMs: number,
  ): Promise<ExpoPushReceiptRow | null> {
    const row = await this.receiptModel.findOneAndUpdate(
      {
        $or: [
          { status: 'pending', available_at: { $lte: now } },
          { status: 'retryable', available_at: { $lte: now } },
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
    return row ? (row.toObject() as ExpoPushReceiptRow) : null;
  }

  async release(id: Types.ObjectId, token: string): Promise<void> {
    await this.receiptModel.updateOne(
      { _id: id, lease_token: token },
      {
        $set: { status: 'retryable' },
        $inc: { attempts: -1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async retryLater(
    id: Types.ObjectId,
    token: string,
    availableAt: Date,
    errorClass: string,
  ): Promise<void> {
    await this.receiptModel.updateOne(
      { _id: id, lease_token: token },
      {
        $set: {
          status: 'retryable',
          error_class: errorClass,
          available_at: availableAt,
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
    await this.receiptModel.updateOne(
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

  async pruneCompleted(before: Date): Promise<void> {
    await this.receiptModel.deleteMany({
      status: 'completed',
      completed_at: { $lte: before },
    });
  }
}

/** The receipt port, on MongoDB, for a module's providers. */
export const EXPO_PUSH_RECEIPT_PORT_PROVIDER: Provider = {
  provide: ExpoPushReceiptPort,
  useClass: MongoExpoPushReceiptAdapter,
};
