import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { NotificationPreference } from './schemas/notification-preference.schema';

/** One channel's state as the client needs to render it. */
export interface NotificationChannelState {
  /** The member's stored choice. */
  readonly enabled: boolean;
  /** False when nothing could be delivered even if enabled. */
  readonly available: boolean;
  /** True while the channel has no transport at all (LINE today). */
  readonly comingSoon: boolean;
}

export interface NotificationPreferenceState {
  readonly email: NotificationChannelState;
  readonly line: NotificationChannelState;
}

export interface NotificationPreferencePatch {
  readonly email?: boolean;
  readonly line?: boolean;
}

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

@Injectable()
export class NotificationPreferenceService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(NotificationPreference.name)
    private readonly preferenceModel: Model<NotificationPreference>,
  ) {}

  async getPreferences(userId: string): Promise<NotificationPreferenceState> {
    const { userObjectId, emailDeliverable } =
      await this.resolveSubject(userId);
    const stored = (await this.preferenceModel
      .findOne({ user_id: userObjectId })
      .lean()) as { email_enabled?: boolean } | null;

    return this.toState(stored?.email_enabled === true, emailDeliverable);
  }

  async setPreferences(
    userId: string,
    patch: NotificationPreferencePatch,
  ): Promise<NotificationPreferenceState> {
    const { userObjectId, emailDeliverable } =
      await this.resolveSubject(userId);

    if (patch.line === true) {
      // Storing a LINE opt-in the sender cannot honour would tell the member
      // they will get LINE messages that never arrive.
      throw new BadRequestException(
        'LINE notifications are not available yet.',
      );
    }
    if (typeof patch.email !== 'boolean') {
      throw new BadRequestException(
        'Provide at least one supported channel to update.',
      );
    }

    const updated = (await this.preferenceModel
      .findOneAndUpdate(
        { user_id: userObjectId },
        { $set: { email_enabled: patch.email } },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      )
      .lean()) as { email_enabled?: boolean } | null;

    return this.toState(updated?.email_enabled === true, emailDeliverable);
  }

  private toState(
    emailEnabled: boolean,
    emailDeliverable: boolean,
  ): NotificationPreferenceState {
    return {
      email: {
        enabled: emailEnabled,
        available: emailDeliverable,
        comingSoon: false,
      },
      // LINE has no transport; the row keeps the member's choice but nothing
      // reads it yet.
      line: { enabled: false, available: false, comingSoon: true },
    };
  }

  private async resolveSubject(userId: string): Promise<{
    userObjectId: Types.ObjectId;
    emailDeliverable: boolean;
  }> {
    const trimmed = String(userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(trimmed)) {
      throw new BadRequestException('Invalid user id');
    }
    const userObjectId = new Types.ObjectId(trimmed);
    const user = (await this.userModel.findById(userObjectId).lean()) as {
      email?: string;
      email_verified?: boolean;
    } | null;
    if (!user) {
      throw new BadRequestException('User not found');
    }
    const emailDeliverable =
      String(user.email ?? '').trim().length > 0 &&
      user.email_verified === true;
    return { userObjectId, emailDeliverable };
  }
}
