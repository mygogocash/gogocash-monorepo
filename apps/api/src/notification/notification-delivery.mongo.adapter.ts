import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import {
  NotificationDeliveryPort,
  type NotificationDeliveryInsert,
  type NotificationDeliveryRow,
  type NotificationDeliverySettle,
} from './notification-delivery.port';
import { NotificationDelivery } from './schemas/notification-delivery.schema';

/**
 * `NotificationDeliveryPort` on MongoDB, the `notificationdeliveries`
 * collection. The queries are the ones `NotificationService` and
 * `NotificationActivityService` ran themselves before the move.
 */
@Injectable()
export class MongoNotificationDeliveryAdapter extends NotificationDeliveryPort {
  constructor(
    @InjectModel(NotificationDelivery.name)
    private readonly deliveryModel: Model<NotificationDelivery>,
  ) {
    super();
  }

  async insert(
    row: NotificationDeliveryInsert,
  ): Promise<'inserted' | 'duplicate'> {
    try {
      await this.deliveryModel.create(row);
      return 'inserted';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async settleByKey(
    idempotencyKey: string,
    settle: NotificationDeliverySettle,
  ): Promise<void> {
    await this.deliveryModel.updateOne(
      { idempotency_key: idempotencyKey },
      { $set: settle },
    );
  }

  async countVisible(userId: Types.ObjectId, channel: string): Promise<number> {
    return this.deliveryModel.countDocuments(
      this.visible(userId, channel) as never,
    );
  }

  async listVisible(
    userId: Types.ObjectId,
    channel: string,
    skip: number,
    limit: number,
  ): Promise<NotificationDeliveryRow[]> {
    return (await this.deliveryModel
      .find(this.visible(userId, channel) as never)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean()) as unknown as NotificationDeliveryRow[];
  }

  private visible(userId: Types.ObjectId, channel: string) {
    return {
      user_id: userId,
      channel,
      // Belt and braces. In-app rows are written `sent` and never updated, so
      // this excludes nothing today, but a future write path that marks a row
      // failed cannot surface a broken row on a member's screen.
      status: { $ne: 'failed' },
    };
  }
}

/** The delivery ledger port, on MongoDB, for a module's providers. */
export const NOTIFICATION_DELIVERY_PORT_PROVIDER: Provider = {
  provide: NotificationDeliveryPort,
  useClass: MongoNotificationDeliveryAdapter,
};
