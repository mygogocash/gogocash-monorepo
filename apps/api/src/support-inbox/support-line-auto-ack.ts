import type { UserLocale } from '@gogocash/contracts';

import {
  supportCopyLocale,
  type SupportCopyLocale,
} from './support-copy-locale';
import {
  formatSupportHoursWindow,
  isWithinSupportHours,
  type SupportHours,
} from './support-hours';
import type { LineReplyResult } from './support-provider-client';

/**
 * Free LINE `replyToken` auto-acknowledgement (plan 2026-09-27 §8.1, S5):
 * the gate, the 12h cooldown and the copy table. The webhook wiring lives in
 * `SupportInboxService.ingestLineWebhook`.
 *
 * `LINE_REPLY_ACK_ENABLED` is fail-CLOSED: only the literal `'1'` opens it;
 * unset, `'0'`, `'true'` and `' 1 '` keep today's behaviour (the reply token
 * is ignored). It ships unset and stays off until the owner confirms that
 * reply messages are free on the Thai LINE OA plan (owner question Q1). Read
 * per webhook, never at module load.
 */
const LINE_REPLY_ACK_ENABLED_ENV = 'LINE_REPLY_ACK_ENABLED';

export function isLineReplyAckEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[LINE_REPLY_ACK_ENABLED_ENV] === '1';
}

/**
 * Locale for a LINE OA sender with no linked GoGoCash account. The LINE OA is
 * the Thailand support channel, so Thai — not the account-level English
 * default, which exists for legacy accounts that never chose a language.
 */
export const LINE_AUTO_ACK_DEFAULT_LOCALE: SupportCopyLocale = 'th';

/** At most one auto-ack per thread in this window. */
export const LINE_AUTO_ACK_COOLDOWN_MS = 12 * 60 * 60 * 1000;

/**
 * True when the thread has never been acknowledged, or its last ack is more
 * than 12h old. A last ack in the future (clock skew) is not due.
 */
export function isLineAutoAckDue(
  lastAutoAckAt: Date | null | undefined,
  now: Date,
): boolean {
  if (!(lastAutoAckAt instanceof Date)) return true;
  return now.getTime() - lastAutoAckAt.getTime() > LINE_AUTO_ACK_COOLDOWN_MS;
}

/**
 * True only when LINE certainly did not deliver the reply: no call was made,
 * or LINE refused the request with a 4xx (for example an expired or already
 * used reply token, or a rate limit). Only then may the caller release the
 * 12h slot for the next message.
 *
 * A timeout, a network error or a 5xx is ambiguous: the 2s abort or the error
 * can come after LINE has already delivered the reply. Releasing the slot
 * then could send a second ack inside 12h, so the caller keeps it — at most
 * one ack per 12h wins over a possibly missed one.
 */
export function isLineReplyDefinitelyUnsent(result: LineReplyResult): boolean {
  if (result.ok) return false;
  if (result.reason === 'not_configured') return true;
  return (
    result.reason === 'http_error' &&
    typeof result.status === 'number' &&
    result.status >= 400 &&
    result.status < 500
  );
}

/** Which hours line the ack carried; stored in `system_vars` (enum only). */
export type LineAutoAckHoursState = 'unset' | 'open' | 'offline';

type AckCopy = {
  ack: string;
  offline: string;
  hours: (window: string) => string;
};

/**
 * Plain customer-service copy: no promotion, no link (an app link waits for
 * owner question Q3), no reply time. Hours only from `SUPPORT_HOURS_JSON`.
 * English and Thai only (owner decision 2026-09-27, `support-copy-locale.ts`):
 * a linked member in any other locale, such as `vi`, gets English.
 * th: pending native review with the rest of the support copy (plan §9).
 */
const ACK_COPY: Record<SupportCopyLocale, AckCopy> = {
  en: {
    ack: 'Thanks — your message is with our team.',
    offline: "We're offline right now.",
    hours: (window) => `Support hours: ${window}.`,
  },
  th: {
    ack: 'ขอบคุณที่ติดต่อเรา ทีมงานได้รับข้อความของคุณแล้ว',
    offline: 'ขณะนี้อยู่นอกเวลาทำการ',
    // Thai separates sentences with a space and no full stop.
    hours: (window) => `เวลาทำการ: ${window}`,
  },
};

export function renderLineAutoAck(
  locale: UserLocale,
  hours: SupportHours | null,
  now: Date,
): { text: string; hours: LineAutoAckHoursState } {
  const copyLocale = supportCopyLocale(locale);
  const copy = ACK_COPY[copyLocale];
  if (!hours) return { text: copy.ack, hours: 'unset' };
  const open = isWithinSupportHours(hours, now);
  const window = copy.hours(formatSupportHoursWindow(hours, copyLocale));
  const parts = open ? [copy.ack, window] : [copy.ack, copy.offline, window];
  return { text: parts.join(' '), hours: open ? 'open' : 'offline' };
}
