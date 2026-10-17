import { NotFoundException } from '@nestjs/common';

/**
 * Switch for the in-app support chat (plan 2026-09-27 §12, S10).
 *
 * Fail-CLOSED like `CAMPAIGN_INBOX_ENABLED`: only the literal string `'1'`
 * opens it; unset, `'0'`, `'true'` and `' 1 '` keep it shut. It ships unset.
 * Read on every request, never at module load, so a Railway variable change
 * takes effect without a deploy.
 *
 * Off:
 *  - every `/support/chat/*` member route returns 404 `SUPPORT_CHAT_DISABLED`
 *    (the app hides the Support row);
 *  - an admin reply to an `in_app` thread returns 409 `IN_APP_DISABLED`
 *    before anything is written;
 *  - existing in-app threads stay readable (and closable) in the admin inbox.
 */
const SUPPORT_CHAT_ENABLED_ENV = 'SUPPORT_CHAT_ENABLED';

export function isSupportChatEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[SUPPORT_CHAT_ENABLED_ENV] === '1';
}

export function supportChatDisabled(): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: 'SUPPORT_CHAT_DISABLED',
    message: 'Support chat is not available right now.',
  });
}
