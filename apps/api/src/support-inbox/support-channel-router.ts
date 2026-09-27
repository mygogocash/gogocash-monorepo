import type { SupportChannel, SupportDeliveryKind } from '@gogocash/contracts';
import { ConflictException, ForbiddenException } from '@nestjs/common';

import { isSupportChatEnabled } from './support-chat-enabled';
import {
  isMessengerWindowOpen,
  pushLineText,
  sendMessengerText,
  type SupportHttpPost,
} from './support-provider-client';

/**
 * SupportChannelRouter (plan 2026-09-27 §4, G2/T2).
 *
 * The only place a staff reply picks a provider. Both functions are an
 * exhaustive `switch` over `SupportChannel` with a `never` default, so adding
 * a channel to the contract without a case here is a compile error — and an
 * unknown value read from the database is refused at runtime rather than
 * falling through to a paid provider. (Before S4 the service used an
 * `if (line_oa) … else messenger` branch: an `in_app` thread would have been
 * sent to the Messenger Send API.)
 *
 * `in_app` (S10) is a DB-first delivery with no external call: the claimed
 * outbound row IS the delivery, and the member app reads it on its next poll
 * (plus a text-free wake push, sent by the service). While
 * `SUPPORT_CHAT_ENABLED` is not `1` it is refused with 409 `IN_APP_DISABLED`.
 */

export type StaffReplyTarget = {
  channel: SupportChannel;
  channel_user_id: string;
  last_inbound_at: Date;
};

export type StaffReplyEnv = {
  lineChannelToken: string;
  facebookPageAccessToken: string;
};

export type StaffReplyProviders = {
  pushLineText: typeof pushLineText;
  sendMessengerText: typeof sendMessengerText;
};

const DEFAULT_PROVIDERS: StaffReplyProviders = {
  pushLineText,
  sendMessengerText,
};

function inAppDisabled(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'IN_APP_DISABLED',
    message: 'Replies to in-app threads are not enabled yet.',
  });
}

function unsupportedChannel(_channel: never): never {
  throw new Error('Unsupported support channel.');
}

/**
 * Pre-write gate. Runs before the outbound row is claimed, so a refused reply
 * leaves no row behind. Returns the delivery kind the row will carry.
 */
export function assertStaffReplyAllowed(
  target: StaffReplyTarget,
  now: Date,
): SupportDeliveryKind {
  switch (target.channel) {
    case 'line_oa':
      return 'line_push';
    case 'messenger':
      if (!isMessengerWindowOpen(target.last_inbound_at, now)) {
        throw new ForbiddenException('Messenger 24-hour window has closed.');
      }
      return 'messenger_send';
    case 'in_app':
      if (!isSupportChatEnabled()) throw inAppDisabled();
      return 'in_app';
    default:
      return unsupportedChannel(target.channel);
  }
}

/**
 * Sends one staff reply through the thread's own provider.
 *
 * `claimKey` is the outbound row's `provider_message_id`; Messenger carries
 * it as Send API `metadata` so the page echo can be matched to the claim.
 * `retryKey` is the row's LINE retry key, reused on every retry of the claim.
 */
export async function deliverStaffReply(
  input: {
    target: StaffReplyTarget;
    text: string;
    env: StaffReplyEnv;
    claimKey?: string;
    retryKey?: string;
    post?: SupportHttpPost;
  },
  providers: StaffReplyProviders = DEFAULT_PROVIDERS,
): Promise<SupportDeliveryKind> {
  const { target, text, env, post } = input;
  switch (target.channel) {
    case 'line_oa':
      await providers.pushLineText({
        channelToken: env.lineChannelToken,
        to: target.channel_user_id,
        text,
        ...(input.retryKey ? { retryKey: input.retryKey } : {}),
        post,
      });
      return 'line_push';
    case 'messenger':
      await providers.sendMessengerText({
        pageAccessToken: env.facebookPageAccessToken,
        recipientId: target.channel_user_id,
        text,
        ...(input.claimKey ? { metadata: input.claimKey } : {}),
        post,
      });
      return 'messenger_send';
    case 'in_app':
      // No provider: the row is already in the member's thread. Re-checked so
      // a flag flipped off between the gate and the delivery still refuses.
      if (!isSupportChatEnabled()) throw inAppDisabled();
      return 'in_app';
    default:
      return unsupportedChannel(target.channel);
  }
}
