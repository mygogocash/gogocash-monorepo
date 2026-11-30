import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  RevenueCatWebhookInboxPort,
  type RevenueCatWebhookInboxEvent,
  type RevenueCatWebhookInboxLease,
  type RevenueCatWebhookInboxReceipt,
} from './revenuecat-webhook-inbox.port';
import { RevenueCatWebhookInbox } from './schemas/revenuecat-webhook-inbox.schema';

/**
 * #6404 Part 5: the MongoDB side of `RevenueCatWebhookInboxPort`, and the
 * only part of the RevenueCat webhook that injects a model. Each call is the
 * one `RevenueCatWebhookService` sent before the move, with the same filter,
 * update and options, keys in the same order:
 * - the lookup: `findOne({ event_id })` and `exec()`, a hydrated read as
 *   before, of which the port answers the body hash and status the service
 *   read;
 * - the insert: `create(...)` with the status `received`, and the service's
 *   own duplicate test: code 11000 only. Any other error, such as a
 *   validation error, was rethrown before the move and still is;
 * - the claim: `findOneAndUpdate` with the received-or-failed or
 *   expired-processing filter, `returnDocument: 'after'` and
 *   `runValidators: true`, then `lean()` and `exec()`;
 * - the two settlements: `updateOne` fenced on the event id, the lease id
 *   and `processing`, then `exec()`, their results unread as before.
 *
 * No method catches anything else: every other error reaches the service as
 * it came. Each method is `async`, so a call that cannot even be built
 * rejects too.
 */
@Injectable()
export class MongoRevenueCatWebhookInboxAdapter extends RevenueCatWebhookInboxPort {
  constructor(
    @InjectModel(RevenueCatWebhookInbox.name)
    private readonly inboxModel: Model<RevenueCatWebhookInbox>,
  ) {
    super();
  }

  async findEvent(
    eventId: string,
  ): Promise<RevenueCatWebhookInboxEvent | null> {
    const row = await this.inboxModel.findOne({ event_id: eventId }).exec();
    return row ? { body_sha256: row.body_sha256, status: row.status } : null;
  }

  async insertReceived(
    receipt: RevenueCatWebhookInboxReceipt,
  ): Promise<'inserted' | 'duplicate'> {
    try {
      await this.inboxModel.create({
        body_sha256: receipt.body_sha256,
        event_id: receipt.event_id,
        event_type: receipt.event_type,
        status: 'received',
      });
      return 'inserted';
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      return 'duplicate';
    }
  }

  async claim({
    eventId,
    leaseId,
    now,
    expiresAt,
  }: RevenueCatWebhookInboxLease & {
    now: Date;
    expiresAt: Date;
  }): Promise<boolean> {
    const claimed = await this.inboxModel
      .findOneAndUpdate(
        {
          event_id: eventId,
          $or: [
            { status: { $in: ['received', 'failed'] } },
            {
              processing_expires_at: { $lte: now },
              status: 'processing',
            },
          ],
        },
        {
          $set: {
            processing_expires_at: expiresAt,
            processing_lease_id: leaseId,
            processing_started_at: now,
            status: 'processing',
          },
          $unset: { failure_code: '', processed_at: '' },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec();
    return Boolean(claimed);
  }

  async settle({
    eventId,
    leaseId,
    status,
    processedAt,
  }: RevenueCatWebhookInboxLease & {
    status: 'processed' | 'unmatched';
    processedAt: Date;
  }): Promise<void> {
    await this.inboxModel
      .updateOne(
        {
          event_id: eventId,
          processing_lease_id: leaseId,
          status: 'processing',
        },
        {
          $set: { processed_at: processedAt, status },
          $unset: {
            failure_code: '',
            processing_expires_at: '',
            processing_lease_id: '',
            processing_started_at: '',
          },
        },
      )
      .exec();
  }

  async settleFailed({
    eventId,
    leaseId,
    failureCode,
  }: RevenueCatWebhookInboxLease & { failureCode: string }): Promise<void> {
    await this.inboxModel
      .updateOne(
        {
          event_id: eventId,
          processing_lease_id: leaseId,
          status: 'processing',
        },
        {
          $set: { failure_code: failureCode, status: 'failed' },
          $unset: {
            processing_expires_at: '',
            processing_lease_id: '',
            processing_started_at: '',
          },
        },
      )
      .exec();
  }
}

/** The RevenueCat webhook's inbox port, on MongoDB, for `CustomerBillingModule`. */
export const REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER: Provider = {
  provide: RevenueCatWebhookInboxPort,
  useClass: MongoRevenueCatWebhookInboxAdapter,
};
