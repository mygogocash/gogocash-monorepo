import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { notificationSkipCountIndexReady } from './notification-skip-count-index.migration';
import {
  NotificationSkipCountPort,
  type NotificationSkipCountKey,
} from './notification-skip-count.port';
import {
  NotificationSkipCount,
  type NotificationSkipCountDocument,
} from './schemas/notification-skip-count.schema';

/**
 * `NotificationSkipCountPort` on MongoDB, the `notification_skip_counts`
 * collection. The write and the index check are the ones
 * `NotificationSkipCounterService` ran itself before the move; the index
 * check reads the raw collection, which is why it lives here.
 */
@Injectable()
export class MongoNotificationSkipCountAdapter extends NotificationSkipCountPort {
  constructor(
    @InjectModel(NotificationSkipCount.name)
    private readonly model: Model<NotificationSkipCountDocument>,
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

  async uniqueKeyReady(options: { maxTimeMS: number }): Promise<boolean> {
    return notificationSkipCountIndexReady(this.model.collection, {
      maxTimeMS: options.maxTimeMS,
    });
  }
}

/** The skip count port, on MongoDB, for a module's providers. */
export const NOTIFICATION_SKIP_COUNT_PORT_PROVIDER: Provider = {
  provide: NotificationSkipCountPort,
  useClass: MongoNotificationSkipCountAdapter,
};
