import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { NotificationDelivery } from '../../notification/schemas/notification-delivery.schema';
import { OpsAlertDelivery } from '../../ops-alert/schemas/ops-alert-delivery.schema';
import { PROVIDER_MESSAGE_ID_INDEX } from '../email-provider-outcome.schema';
import {
  ResendWebhookPort,
  type NewResendWebhookEvent,
  type ResendLedgerOutcome,
  type ResendLedgerWrite,
  type ResendMemberSend,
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
 *   `{ created: false }`, anything else is rethrown;
 * - `recordMemberOutcome` and `recordOpsAlertOutcome` (Part 25a):
 *   `updateOne({ provider_message_id, channel: 'email' }, update)` on the
 *   member or ops-alert ledger model, with the `$min` and optional `$set`
 *   the service built before the move (`ledgerUpdate`, moved here unchanged),
 *   no options and no `exec()`; `matchedCount > 0` is `'matched'`;
 * - `findMemberSend` (Part 25a): `findOne` with the same filter on the member
 *   ledger, `select({ user_id: 1, sent_at: 1, createdAt: 1 })`, `lean()`, no
 *   `exec()`.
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

  async recordMemberOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite> {
    const result = await this.notificationDeliveries.updateOne(
      emailRowFilter(providerMessageId),
      ledgerUpdate(outcome),
    );
    return result.matchedCount > 0 ? 'matched' : 'unmatched';
  }

  async recordOpsAlertOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite> {
    const result = await this.opsAlertDeliveries.updateOne(
      emailRowFilter(providerMessageId),
      ledgerUpdate(outcome),
    );
    return result.matchedCount > 0 ? 'matched' : 'unmatched';
  }

  async findMemberSend(
    providerMessageId: string,
  ): Promise<ResendMemberSend | null> {
    return (await this.notificationDeliveries
      .findOne(emailRowFilter(providerMessageId))
      .select({ user_id: 1, sent_at: 1, createdAt: 1 })
      .lean()) as ResendMemberSend | null;
  }
}

/** The ledger row an event is about: its message id, on the email channel. */
function emailRowFilter(providerMessageId: string): {
  provider_message_id: string;
  channel: string;
} {
  return { provider_message_id: providerMessageId, channel: 'email' };
}

/**
 * `$min` keeps the first time of each outcome whatever order events arrive
 * in, and makes a repeat a no-op. The plain-word details ride along with it,
 * in this order, and only when non-empty.
 */
function ledgerUpdate(outcome: ResendLedgerOutcome): {
  $min: Record<string, Date>;
  $set?: Record<string, string>;
} {
  const $set: Record<string, string> = {};
  const details: Array<[string, string | undefined]> = [
    ['bounce_type', outcome.bounceType],
    ['bounce_sub_type', outcome.bounceSubType],
    ['failed_reason', outcome.failedReason],
    ['suppressed_type', outcome.suppressedType],
  ];
  for (const [field, value] of details) {
    if (value) $set[`provider_outcome.${field}`] = value;
  }
  return {
    $min: { [`provider_outcome.${outcome.field}`]: outcome.at },
    ...(Object.keys($set).length > 0 ? { $set } : {}),
  };
}

/** The Resend webhook port, on MongoDB, for a module's providers. */
export const RESEND_WEBHOOK_PORT_PROVIDER: Provider = {
  provide: ResendWebhookPort,
  useClass: MongoResendWebhookAdapter,
};
