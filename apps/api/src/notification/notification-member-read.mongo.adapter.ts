import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';

import { createNotificationStoreProvider } from './notification.postgres.helpers';
import { PostgresNotificationMemberReadAdapter } from './notification-member-read.postgres.adapter';

import {
  DISPATCH_MEMBER_FIELDS,
  NotificationMemberReadPort,
  type NotificationDispatchMemberRow,
  type NotificationMemberChannelsRow,
  type NotificationMemberLocaleRow,
  type NotificationMemberMergeLinkRow,
} from './notification-member-read.port';

/** The fields `findChannels` answers, out of the whole document it reads. */
const CHANNEL_FIELDS = ['_id', 'email', 'email_verified', 'id_line'] as const;

/**
 * `NotificationMemberReadPort` on MongoDB, the `users` collection (#6400
 * Part 24a). The user module owns the collection; this module reads it in
 * its own adapter (#6402 question 2, option A). Each query is the one the
 * service sent on main, call for call:
 * - `findDispatchMember`: `NotificationService.findDispatchMember`;
 * - `findLocale`: `PushDeviceService.resolveLocale` and
 *   `NotificationActivityService.list`;
 * - `existsById` and `findMergeLink`: `PushDeviceService.resolveSubject`
 *   (the second is the read `refuseIfMerged` sends);
 * - `findChannels`: `NotificationPreferenceService.resolveSubject`.
 */
@Injectable()
export class MongoNotificationMemberReadAdapter extends NotificationMemberReadPort {
  constructor(@InjectModel(User.name) private readonly userModel: Model<User>) {
    super();
  }

  async findDispatchMember(
    userId: Types.ObjectId,
  ): Promise<NotificationDispatchMemberRow | null> {
    return (await this.userModel
      .findById(userId)
      .select(DISPATCH_MEMBER_FIELDS)
      .lean()) as NotificationDispatchMemberRow | null;
  }

  async findLocale(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberLocaleRow | null> {
    return (await this.userModel
      .findById(userId)
      .select({ locale: 1 })
      .lean()) as NotificationMemberLocaleRow | null;
  }

  async existsById(userId: Types.ObjectId): Promise<boolean> {
    return Boolean(await this.userModel.exists({ _id: userId }));
  }

  async findMergeLink(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberMergeLinkRow | null> {
    return (await this.userModel.findOne(
      { _id: userId },
      { _id: 1, merged_into_user_id: 1 },
      { lean: true },
    )) as NotificationMemberMergeLinkRow | null;
  }

  async findChannels(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberChannelsRow | null> {
    // The whole document, as the preference service has always read it; only
    // the fields the service reads cross the port.
    const user = (await this.userModel
      .findById(userId)
      .lean()) as unknown as Record<string, unknown> | null;
    if (!user) return null;
    const row: Record<string, unknown> = {};
    for (const field of CHANNEL_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(user, field)) {
        row[field] = user[field];
      }
    }
    return row as NotificationMemberChannelsRow;
  }
}

/** The member read port provider switching between MongoDB and PostgreSQL on `DATA_STORE`. */
export const NOTIFICATION_MEMBER_READ_PORT_PROVIDER: Provider =
  createNotificationStoreProvider<NotificationMemberReadPort, User>({
    port: NotificationMemberReadPort,
    modelName: User.name,
    modelToken: getModelToken(User.name),
    createMongoAdapter: (model) =>
      new MongoNotificationMemberReadAdapter(model),
    createPostgresAdapter: (pool) =>
      new PostgresNotificationMemberReadAdapter(pool),
  });
