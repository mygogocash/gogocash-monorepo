import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { PushDevice } from './schemas/push-device.schema';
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
  readonly push: NotificationChannelState;
}

export interface NotificationPreferencePatch {
  readonly email?: boolean;
  readonly line?: boolean;
  readonly push?: boolean;
}

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * The lean projection this service reads. Every flag is optional because a
 * document written before a channel existed simply has no field, and the
 * `=== true` comparisons below must read that as opted out rather than as a
 * default-on.
 */
interface StoredPreference {
  email_enabled?: boolean;
  push_enabled?: boolean;
}

@Injectable()
export class NotificationPreferenceService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(NotificationPreference.name)
    private readonly preferenceModel: Model<NotificationPreference>,
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
  ) {}

  async getPreferences(userId: string): Promise<NotificationPreferenceState> {
    const { userObjectId, emailDeliverable } =
      await this.resolveSubject(userId);
    const stored = (await this.preferenceModel
      .findOne({ user_id: userObjectId })
      .lean()) as StoredPreference | null;
    const pushAvailable = Boolean(
      await this.deviceModel.exists({ user_id: userObjectId }),
    );

    return this.toState(stored, emailDeliverable, pushAvailable);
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
    let pushAvailable: boolean | undefined;
    if (patch.push === true) {
      pushAvailable = Boolean(
        await this.deviceModel.exists({ user_id: userObjectId }),
      );
    }
    if (patch.push === true && !pushAvailable) {
      // The client must first prove OS/browser permission by registering the
      // resulting device identity. A direct PATCH cannot manufacture consent
      // for a device that was never registered.
      throw new BadRequestException(
        'Register this device before turning on push notifications.',
      );
    }
    // Only the channels with a storable field are writable. `$set` is built
    // from what the caller actually sent, so a push-only patch cannot silently
    // rewrite the email opt-in (and vice versa) to a default.
    const set: Record<string, boolean> = {};
    if (typeof patch.email === 'boolean') {
      set.email_enabled = patch.email;
    }
    if (typeof patch.push === 'boolean') {
      set.push_enabled = patch.push;
    }
    if (Object.keys(set).length === 0) {
      throw new BadRequestException(
        'Provide at least one supported channel to update.',
      );
    }

    const updated = (await this.preferenceModel
      .findOneAndUpdate(
        { user_id: userObjectId },
        { $set: set },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      )
      .lean()) as StoredPreference | null;

    pushAvailable ??= Boolean(
      await this.deviceModel.exists({ user_id: userObjectId }),
    );
    return this.toState(updated, emailDeliverable, pushAvailable);
  }

  /**
   * Project the stored row into client state.
   *
   * `enabled` always reports the member's STORED choice and `available` reports
   * whether anything could actually be delivered. Keeping them separate is what
   * lets push accept an opt-in now and still refuse to claim it works: a single
   * merged boolean would either lose the choice or promise a delivery the server
   * cannot make.
   *
   * Every read is `=== true`, so a missing document and a missing field both
   * resolve to opted out.
   */
  private toState(
    stored: StoredPreference | null,
    emailDeliverable: boolean,
    pushAvailable: boolean,
  ): NotificationPreferenceState {
    return {
      email: {
        enabled: stored?.email_enabled === true,
        available: emailDeliverable,
        comingSoon: false,
      },
      // LINE has no transport; the row keeps the member's choice but nothing
      // reads it yet.
      line: { enabled: false, available: false, comingSoon: true },
      // A device row is required before this choice may be turned on. The
      // rollout and transport kill switches decide whether a send happens; they
      // do not make this customer-controlled preference "coming soon".
      push: {
        enabled: stored?.push_enabled === true,
        available: pushAvailable,
        comingSoon: false,
      },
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
