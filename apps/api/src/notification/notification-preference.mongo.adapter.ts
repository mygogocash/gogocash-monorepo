import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { createNotificationStoreProvider } from './notification.postgres.helpers';
import { PostgresNotificationPreferenceAdapter } from './notification-preference.postgres.adapter';

import {
  NotificationPreferencePort,
  type NotificationPreferenceChannelFlag,
  type NotificationPreferenceRow,
  type NotificationPreferenceSet,
} from './notification-preference.port';
import { NotificationPreference } from './schemas/notification-preference.schema';

/**
 * `NotificationPreferencePort` on MongoDB, the `notificationpreferences`
 * collection. The queries are the ones `NotificationPreferenceService` ran
 * itself before the move, and the two member-id reads are the ones
 * `CampaignOutboxConsumerService` sent (#6400 Part 18), argument for argument.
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

  async optedInMemberIds(
    userIds: readonly Types.ObjectId[],
    field: NotificationPreferenceChannelFlag,
  ): Promise<Types.ObjectId[]> {
    // A Mongoose query: the schema's casts and strict-query rules apply.
    return (await this.preferenceModel.distinct('user_id', {
      user_id: { $in: [...userIds] },
      [field]: true,
    })) as unknown as Types.ObjectId[];
  }

  async inAppMarketingMemberIds(
    userIds: readonly Types.ObjectId[],
    value: boolean,
  ): Promise<Types.ObjectId[]> {
    // The NATIVE driver on purpose: the field was written before the schema
    // declared it, and a Mongoose strict query drops an undeclared path from
    // the filter, which would turn "consented members" into "all members".
    // It is declared now, but this read stays native so its meaning can never
    // depend on the schema again.
    return (await this.preferenceModel.collection.distinct('user_id', {
      user_id: { $in: [...userIds] },
      marketing_in_app_enabled: value,
    })) as unknown as Types.ObjectId[];
  }
}

/** The preference port provider switching between MongoDB and PostgreSQL on `DATA_STORE`. */
export const NOTIFICATION_PREFERENCE_PORT_PROVIDER: Provider =
  createNotificationStoreProvider<
    NotificationPreferencePort,
    NotificationPreference
  >({
    port: NotificationPreferencePort,
    modelName: NotificationPreference.name,
    modelToken: getModelToken(NotificationPreference.name),
    createMongoAdapter: (model) =>
      new MongoNotificationPreferenceAdapter(model),
    createPostgresAdapter: (pool) =>
      new PostgresNotificationPreferenceAdapter(pool),
  });
