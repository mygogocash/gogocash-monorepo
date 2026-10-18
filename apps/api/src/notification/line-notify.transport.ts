import { Injectable, Logger } from '@nestjs/common';

import {
  pushLineText,
  type SupportHttpPost,
} from 'src/support-inbox/support-provider-client';
import { lineMessagingChannelToken } from './line-notify-enabled';

/**
 * Bound on one LINE call. Notifications run behind money transitions, so a
 * slow LINE must cost a missing message, not a slow withdrawal response.
 */
export const LINE_NOTIFY_TIMEOUT_MS = 5_000;

/** LINE's limit for one text message. */
export const LINE_NOTIFY_MAX_TEXT_LENGTH = 5_000;

/**
 * Sends one member notification as one LINE Messaging API Push.
 *
 * Push to a single LINE user id, through the same `pushLineText` client the
 * support inbox uses. There is deliberately no broadcast, multicast or
 * narrowcast here, and no way to address more than one member per call: policy
 * forbids those on LINE until the LINE PDPA pack exists.
 *
 * Only `NotificationService` uses this, for catalog (transactional) events. A
 * spec sweeps the source tree to keep it that way.
 *
 * Never throws: every failure is `false`, so the caller can record it and move
 * on. Never logs the recipient, the text or the token.
 */
@Injectable()
export class LineNotifyTransport {
  private readonly logger = new Logger(LineNotifyTransport.name);

  /** `post` is a test seam; production uses the client's default fetch. */
  async pushText(
    to: string,
    text: string,
    post?: SupportHttpPost,
  ): Promise<boolean> {
    const channelToken = lineMessagingChannelToken();
    const recipient = String(to ?? '').trim();
    const body = String(text ?? '').trim();
    if (!channelToken || !recipient || !body) return false;

    try {
      await pushLineText({
        channelToken,
        to: recipient,
        text: body.slice(0, LINE_NOTIFY_MAX_TEXT_LENGTH),
        timeoutMs: LINE_NOTIFY_TIMEOUT_MS,
        ...(post ? { post } : {}),
      });
      return true;
    } catch (error) {
      this.logger.warn(
        `LINE notification push failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
      return false;
    }
  }
}
