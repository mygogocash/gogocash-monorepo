import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { memberCountIndexReady } from './email-count-index.migration';
import { emailCountsPipeline } from './email-count.pipeline';

import {
  NotificationDeliveryPort,
  type EmailCountGroup,
  type EmailCountQuery,
  type NotificationDeliveryPageWindow,
  type NotificationDeliveryRow,
} from './notification-delivery.port';
import { NotificationDelivery } from './schemas/notification-delivery.schema';

// mongoose 9 does not root-export FilterQuery; the codebase types query filters
// as plain objects and casts at the model call sites.
type QueryFilter = Record<string, unknown>;

/**
 * `NotificationDeliveryPort` on MongoDB, the `notificationdeliveries`
 * collection. The two reads are the ones `NotificationActivityService` sent
 * itself before the move, argument for argument. Neither is awaited through
 * `.exec()`: a Mongoose query is awaited as it was.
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

/** The delivery port, on MongoDB, for a module's providers. */
export const NOTIFICATION_DELIVERY_PORT_PROVIDER: Provider = {
  provide: NotificationDeliveryPort,
  useClass: MongoNotificationDeliveryAdapter,
};
