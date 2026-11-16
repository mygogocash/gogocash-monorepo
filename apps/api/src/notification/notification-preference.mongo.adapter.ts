import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  NotificationPreferencePort,
  type NotificationPreferenceRow,
  type NotificationPreferenceSet,
} from './notification-preference.port';
import { NotificationPreference } from './schemas/notification-preference.schema';

/**
 * `NotificationPreferencePort` on MongoDB, the `notificationpreferences`
 * collection. The queries are the ones `NotificationPreferenceService` ran
 * itself before the move.
 */
@Injectable()
export class MongoNotificationPreferenceAdapter extends NotificationPreferencePort {
  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly preferenceModel: Model<NotificationPreference>,
  ) {
    super();
  }

  async findByUser(
    userId: Types.ObjectId,
  ): Promise<NotificationPreferenceRow | null> {
    return (await this.preferenceModel
      .findOne({ user_id: userId })
      .lean()) as NotificationPreferenceRow | null;
  }

  async upsert(
    userId: Types.ObjectId,
    set: NotificationPreferenceSet,
  ): Promise<NotificationPreferenceRow | null> {
    return (await this.preferenceModel
      .findOneAndUpdate(
        { user_id: userId },
        { $set: set },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      )
      .lean()) as NotificationPreferenceRow | null;
  }
}

/** The preference port, on MongoDB, for a module's providers. */
export const NOTIFICATION_PREFERENCE_PORT_PROVIDER: Provider = {
  provide: NotificationPreferencePort,
  useClass: MongoNotificationPreferenceAdapter,
};
