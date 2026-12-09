import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { createNotificationStoreProvider } from './notification.postgres.helpers';
import { PostgresPushOutboxAdapter } from './push-outbox.postgres.adapter';

import {
  PushOutboxPort,
  type PushOutboxClaim,
  type PushOutboxRetry,
  type PushOutboxRow,
  type PushOutboxSettle,
  type PushOutboxWrite,
} from './push-outbox.port';
import { realObjectIds } from './real-object-ids';
import {
  PushOutbox,
  type PushOutboxDocument,
} from './schemas/push-outbox.schema';

/** MongoDB's duplicate-key code, read here as the dispatcher read it. */
const DUPLICATE_KEY = 11000;

/**
 * `PushOutboxPort` on MongoDB, the `push_outbox` collection. The claim, the
 * writes after it and the retention delete are the ones
 * `PushOutboxConsumerService` and `PushDispatcherService` sent themselves
 * before the move, argument for
 * argument. None is awaited through `.exec()`: a Mongoose query is awaited as
 * it was.
 */
@Injectable()
export class MongoPushOutboxAdapter extends PushOutboxPort {
  constructor(
    @InjectModel(PushOutbox.name)
    private readonly model: Model<PushOutboxDocument>,
  ) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }

  async enqueueRetry(retry: PushOutboxRetry): Promise<'queued' | 'duplicate'> {
    try {
      await this.model.create({
        user_id: retry.userId,
        device_id: retry.deviceId,
        transport: retry.transport,
        idempotency_key: retry.idempotencyKey,
        payload: { ...retry.payload },
        locale: retry.locale,
        status: 'retryable',
        attempts: 1,
        available_at: retry.availableAt,
        ...(retry.errorClass ? { error_class: retry.errorClass } : {}),
      });
      return 'queued';
    } catch (error) {
      // The dispatcher read exactly this code, and nothing else, as "already
      // queued".
      if ((error as { code?: number })?.code === DUPLICATE_KEY) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async completeForDevices(
    deviceIds: readonly Types.ObjectId[],
    at: Date,
  ): Promise<number> {
    // Nothing that is not an id reaches this write (see `real-object-ids.ts`).
    const real = realObjectIds(deviceIds);
    if (real.length === 0) return 0;
    const result = await this.model.updateMany(
      {
        device_id: { $in: real },
        status: { $in: ['retryable', 'leased'] },
      },
      {
        $set: {
          status: 'completed',
          completed_at: at,
          error_class: 'device_pruned',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return Number(result?.modifiedCount ?? 0);
  }

  async claimNext(claim: PushOutboxClaim): Promise<PushOutboxRow | null> {
    const leased = await this.model.findOneAndUpdate(
      {
        $or: [
          { status: 'retryable', available_at: { $lte: claim.now } },
          // A row whose lease expired: the previous drain died mid-flight.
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
    // The claim answers a hydrated document (the schema's casts apply). Its
    // plain form keeps empty objects, as the document did: the default
    // `minimize` would drop an empty `payload` the consumer used to read.
    return leased.toObject({ minimize: false }) as unknown as PushOutboxRow;
  }

  markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite> {
    return this.settle(id, leaseToken, 'completed', settle);
  }

  markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite> {
    return this.settle(id, leaseToken, 'quarantined', settle);
  }

  async markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly errorClass?: string },
  ): Promise<PushOutboxWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          available_at: retry.availableAt,
          ...(retry.errorClass ? { error_class: retry.errorClass } : {}),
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
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite> {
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

function applied(result: { matchedCount?: number }): PushOutboxWrite {
  return result?.matchedCount === 1 ? 'applied' : 'lost';
}

/** The push outbox port provider switching between MongoDB and PostgreSQL on `DATA_STORE`. */
export const PUSH_OUTBOX_PORT_PROVIDER: Provider =
  createNotificationStoreProvider<PushOutboxPort, PushOutboxDocument>({
    port: PushOutboxPort,
    modelName: PushOutbox.name,
    modelToken: getModelToken(PushOutbox.name),
    createMongoAdapter: (model) => new MongoPushOutboxAdapter(model),
    createPostgresAdapter: (pool) => new PostgresPushOutboxAdapter(pool),
  });
