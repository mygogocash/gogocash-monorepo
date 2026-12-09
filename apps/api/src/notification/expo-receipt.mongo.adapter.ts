import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { createNotificationStoreProvider } from './notification.postgres.helpers';
import { PostgresExpoReceiptAdapter } from './expo-receipt.postgres.adapter';

import {
  ExpoReceiptPort,
  type ExpoReceiptClaim,
  type ExpoReceiptRow,
  type ExpoReceiptSettle,
  type ExpoReceiptTicket,
  type ExpoReceiptWrite,
} from './expo-receipt.port';
import {
  ExpoPushReceipt,
  type ExpoPushReceiptDocument,
} from './schemas/expo-push-receipt.schema';

/**
 * `ExpoReceiptPort` on MongoDB, the `expo_push_receipts` collection. Every
 * call is the one `ExpoReceiptReconcilerService` sent itself before the move,
 * argument for argument. None is awaited through `.exec()`: a Mongoose query
 * is awaited as it was.
 */
@Injectable()
export class MongoExpoReceiptAdapter extends ExpoReceiptPort {
  constructor(
    @InjectModel(ExpoPushReceipt.name)
    private readonly model: Model<ExpoPushReceiptDocument>,
  ) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }

  async recordTickets(
    tickets: readonly ExpoReceiptTicket[],
    availableAt: Date,
  ): Promise<void> {
    await this.model.bulkWrite(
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

  async claimNext(claim: ExpoReceiptClaim): Promise<ExpoReceiptRow | null> {
    const leased = await this.model.findOneAndUpdate(
      {
        $or: [
          { status: 'pending', available_at: { $lte: claim.now } },
          { status: 'retryable', available_at: { $lte: claim.now } },
          { status: 'leased', lease_expires_at: { $lte: claim.now } },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: claim.leaseToken,
          lease_expires_at: claim.leaseExpiresAt,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { available_at: 1 } },
    );
    if (!leased) return null;
    return leased.toObject({ minimize: false }) as unknown as ExpoReceiptRow;
  }

  async releaseUnspent(
    id: Types.ObjectId,
    leaseToken: string,
  ): Promise<ExpoReceiptWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: { status: 'retryable' },
        $inc: { attempts: -1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite> {
    return this.settle(id, leaseToken, 'completed', settle);
  }

  markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite> {
    return this.settle(id, leaseToken, 'quarantined', settle);
  }

  async markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly errorClass: string },
  ): Promise<ExpoReceiptWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          error_class: retry.errorClass,
          available_at: retry.availableAt,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  async deleteCompletedUpTo(cutoff: Date): Promise<number> {
    const result = await this.model.deleteMany({
      status: 'completed',
      completed_at: { $lte: cutoff },
    });
    return result?.deletedCount ?? 0;
  }

  private async settle(
    id: Types.ObjectId,
    leaseToken: string,
    status: 'completed' | 'quarantined',
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status,
          completed_at: settle.at,
          ...(settle.errorClass ? { error_class: settle.errorClass } : {}),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }
}

function applied(result: { matchedCount?: number }): ExpoReceiptWrite {
  return result?.matchedCount === 1 ? 'applied' : 'lost';
}

/** The Expo receipt port provider switching between MongoDB and PostgreSQL on `DATA_STORE`. */
export const EXPO_RECEIPT_PORT_PROVIDER: Provider =
  createNotificationStoreProvider<ExpoReceiptPort, ExpoPushReceiptDocument>({
    port: ExpoReceiptPort,
    modelName: ExpoPushReceipt.name,
    modelToken: getModelToken(ExpoPushReceipt.name),
    createMongoAdapter: (model) => new MongoExpoReceiptAdapter(model),
    createPostgresAdapter: (pool) => new PostgresExpoReceiptAdapter(pool),
  });
