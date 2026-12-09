import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { emailCountsPipeline } from './email-count.pipeline';
import { memberCountIndexReady } from './email-count-index.migration';
import { createNotificationStoreProvider } from './notification.postgres.helpers';
import { PostgresNotificationDeliveryAdapter } from './notification-delivery.postgres.adapter';

import {
  NotificationDeliveryPort,
  type EmailCountGroup,
  type NotificationDeliveryActivity,
  type NotificationDeliveryClaim,
  type NotificationDeliverySettlement,
  type NotificationDeliveryUndeliverableSkip,
  type EmailCountQuery,
  type NotificationDeliveryPageWindow,
  type NotificationDeliveryRow,
  type NotificationDeliverySlot,
} from './notification-delivery.port';
import { NotificationDelivery } from './schemas/notification-delivery.schema';

/** MongoDB's duplicate-key code, read here as the consumer read it. */
const DUPLICATE_KEY = 11000;

// mongoose 9 does not root-export FilterQuery; the codebase types query filters
// as plain objects and casts at the model call sites.
type QueryFilter = Record<string, unknown>;

/**
 * `NotificationDeliveryPort` on MongoDB, the `notificationdeliveries`
 * collection. The two reads are the ones `NotificationActivityService` sent
 * itself before the move, the slot claim and release are the ones
 * `CampaignOutboxConsumerService` sent (#6400 Part 18), and the four ledger
 * writes are the ones `NotificationService` sent (#6400 Part 20), argument for
 * argument. None is awaited through `.exec()`: a Mongoose query is awaited as it was. The
 * clock is never read here: the slot's time comes in as an argument.
 */
@Injectable()
export class MongoNotificationDeliveryAdapter extends NotificationDeliveryPort {
  constructor(
    @InjectModel(NotificationDelivery.name)
    private readonly model: Model<NotificationDelivery>,
  ) {
    super();
  }

  async countVisible(userId: Types.ObjectId, channel: string): Promise<number> {
    return await this.model.countDocuments(
      visibleFilter(userId, channel) as never,
    );
  }

  async findVisiblePage(
    userId: Types.ObjectId,
    channel: string,
    window: NotificationDeliveryPageWindow,
  ): Promise<NotificationDeliveryRow[]> {
    const rows = await this.model
      .find(visibleFilter(userId, channel) as never)
      .sort({ createdAt: -1 })
      .skip(window.skip)
      .limit(window.limit)
      .lean();
    return rows as unknown as NotificationDeliveryRow[];
  }

  async outcomeCountsByMessage(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]> {
    return await this.model
      .aggregate<EmailCountGroup>(emailCountsPipeline(query))
      .option({ maxTimeMS: options.maxTimeMS });
  }

  async countIndexReady(): Promise<boolean> {
    return memberCountIndexReady(this.model.collection);
  }

  async claimSlot(slot: NotificationDeliverySlot): Promise<'claimed' | 'held'> {
    try {
      await this.model.create({
        user_id: slot.userId,
        event_key: slot.eventKey,
        channel: slot.channel,
        idempotency_key: slot.idempotencyKey,
        status: 'sent',
        sent_at: slot.sentAt,
      });
      return 'claimed';
    } catch (error) {
      // The consumer read exactly this code, and nothing else, as "that slot
      // is taken".
      if ((error as { code?: number })?.code === DUPLICATE_KEY) return 'held';
      throw error;
    }
  }

  async releaseSlot(idempotencyKey: string): Promise<boolean> {
    // A missing key would reach the store as `{ idempotency_key: null }` or
    // `{}`, and match rows that have no key. The consumer always gives a
    // non-empty key, so for it the query below is unchanged.
    if (typeof idempotencyKey !== 'string' || idempotencyKey === '') {
      return false;
    }
    const result = await this.model.deleteOne({
      idempotency_key: idempotencyKey,
    });
    return result?.deletedCount === 1;
  }

  async claimOccurrence(
    claim: NotificationDeliveryClaim,
  ): Promise<'claimed' | 'duplicate'> {
    try {
      await this.model.create({
        user_id: claim.userId,
        event_key: claim.eventKey,
        channel: claim.channel,
        idempotency_key: claim.idempotencyKey,
        status: 'claimed',
      });
      return 'claimed';
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async recordActivity(
    row: NotificationDeliveryActivity,
  ): Promise<'written' | 'duplicate'> {
    try {
      await this.model.create({
        user_id: row.userId,
        event_key: row.eventKey,
        channel: row.channel,
        idempotency_key: row.idempotencyKey,
        status: 'sent',
        sent_at: row.sentAt,
        // The schema's subdocument drops any key it does not declare.
        vars: row.vars,
      });
      return 'written';
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async recordUndeliverableSkip(
    row: NotificationDeliveryUndeliverableSkip,
  ): Promise<'written' | 'duplicate'> {
    try {
      await this.model.create({
        user_id: row.userId,
        event_key: row.eventKey,
        channel: row.channel,
        idempotency_key: row.idempotencyKey,
        status: 'skipped',
        skip_reason: 'undeliverable',
        undeliverable_reason: row.undeliverableReason,
      });
      return 'written';
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async settleAfterSend(
    idempotencyKey: string,
    settlement: NotificationDeliverySettlement,
  ): Promise<'applied' | 'lost'> {
    const set =
      settlement.status === 'sent'
        ? {
            status: 'sent',
            ...(settlement.providerMessageId === undefined
              ? {}
              : { provider_message_id: settlement.providerMessageId }),
            sent_at: settlement.sentAt,
          }
        : {
            status: 'failed',
            ...(settlement.providerErrorKind === undefined
              ? {}
              : { provider_error_kind: settlement.providerErrorKind }),
          };
    // A plain update by key, never an upsert: a key with no row creates none.
    const result = await this.model.updateOne(
      { idempotency_key: idempotencyKey },
      { $set: set },
    );
    return result?.matchedCount === 1 ? 'applied' : 'lost';
  }
}

/** The only error the writes read as "that key is taken": code 11000, the number and nothing else. */
function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: number })?.code === DUPLICATE_KEY;
}

function visibleFilter(userId: Types.ObjectId, channel: string): QueryFilter {
  return {
    user_id: userId,
    channel,
    // In-app rows are written `sent` and never updated, so this excludes
    // nothing today; it keeps a row a later write marks failed off a member's
    // screen.
    status: { $ne: 'failed' },
  };
}

/** The delivery port provider switching between MongoDB and PostgreSQL on `DATA_STORE`. */
export const NOTIFICATION_DELIVERY_PORT_PROVIDER: Provider =
  createNotificationStoreProvider<
    NotificationDeliveryPort,
    NotificationDelivery
  >({
    port: NotificationDeliveryPort,
    modelName: NotificationDelivery.name,
    modelToken: getModelToken(NotificationDelivery.name),
    createMongoAdapter: (model) => new MongoNotificationDeliveryAdapter(model),
    createPostgresAdapter: (pool) =>
      new PostgresNotificationDeliveryAdapter(pool),
  });
