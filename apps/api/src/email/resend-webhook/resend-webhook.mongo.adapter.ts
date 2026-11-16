import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { NotificationDelivery } from '../../notification/schemas/notification-delivery.schema';
import { OpsAlertDelivery } from '../../ops-alert/schemas/ops-alert-delivery.schema';
import { PROVIDER_MESSAGE_ID_INDEX } from '../email-provider-outcome.schema';
import {
  ResendWebhookPort,
  type NewResendWebhookEvent,
  type StoredResendWebhookEvent,
} from './resend-webhook.port';
import { ResendWebhookEvent } from './schemas/resend-webhook-event.schema';

/** MongoDB's duplicate key error: the unique `webhook_id` index refused the row. */
const DUPLICATE_KEY = 11000;

/**
 * `ResendWebhookPort` on MongoDB, the `resend_webhook_events` collection
 * (#6400 Part 3). Each method sends the query the service sent before the
 * move, call for call:
 * - `ensureStorage`: `createIndexes()` on the inbox model (its schema's
 *   `webhook_id_1` unique and `createdAt_1` expiry indexes), and
 *   `collection.createIndex({ provider_message_id: 1 }, { sparse: true })` on
 *   each ledger, all three at once;
 * - `findByWebhookId`: `findOne({ webhook_id })`, `lean()`, no `exec()`;
 * - `insertOnce`: `create(row)`; a duplicate key error (code 11000) is
 *   `{ created: false }`, anything else is rethrown.
 *
 * The two ledger models are injected only to build the lookup index on them.
 */
@Injectable()
export class MongoResendWebhookAdapter extends ResendWebhookPort {
  constructor(
    @InjectModel(ResendWebhookEvent.name)
    private readonly inbox: Model<ResendWebhookEvent>,
    @InjectModel(NotificationDelivery.name)
    private readonly notificationDeliveries: Model<NotificationDelivery>,
    @InjectModel(OpsAlertDelivery.name)
    private readonly opsAlertDeliveries: Model<OpsAlertDelivery>,
  ) {
    super();
  }

  async ensureStorage(): Promise<void> {
    const { keys, options } = PROVIDER_MESSAGE_ID_INDEX;
    await Promise.all([
      this.inbox.createIndexes(),
      this.notificationDeliveries.collection.createIndex(
        { ...keys },
        { ...options },
      ),
      this.opsAlertDeliveries.collection.createIndex(
        { ...keys },
        { ...options },
      ),
    ]);
  }

  async findByWebhookId(
    webhookId: string,
  ): Promise<StoredResendWebhookEvent | null> {
    return (await this.inbox
      .findOne({ webhook_id: webhookId })
      .lean()) as StoredResendWebhookEvent | null;
  }

  async insertOnce(row: NewResendWebhookEvent): Promise<{ created: boolean }> {
    try {
      await this.inbox.create(row);
      return { created: true };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === DUPLICATE_KEY) {
        return { created: false };
      }
      throw error;
    }
  }
}

/** The Resend webhook port, on MongoDB, for a module's providers. */
export const RESEND_WEBHOOK_PORT_PROVIDER: Provider = {
  provide: ResendWebhookPort,
  useClass: MongoResendWebhookAdapter,
};
