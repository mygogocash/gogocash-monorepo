import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  AnalyticsOutboxPort,
  type AnalyticsOutboxClaim,
  type AnalyticsOutboxRow,
  type AnalyticsOutboxWrite,
} from './analytics-outbox.port';
import {
  AnalyticsOutbox,
  type AnalyticsOutboxDocument,
} from './schemas/analytics-outbox.schema';

/**
 * `AnalyticsOutboxPort` on MongoDB, the `analytics_outbox` collection. The
 * claim and the three writes are the ones `AnalyticsOutboxConsumerService`
 * sent itself before the move, argument for argument. None is awaited through
 * `.exec()`: a Mongoose query is awaited as it was.
 */
@Injectable()
export class MongoAnalyticsOutboxAdapter extends AnalyticsOutboxPort {
  constructor(
    @InjectModel(AnalyticsOutbox.name)
    private readonly model: Model<AnalyticsOutboxDocument>,
  ) {
    super();
  }

  async claimNext(
    claim: AnalyticsOutboxClaim,
  ): Promise<AnalyticsOutboxRow | null> {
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
      { returnDocument: 'after', sort: { createdAt: 1 } },
    );
    if (!leased) return null;
    // The claim answers a hydrated document (the schema's casts apply). Its
    // plain form keeps empty objects, as the document did: the default
    // `minimize` would drop an empty `payload` the consumer used to send.
    return leased.toObject({
      minimize: false,
    }) as unknown as AnalyticsOutboxRow;
  }

  async markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    now: Date,
  ): Promise<AnalyticsOutboxWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: { status: 'completed', completed_at: now, delivered_at: now },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          last_error: 1,
          error_class: 1,
        },
      },
    );
    return applied(result);
  }

  async markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    failure: { readonly message: string; readonly errorClass: string },
  ): Promise<AnalyticsOutboxWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'quarantined',
          last_error: failure.message,
          error_class: failure.errorClass,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  async markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: {
      readonly availableAt: Date;
      readonly message: string;
      readonly errorClass: string;
    },
  ): Promise<AnalyticsOutboxWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          available_at: retry.availableAt,
          last_error: retry.message,
          error_class: retry.errorClass,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }
}

function applied(result: { matchedCount?: number }): AnalyticsOutboxWrite {
  return result.matchedCount === 1 ? 'applied' : 'lost';
}

/** The analytics outbox port, on MongoDB, for a module's providers. */
export const ANALYTICS_OUTBOX_PORT_PROVIDER: Provider = {
  provide: AnalyticsOutboxPort,
  useClass: MongoAnalyticsOutboxAdapter,
};
