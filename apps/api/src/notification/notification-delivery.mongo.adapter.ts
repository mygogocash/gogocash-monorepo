import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, PipelineStage, Types } from 'mongoose';

import { memberCountIndexReady } from './email-count-index.migration';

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

/**
 * The aggregate for one ledger's 30-day counts, as `admin-email-counts.ts`
 * built it before the move. The `$match` is the count index's prefix
 * (`event_key`, `channel`, `createdAt`), so it bounds the read to the
 * window's rows; the `$group` reads only the status, the failure kind and the
 * sent time, never a member id, an address or a provider id. The ops alert
 * ledger's adapter runs the same pipeline on its own collection.
 */
export function emailCountsPipeline(input: EmailCountQuery): PipelineStage[] {
  return [
    {
      $match: {
        event_key: { $in: [...input.keys] },
        channel: { $in: [...input.channels] },
        createdAt: { $gte: input.from, $lt: input.to },
      },
    },
    {
      $group: {
        _id: {
          event_key: '$event_key',
          channel: '$channel',
          status: '$status',
          kind: '$provider_error_kind',
        },
        count: { $sum: 1 },
        last_sent_at: { $max: '$sent_at' },
      },
    },
  ];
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
