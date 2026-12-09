import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  AnalyticsOutboxPort,
  type AnalyticsOutboxClaim,
  type AnalyticsOutboxEnqueue,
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
 * sent itself before the move, and the enqueue and the prune are the ones
 * `AnalyticsOutboxService` sent, argument for argument. None is awaited through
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
          { status: 'leased', lease_expires_at: null },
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

  async enqueue(row: AnalyticsOutboxEnqueue): Promise<AnalyticsOutboxRow> {
    const stored = await this.model.findOneAndUpdate(
      {
        source_type: row.sourceType,
        source_event_id: row.sourceEventId,
      },
      {
        $setOnInsert: {
          source_type: row.sourceType,
          source_event_id: row.sourceEventId,
          event_name: row.eventName,
          distinct_id: row.distinctId,
          payload: row.payload,
          occurred_at: row.occurredAt,
          status: 'pending',
          attempts: 0,
          available_at: row.availableAt,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    // An upsert with `returnDocument: 'after'` always answers a document.
    if (!stored) {
      throw new Error('analytics outbox enqueue answered no row');
    }
    // As the claim: the plain form keeps an empty `payload` as `{}`.
    return stored.toObject({
      minimize: false,
    }) as unknown as AnalyticsOutboxRow;
  }

  async deleteDeliveredUpTo(cutoff: Date): Promise<number> {
    const result = await this.model.deleteMany({
      status: 'completed',
      delivered_at: { $lte: cutoff },
    });
    return result.deletedCount ?? 0;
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

  async discard(
    id: Types.ObjectId,
    leaseToken: string,
  ): Promise<AnalyticsOutboxWrite> {
    const result = await this.model.deleteOne({
      _id: id,
      lease_token: leaseToken,
    });
    return result.deletedCount === 1 ? 'applied' : 'lost';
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

  async parkUntil(
    id: Types.ObjectId,
    leaseToken: string,
    park: {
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
          available_at: park.availableAt,
          last_error: park.message,
          error_class: park.errorClass,
        },
        // The claim added 1; this is not a delivery attempt.
        $inc: { attempts: -1 },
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
