import type { PushNotificationPayload, UserLocale } from '@gogocash/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { NotificationPreferenceService } from '../notification/notification-preference.service';
import { PushDispatcherService } from '../notification/push-dispatcher.service';
import {
  isPushEnabled,
  isPushRolloutAllowed,
} from '../notification/push-enabled';
import { User } from '../user/schemas/user.schema';

import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  supportCopyLocale,
  type SupportCopyLocale,
} from './support-copy-locale';

/**
 * Text-free "you have a reply" wake push for a staff reply on an in-app
 * thread (plan 2026-09-27 §9, S10, T8).
 *
 * - Trigger: a NEW staff reply on an `in_app` thread only — never an
 *   auto-reply, a system line or a duplicate send.
 * - Gates, in order: `PUSH_ENABLED=1`, the member's `push_enabled`
 *   preference, the transactional rollout lists (`PUSH_ENABLED_MARKETS` /
 *   `PUSH_INTERNAL_USER_IDS`, D-11), then at most one push per member per
 *   5 minutes (`last_member_push_at`, claimed atomically). The dispatcher
 *   itself needs a registered device and configured transport.
 * - Payload: a generic copy table plus `/wallet/support`. It never carries
 *   message text, amounts, order ids, shop names, staff names or email.
 * - Never throws: a push problem must not turn a delivered reply into a 500.
 */

/** At most one support-reply push per member in this window. */
export const SUPPORT_WAKE_PUSH_COALESCE_MS = 5 * 60 * 1000;

export const SUPPORT_WAKE_PUSH_PATH = '/wallet/support';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Generic copy only. English and Thai only (owner decision 2026-09-27,
 * `support-copy-locale.ts`): a device in any other locale, such as `vi`, gets
 * English. th: pending native review through the i18n workflow (plan §9).
 */
const WAKE_PUSH_COPY: Record<
  SupportCopyLocale,
  { title: string; body: string }
> = {
  en: { title: 'GoGoCash Support', body: 'You have a new reply' },
  th: { title: 'GoGoCash Support', body: 'คุณมีข้อความตอบกลับใหม่' },
};

/** The whole payload a support-reply push may carry, for one device locale. */
export function supportWakePushPayload(
  locale: UserLocale,
): PushNotificationPayload {
  const copy = WAKE_PUSH_COPY[supportCopyLocale(locale)];
  return {
    title: copy.title,
    body: copy.body,
    path: SUPPORT_WAKE_PUSH_PATH,
    data: { tag: 'support_reply', path: SUPPORT_WAKE_PUSH_PATH },
  };
}

export type SupportWakePushResult =
  | 'sent'
  | 'partial'
  | 'failed'
  | 'skipped_disabled'
  | 'skipped_no_devices'
  | 'skipped_unconfigured'
  | 'skipped_not_in_app'
  | 'skipped_opted_out'
  | 'skipped_rollout'
  | 'skipped_coalesced'
  | 'error';

@Injectable()
export class SupportWakePushService {
  private readonly logger = new Logger(SupportWakePushService.name);

  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
    private readonly preferences: NotificationPreferenceService,
    private readonly dispatcher: PushDispatcherService,
  ) {}

  async notifyStaffReply(input: {
    thread: {
      _id: Types.ObjectId;
      channel: string;
      channel_user_id: string;
      gogocash_user_id?: Types.ObjectId | null;
    };
    messageId: string;
    now?: Date;
  }): Promise<SupportWakePushResult> {
    let result: SupportWakePushResult;
    try {
      result = await this.run(input, input.now ?? new Date());
    } catch (error) {
      result = 'error';
      this.logger.warn(
        `support.wake_push_error code=${
          (error as { code?: unknown })?.code ?? 'unknown'
        }`,
      );
    }
    this.logger.log(`support.wake_push result=${result}`);
    return result;
  }

  private async run(
    input: Parameters<SupportWakePushService['notifyStaffReply']>[0],
    now: Date,
  ): Promise<SupportWakePushResult> {
    const { thread } = input;
    const userId = String(thread.channel_user_id ?? '');
    if (
      thread.channel !== 'in_app' ||
      !EXACT_OBJECT_ID_HEX.test(userId) ||
      String(thread.gogocash_user_id ?? '') !== userId
    ) {
      return 'skipped_not_in_app';
    }
    if (!isPushEnabled()) return 'skipped_disabled';

    const preference = await this.preferences.getPreferences(userId);
    // Absence of a stored opt-in is absence of consent.
    if (preference.push.enabled !== true) return 'skipped_opted_out';

    const user = (await this.users
      .findById(new Types.ObjectId(userId))
      .select({ market: 1 })
      .lean()) as { market?: unknown } | null;
    if (!user || !isPushRolloutAllowed({ userId, market: user.market })) {
      return 'skipped_rollout';
    }

    // Coalesce: claim the member's push slot atomically, so a burst of staff
    // replies (or two admins answering at once) sends one push.
    const cutoff = new Date(now.getTime() - SUPPORT_WAKE_PUSH_COALESCE_MS);
    const claimed = await this.threads.updateOne(
      {
        _id: thread._id,
        $or: [
          { last_member_push_at: null },
          { last_member_push_at: mongoose.trusted({ $lte: cutoff }) },
        ],
      },
      { $set: { last_member_push_at: now } },
    );
    if (!claimed.matchedCount) return 'skipped_coalesced';

    const summary = await this.dispatcher.dispatchToUser({
      userId,
      dedupeKey: `support:reply:${input.messageId}`,
      payload: supportWakePushPayload,
    });
    return summary.status;
  }
}
