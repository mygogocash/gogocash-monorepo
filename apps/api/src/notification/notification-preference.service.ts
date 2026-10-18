import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import {
  isLineNotifyAvailable,
  isLineNotifyEnabled,
} from './line-notify-enabled';
import { PushDevice } from './schemas/push-device.schema';
import { NotificationPreference } from './schemas/notification-preference.schema';

/** One channel's state as the client needs to render it. */
export interface NotificationChannelState {
  /** The member's stored choice. */
  readonly enabled: boolean;
  /** False when nothing could be delivered even if enabled. */
  readonly available: boolean;
  /** True while the channel has no transport at all (LINE while LINE_NOTIFY_ENABLED is off). */
  readonly comingSoon: boolean;
}

export interface NotificationPreferenceState {
  readonly email: NotificationChannelState;
  readonly line: NotificationChannelState;
  readonly push: NotificationChannelState;
  /** Promotional "GoGoCash updates" consent, not a transport. */
  readonly marketingInApp: NotificationChannelState;
}

export interface NotificationPreferencePatch {
  readonly email?: boolean;
  readonly line?: boolean;
  readonly push?: boolean;
  readonly marketingInApp?: boolean;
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
  line_enabled?: boolean;
  push_enabled?: boolean;
  marketing_in_app_enabled?: boolean;
}

/** What the member's own account makes deliverable, read once per request. */
interface Deliverability {
  readonly emailDeliverable: boolean;
  readonly pushAvailable: boolean;
  /** The member has a linked LINE account (`User.id_line`). */
  readonly lineLinked: boolean;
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
    const { userObjectId, emailDeliverable, lineLinked } =
      await this.resolveSubject(userId);
    const stored = (await this.preferenceModel
      .findOne({ user_id: userObjectId })
      .lean()) as StoredPreference | null;
    const pushAvailable = Boolean(
      await this.deviceModel.exists({ user_id: userObjectId }),
    );

    return this.toState(stored, {
      emailDeliverable,
      pushAvailable,
      lineLinked,
    });
  }

  async setPreferences(
    userId: string,
    patch: NotificationPreferencePatch,
  ): Promise<NotificationPreferenceState> {
    const { userObjectId, emailDeliverable, lineLinked } =
      await this.resolveSubject(userId);

    if (patch.line === true) {
      // Storing a LINE opt-in the sender cannot honour would tell the member
      // they will get LINE messages that never arrive. So it needs the channel
      // switched on with a token to send with, and a LINE account to send to.
      if (!isLineNotifyAvailable()) {
        throw new BadRequestException(
          'LINE notifications are not available yet.',
        );
      }
      if (!lineLinked) {
        throw new BadRequestException(
          'Link your LINE account before turning on LINE notifications.',
        );
      }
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
    // LINE is writable only while the channel is switched on; with it off the
    // field stays exactly as today (not writable, reported as coming soon).
    // Turning it OFF needs no linked account: withdrawing a choice is always
    // allowed.
    if (typeof patch.line === 'boolean' && isLineNotifyEnabled()) {
      set.line_enabled = patch.line;
    }
    if (typeof patch.push === 'boolean') {
      set.push_enabled = patch.push;
    }
    // Written only when the member answered. Promotional delivery reads this
    // exact field, so a member's yes or no takes effect on the next campaign
    // batch with no campaign-side change.
    if (typeof patch.marketingInApp === 'boolean') {
      set.marketing_in_app_enabled = patch.marketingInApp;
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
    return this.toState(updated, {
      emailDeliverable,
      pushAvailable,
      lineLinked,
    });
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
    { emailDeliverable, pushAvailable, lineLinked }: Deliverability,
  ): NotificationPreferenceState {
    return {
      email: {
        enabled: stored?.email_enabled === true,
        available: emailDeliverable,
        comingSoon: false,
      },
      // With LINE_NOTIFY_ENABLED off this is exactly today's state: no
      // transport, so "coming soon", and any stored choice is not reported as
      // on. With it on, the stored choice is real and `available` says whether
      // a message could reach this member (token configured, account linked).
      line: isLineNotifyEnabled()
        ? {
            enabled: stored?.line_enabled === true,
            available: isLineNotifyAvailable() && lineLinked,
            comingSoon: false,
          }
        : { enabled: false, available: false, comingSoon: true },
      // A device row is required before this choice may be turned on. The
      // rollout and transport kill switches decide whether a send happens; they
      // do not make this customer-controlled preference "coming soon".
      push: {
        enabled: stored?.push_enabled === true,
        available: pushAvailable,
        comingSoon: false,
      },
      // Consent, not a transport, so there is nothing the member has to set up
      // first. Whether a promotional campaign runs at all is decided by the
      // campaign switches, which (as with push) do not make the member's own
      // choice unavailable.
      marketingInApp: {
        enabled: stored?.marketing_in_app_enabled === true,
        available: true,
        comingSoon: false,
      },
    };
  }

  private async resolveSubject(userId: string): Promise<{
    userObjectId: Types.ObjectId;
    emailDeliverable: boolean;
    lineLinked: boolean;
  }> {
    const trimmed = String(userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(trimmed)) {
      throw new BadRequestException('Invalid user id');
    }
    const userObjectId = new Types.ObjectId(trimmed);
    const user = (await this.userModel.findById(userObjectId).lean()) as {
      email?: string;
      email_verified?: boolean;
      id_line?: string;
    } | null;
    if (!user) {
      throw new BadRequestException('User not found');
    }
    const emailDeliverable =
      String(user.email ?? '').trim().length > 0 &&
      user.email_verified === true;
    const lineLinked = String(user.id_line ?? '').trim().length > 0;
    return { userObjectId, emailDeliverable, lineLinked };
  }
}
