import type {
  SupportChatSystemCode,
  SupportContextType,
  SupportResolvedVia,
  UserLocale,
} from '@gogocash/contracts';

import {
  supportCopyLocale,
  type SupportCopyLocale,
} from './support-copy-locale';
import {
  formatSupportHoursWindow,
  isWithinSupportHours,
  parseSupportHoursValue,
  type SupportHours,
} from './support-hours';

/**
 * Free in-app auto-replies (plan 2026-09-27 §7, S10): the 12h ack gate and
 * the copy tables. Support hours come from `support-hours.ts`, the one
 * `SUPPORT_HOURS_JSON` parser shared with the LINE auto-ack (S5). Nothing
 * here is sent anywhere — an in-app auto-reply is a database row, so it costs
 * no LINE message.
 *
 * Truthfulness rules (owner decision 2026-09-27):
 *  - never an ETA or a promised reply time;
 *  - hours copy only when `SUPPORT_HOURS_JSON` is configured and valid;
 *  - a status answer states the source record's own status and nothing
 *    inferred from it (no next step, no date).
 *
 * Rows store an English `body` (the admin inbox always has text) plus
 * `system_code` + `system_vars` (ids and enum values only), from which the
 * member serializer re-renders the copy in the reader's locale.
 *
 * English and Thai only (owner decision 2026-09-27, `support-copy-locale.ts`):
 * a reader in any other locale, such as `vi`, gets English. th copy: pending
 * native review with the rest of the support copy (plan §9). The ack and
 * hours sentences match the LINE auto-ack (S5) word for word so both channels
 * say the same thing.
 */

/* -------------------------------------------------------------------------- */
/* Ack gate                                                                    */
/* -------------------------------------------------------------------------- */

/** At most one in-app auto-ack per thread in this window. */
export const SUPPORT_AUTO_ACK_COOLDOWN_MS = 12 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Server-written messages                                                     */
/* -------------------------------------------------------------------------- */

type SystemVars = Record<string, string | number | boolean>;

export type SupportAutoReplyDraft = {
  system_code: SupportChatSystemCode;
  /** English fallback stored as `body` for the admin inbox. */
  body: string;
  system_vars: SystemVars;
};

/** Snapshot fields a status answer may quote (the source record's own data). */
export type StatusAnswerSnapshot = {
  shop_name?: string | null;
  source_status?: string | null;
  occurred_at?: Date | string | null;
};

/**
 * The status labels a member may see. A missing-order claim reads Submitted,
 * Reviewing, Confirmed or Rejected (#3115, owner decision 2 Oct 2026, same as
 * the app); `pending` and `approved` stay for withdrawals and for answers
 * written before that. Any value not listed here is `unknown`, never a guess.
 */
const STATUS_KEYS = [
  'pending',
  'submitted',
  'reviewing',
  'confirmed',
  'approved',
  'rejected',
  'paid',
  'completed',
  'awaiting_payout_details',
  'returned',
  'unknown',
] as const;
type StatusKey = (typeof STATUS_KEYS)[number];

const MISSING_ORDER_STATUS_KEYS: Readonly<Record<string, StatusKey>> = {
  pending: 'submitted',
  under_review: 'reviewing',
  approved: 'confirmed',
  rejected: 'rejected',
};

const WITHDRAWAL_STATUS_KEYS: Readonly<Record<string, StatusKey>> = {
  pending: 'pending',
  awaiting_payout_details: 'awaiting_payout_details',
  approved: 'approved',
  paid: 'paid',
  completed: 'completed',
  rejected: 'rejected',
  // #3113: a confirmed bank transfer the bank sent back.
  returned: 'returned',
};

function statusKeyFor(
  type: SupportContextType,
  raw: string | null | undefined,
): StatusKey {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const table =
    type === 'missing_order'
      ? MISSING_ORDER_STATUS_KEYS
      : WITHDRAWAL_STATUS_KEYS;
  return Object.prototype.hasOwnProperty.call(table, value)
    ? table[value]
    : 'unknown';
}

function isStatusKey(value: unknown): value is StatusKey {
  return (
    typeof value === 'string' &&
    (STATUS_KEYS as readonly string[]).includes(value)
  );
}

type ReplyCopy = {
  ack: string;
  offline: string;
  hours: (window: string) => string;
  status: Record<StatusKey, string>;
  claimWithShop: (shop: string, date: string, status: string) => string;
  claim: (date: string, status: string) => string;
  withdrawal: (date: string, status: string) => string;
  couponHelp: string;
  closed: string;
  dateLocale: string;
};

const REPLY_COPY: Record<SupportCopyLocale, ReplyCopy> = {
  en: {
    ack: 'Thanks — your message is with our team.',
    offline: "We're offline right now.",
    hours: (window) => `Support hours: ${window}.`,
    status: {
      pending: 'Pending',
      submitted: 'Submitted',
      reviewing: 'Reviewing',
      confirmed: 'Confirmed',
      approved: 'Approved',
      rejected: 'Rejected',
      paid: 'Paid',
      completed: 'Completed',
      awaiting_payout_details: 'Payout details needed',
      returned: 'Returned by your bank',
      unknown: 'Status unavailable',
    },
    claimWithShop: (shop, date, status) =>
      `Claim for ${shop} on ${date}: ${status}.`,
    claim: (date, status) => `Claim on ${date}: ${status}.`,
    withdrawal: (date, status) => `Withdrawal on ${date}: ${status}.`,
    couponHelp:
      'Coupon questions: see the coupon section of our FAQs, or open My coupons.',
    closed: 'Conversation closed',
    dateLocale: 'en-GB',
  },
  th: {
    ack: 'ขอบคุณที่ติดต่อเรา ทีมงานได้รับข้อความของคุณแล้ว',
    offline: 'ขณะนี้อยู่นอกเวลาทำการ',
    // Thai separates sentences with a space and no full stop.
    hours: (window) => `เวลาทำการ: ${window}`,
    status: {
      pending: 'รอดำเนินการ',
      submitted: 'ส่งแล้ว',
      reviewing: 'กำลังตรวจสอบ',
      confirmed: 'ยืนยันแล้ว',
      approved: 'อนุมัติแล้ว',
      rejected: 'ถูกปฏิเสธ',
      paid: 'จ่ายแล้ว',
      completed: 'เสร็จสิ้น',
      awaiting_payout_details: 'ต้องการข้อมูลการรับเงิน',
      returned: 'ธนาคารตีกลับ',
      unknown: 'ไม่มีข้อมูลสถานะ',
    },
    claimWithShop: (shop, date, status) =>
      `คำขอเงินคืนของ ${shop} วันที่ ${date}: ${status}`,
    claim: (date, status) => `คำขอเงินคืนวันที่ ${date}: ${status}`,
    withdrawal: (date, status) => `การถอนเงินวันที่ ${date}: ${status}`,
    couponHelp:
      'คำถามเรื่องคูปอง: ดูหัวข้อคูปองในคำถามที่พบบ่อย หรือเปิดคูปองของฉัน',
    closed: 'ปิดการสนทนาแล้ว',
    dateLocale: 'th-TH',
  },
};

function asDate(value: Date | string | null | undefined): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function formatDate(value: Date | null, locale: SupportCopyLocale): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat(REPLY_COPY[locale].dateLocale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Bangkok',
  }).format(value);
}

function renderAck(vars: SystemVars, locale: SupportCopyLocale): string {
  const copy = REPLY_COPY[locale];
  const state = vars.hours;
  const window = parseSupportHoursValue({
    days:
      typeof vars.hours_days === 'string' ? vars.hours_days.split(',') : null,
    open: vars.hours_open,
    close: vars.hours_close,
  });
  if ((state !== 'open' && state !== 'offline') || !window) return copy.ack;
  const hoursLine = copy.hours(formatSupportHoursWindow(window, locale));
  return state === 'open'
    ? [copy.ack, hoursLine].join(' ')
    : [copy.ack, copy.offline, hoursLine].join(' ');
}

function renderStatusAnswer(
  vars: SystemVars,
  snapshot: StatusAnswerSnapshot | null | undefined,
  locale: SupportCopyLocale,
): string {
  const copy = REPLY_COPY[locale];
  const key = isStatusKey(vars.status_key) ? vars.status_key : 'unknown';
  const status = copy.status[key];
  const date = formatDate(asDate(snapshot?.occurred_at), locale);
  if (vars.context_type === 'withdrawal') return copy.withdrawal(date, status);
  const shop = snapshot?.shop_name?.trim();
  return shop
    ? copy.claimWithShop(shop, date, status)
    : copy.claim(date, status);
}

/**
 * The ack after a member's message puts the thread in the staff queue. Hours
 * copy only when configured; the window is captured in `system_vars` so the
 * row keeps saying what was true when it was written.
 */
export function buildAckReply(
  hours: SupportHours | null,
  now: Date,
): SupportAutoReplyDraft {
  const vars: SystemVars = hours
    ? {
        hours: isWithinSupportHours(hours, now) ? 'open' : 'offline',
        hours_days: hours.days.join(','),
        hours_open: hours.open,
        hours_close: hours.close,
      }
    : { hours: 'unset' };
  return { system_code: 'ack', body: renderAck(vars, 'en'), system_vars: vars };
}

/** "Claim for {shop} on {date}: Pending." — the source status only. */
export function buildStatusAnswer(
  type: SupportContextType,
  snapshot: StatusAnswerSnapshot,
): SupportAutoReplyDraft {
  const vars: SystemVars = {
    context_type: type,
    status_key: statusKeyFor(type, snapshot.source_status),
  };
  return {
    system_code: 'status_answer',
    body: renderStatusAnswer(vars, snapshot, 'en'),
    system_vars: vars,
  };
}

/** Static coupon help card; the app links it to `/faqs` and `/coupons`. */
export function buildCouponHelp(): SupportAutoReplyDraft {
  return {
    system_code: 'coupon_help',
    body: REPLY_COPY.en.couponHelp,
    system_vars: { topic: 'coupon' },
  };
}

/** Centred system line when a thread is closed. */
export function buildClosedLine(
  resolvedVia: SupportResolvedVia,
): SupportAutoReplyDraft {
  return {
    system_code: 'closed',
    body: REPLY_COPY.en.closed,
    system_vars: { resolved_via: resolvedVia },
  };
}

/**
 * Re-renders a server-written message in the reader's locale (English or
 * Thai; any other locale reads English). Unknown codes return null so the
 * caller falls back to the stored English body.
 */
export function renderSupportSystemBody(
  input: {
    systemCode: string | null | undefined;
    systemVars: Record<string, unknown> | null | undefined;
    snapshot?: StatusAnswerSnapshot | null;
  },
  locale: UserLocale,
): string | null {
  const vars = sanitizeVars(input.systemVars);
  const copyLocale = supportCopyLocale(locale);
  switch (input.systemCode) {
    case 'ack':
      return renderAck(vars, copyLocale);
    case 'status_answer':
      return renderStatusAnswer(vars, input.snapshot, copyLocale);
    case 'coupon_help':
      return REPLY_COPY[copyLocale].couponHelp;
    case 'closed':
      return REPLY_COPY[copyLocale].closed;
    default:
      return null;
  }
}

function sanitizeVars(value: Record<string, unknown> | null | undefined) {
  const out: SystemVars = {};
  if (!value || typeof value !== 'object') return out;
  for (const [key, entry] of Object.entries(value)) {
    if (
      typeof entry === 'string' ||
      typeof entry === 'number' ||
      typeof entry === 'boolean'
    ) {
      out[key] = entry;
    }
  }
  return out;
}
