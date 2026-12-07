import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, PipelineStage } from 'mongoose';

import { createNotificationStoreProvider } from './notification.postgres.helpers';
import { PostgresNotificationSkipCountAdapter } from './notification-skip-count.postgres.adapter';
import { notificationSkipCountIndexReady } from './notification-skip-count-index.migration';
import {
  NotificationSkipCountPort,
  type EmailSkipGroup,
  type NotificationSkipCountKey,
} from './notification-skip-count.port';
import { NotificationSkipCount } from './schemas/notification-skip-count.schema';

/**
 * `NotificationSkipCountPort` on MongoDB, the `notification_skip_counts`
 * collection. The write and the index check are the ones
 * `NotificationSkipCounterService` ran itself before the move; the index check
 * reads the raw collection, which is why it lives here.
 */
@Injectable()
export class MongoNotificationSkipCountAdapter extends NotificationSkipCountPort {
  constructor(
    @InjectModel(NotificationSkipCount.name)
    private readonly model: Model<NotificationSkipCount>,
  ) {
    super();
  }

  async increment(
    key: NotificationSkipCountKey,
    options: { maxTimeMS: number },
  ): Promise<void> {
    // `.exec()`: a Mongoose query is lazy and runs only when asked.
    await this.model
      .updateOne(
        { ...key },
        { $inc: { count: 1 } },
        // `maxTimeMS`: the server ends a write it cannot finish, so a stalled
        // Mongo gets the connection back (#6111 review).
        { upsert: true, maxTimeMS: options.maxTimeMS },
      )
      .exec();
  }

  async uniqueKeyReady(options?: { maxTimeMS: number }): Promise<boolean> {
    // No options: the listing is sent as it was before, with no time limit.
    return options === undefined
      ? notificationSkipCountIndexReady(this.model.collection)
      : notificationSkipCountIndexReady(this.model.collection, {
          maxTimeMS: options.maxTimeMS,
        });
  }

  async skipTotalsByMessage(
    window: { fromDay: string; toDay: string },
    options: { maxTimeMS: number },
  ): Promise<EmailSkipGroup[]> {
    return await this.model
      .aggregate<EmailSkipGroup>(skipCountsPipeline(window))
      .option({ maxTimeMS: options.maxTimeMS });
  }
}

/**
 * The aggregate over the skip counter, as `admin-email-counts.ts` built it
 * before the move. The `$match` is the counter's unique key's prefix (`day`;
 * the day is a Bangkok `YYYY-MM-DD`, so a string range is a calendar range).
 * The `$group` reads only the message, the channel, the reason, the count and
 * the day: the counter holds nothing else, and never a member id.
 */
export function skipCountsPipeline(window: {
  fromDay: string;
  toDay: string;
}): PipelineStage[] {
  return [
    { $match: { day: { $gte: window.fromDay, $lte: window.toDay } } },
    {
      $group: {
        _id: {
          event_key: '$event_key',
          channel: '$channel',
          reason: '$reason',
        },
        count: { $sum: '$count' },
        first_day: { $min: '$day' },
      },
    },
  ];
}

/** The skip count port provider switching between MongoDB and PostgreSQL on `DATA_STORE`. */
export const NOTIFICATION_SKIP_COUNT_PORT_PROVIDER: Provider =
  createNotificationStoreProvider<
    NotificationSkipCountPort,
    NotificationSkipCount
  >({
    port: NotificationSkipCountPort,
    modelName: NotificationSkipCount.name,
    modelToken: getModelToken(NotificationSkipCount.name),
    createMongoAdapter: (model) => new MongoNotificationSkipCountAdapter(model),
    createPostgresAdapter: (pool) =>
      new PostgresNotificationSkipCountAdapter(pool),
  });
