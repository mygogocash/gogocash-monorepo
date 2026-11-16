import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  PushOutboxPort,
  type PushOutboxClaim,
  type PushOutboxRow,
  type PushOutboxSettle,
  type PushOutboxWrite,
} from './push-outbox.port';
import {
  PushOutbox,
  type PushOutboxDocument,
} from './schemas/push-outbox.schema';

/**
 * `PushOutboxPort` on MongoDB, the `push_outbox` collection. The claim, the
 * writes after it and the retention delete are the ones
 * `PushOutboxConsumerService` sent itself before the move, argument for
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

/** The push outbox port, on MongoDB, for a module's providers. */
export const PUSH_OUTBOX_PORT_PROVIDER: Provider = {
  provide: PushOutboxPort,
  useClass: MongoPushOutboxAdapter,
};
