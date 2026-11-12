/**
 * Server-side notification copy, per locale.
 *
 * This is the single source of truth for what a notification SAYS, in every
 * language we ship. The event catalog next door owns what a notification IS
 * (category, channels, opt-out rule); it delegates rendering here so email and
 * push cannot drift apart into two English-only string tables.
 *
 * Three rules this file exists to enforce:
 *  1. ENGLISH IS THE FLOOR. `en` is a total `Record` over every event key, so a
 *     missing key is a compile error, not a blank email. `th`/`vi` are
 *     `Partial` on purpose — a translation gap must degrade to English rather
 *     than block a money-path send.
 *  2. NEVER EMPTY, NEVER THROWS. `renderNotificationCopy` is called from inside
 *     `NotificationService.dispatch`, which must not throw and must not send an
 *     empty subject. Every path here resolves to real text.
 *  3. MONEY IS NOT TRANSLATED. Amounts and currency codes arrive pre-formatted
 *     from the caller that owns the rounding. Translations reposition them in
 *     the sentence; they never reformat, re-round, or re-symbol them.
 *
 * Terminology mirrors the customer app catalogs (packages/i18n/messages/*.json)
 * so the app and its notifications do not contradict each other. It is a mirror,
 * not an import: app code must never be pulled into the API.
 */

import {
  DEFAULT_USER_LOCALE,
  normalizeUserLocale,
  type UserLocale,
} from '@gogocash/contracts';

import { BANGKOK_UTC_OFFSET_MS } from 'src/utils/bangkok-day';

import type {
  NotificationEventKey,
  NotificationEventVars,
} from './notification-event.catalog';

export interface NotificationCopyEntry {
  readonly subject: (vars: NotificationEventVars) => string;
  readonly lines: (vars: NotificationEventVars) => readonly string[];
  /**
   * Fine print that REPLACES the shared one ("email notifications are switched
   * on for your account"), in the HTML and in the plain text. Only an event
   * sent whether or not the member switched email notifications on needs one,
   * because the shared line says they are on. Today that is the welcome
   * (#5726 slice 5.6); the always-sent security and payout-details emails still
   * carry the shared line, which a later copy pass owns.
   */
  readonly finePrint?: string;
}

/** A complete locale: every event key has copy. Only `en` is required to be one. */
export type NotificationLocaleCopy = Record<
  NotificationEventKey,
  NotificationCopyEntry
>;

export interface RenderedPushCopy {
  readonly title: string;
  readonly body: string;
}

export interface RenderedNotificationCopy {
  /**
   * The locale the copy was actually rendered in. Differs from the requested
   * locale when a key is untranslated and fell back to English — callers log
   * this rather than assuming the request was honoured.
   */
  readonly locale: UserLocale;
  readonly subject: string;
  /** Body lines, empties already filtered. The email HTML is built from these. */
  readonly lines: readonly string[];
  /**
   * The event's own fine print, in the locale it rendered in, or absent when
   * the event uses the shared opt-out sign-off. The email layer prints it in
   * place of the shared line.
   */
  readonly finePrint?: string;
  /**
   * Plain-text body: `lines` plus the localized sign-off (or the event's own
   * `finePrint`), newline joined.
   */
  readonly text: string;
  /** Same copy shaped for a push payload. Phase 3 consumes this; no sign-off. */
  readonly push: RenderedPushCopy;
}

/* -------------------------------------------------------------------------- */
/* Shared value helpers                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Whether the friend-joined message may promise the inviter a cash share
 * (#3101). Only the exact value the sender writes counts, so a missing, blank
 * or mistyped selector sends the version that promises nothing.
 */
function promisesInviterCash(vars: NotificationEventVars): boolean {
  return vars.inviterReward === 'cash';
}

/**
 * Whether the tracked notice says the cashback becomes withdrawable once the
 * store has paid GoGoCash rather than once it confirms the order (#3107
 * paid-only). Only the exact value the sender writes counts, so a missing or
 * mistyped selector keeps today's sentence.
 */
function withdrawableOncePaid(vars: NotificationEventVars): boolean {
  return vars.withdrawableWhen === 'partner_paid';
}

/**
 * "25.00 USDT" — the amount and currency exactly as the caller formatted them.
 *
 * Only the no-amount fallback is localized. Translating the number itself (Thai
 * digits, comma/period swaps, re-rounding) is forbidden: the money path owns
 * that string and the email must match the ledger character for character.
 */
function money(vars: NotificationEventVars, absent: string): string {
  const amount = vars.amount?.trim();
  const currency = vars.currency?.trim();
  if (!amount) return absent;
  return currency ? `${amount} ${currency}` : amount;
}

function referenceLine(
  vars: NotificationEventVars,
  label: string,
): readonly string[] {
  const reference = vars.reference?.trim();
  return reference ? [`${label}: ${reference}`] : [];
}

/**
 * Words around an optional amount, with no doubled space when the caller sent
 * none (18B, #4812): "Your 25.00 THB Referral bonus was taken back", or "Your
 * Referral bonus was taken back".
 */
function aroundMoney(
  vars: NotificationEventVars,
  before: string,
  after: string,
): string {
  return [before, money(vars, ''), after].filter(Boolean).join(' ');
}

/**
 * The payout-details deadline as a day, in the reader's language (#3473).
 *
 * The format is the app's member date format (`formatDayIn` in
 * `apps/app/src/i18n/dateLocale.ts`): day, short month, year, written out in
 * `bangkokDayIn` below rather than read from the runtime's ICU data (#5722).
 * Read on the Bangkok calendar, because a deadline is a Bangkok day and this
 * server runs in UTC. Undefined when the instant is missing or unreadable, and
 * the copy then says "within 15 days" instead of a date.
 */
function dueDayIn(
  vars: NotificationEventVars,
  locale: UserLocale,
): string | undefined {
  const raw = vars.dueAt?.trim();
  if (!raw) return undefined;
  const clock = readBangkokClock(new Date(raw));
  return clock ? bangkokDayIn(clock, locale) : undefined;
}
const enDueDay = (vars: NotificationEventVars) => dueDayIn(vars, 'en');
const thDueDay = (vars: NotificationEventVars) => dueDayIn(vars, 'th');
const viDueDay = (vars: NotificationEventVars) => dueDayIn(vars, 'vi');

/**
 * When a security event happened, in the reader's language (#5722).
 *
 * Senders pass one ISO-8601 instant, like `dueAt`, and each locale formats it:
 * the member day format above, the 24-hour time and Bangkok's zone ("GMT+7"),
 * read on the Bangkok clock. Thai and Vietnamese members live on that clock,
 * so a 23:30 UTC sign-in reads as 06:30 the next morning, the time they saw on
 * their phone.
 *
 * Rows written before #5722 carry "2026-11-07 03:12 UTC", which parses to the
 * same instant, so the Activity feed re-renders them on the Bangkok clock too.
 * A value that is not a time is printed as sent, never as "Invalid Date"; an
 * absent one is empty, and the copy drops the line.
 */
function occurredAtIn(vars: NotificationEventVars, locale: UserLocale): string {
  const raw = vars.occurredAt?.trim();
  if (!raw) return '';
  const clock = readBangkokClock(new Date(raw));
  return clock ? bangkokMomentIn(clock, locale) : raw;
}
const enOccurredAt = (vars: NotificationEventVars) => occurredAtIn(vars, 'en');
const thOccurredAt = (vars: NotificationEventVars) => occurredAtIn(vars, 'th');
const viOccurredAt = (vars: NotificationEventVars) => occurredAtIn(vars, 'vi');

/**
 * An instant read on the Bangkok clock. Thailand has no DST, so Bangkok is
 * UTC+7 all year, and the reading needs no time-zone data.
 */
interface BangkokClockReading {
  readonly day: number;
  /** 0 for January. */
  readonly monthIndex: number;
  /** Gregorian (CE). */
  readonly year: number;
  /** 24-hour "HH:mm". */
  readonly time: string;
}

/** Undefined for an unreadable instant, so the copy never prints "NaN". */
function readBangkokClock(at: Date): BangkokClockReading | undefined {
  const bangkok = new Date(at.getTime() + BANGKOK_UTC_OFFSET_MS);
  if (Number.isNaN(bangkok.getTime())) return undefined;
  const twoDigits = (value: number) => String(value).padStart(2, '0');
  return {
    day: bangkok.getUTCDate(),
    monthIndex: bangkok.getUTCMonth(),
    year: bangkok.getUTCFullYear(),
    time: `${twoDigits(bangkok.getUTCHours())}:${twoDigits(bangkok.getUTCMinutes())}`,
  };
}

/**
 * The member date format, written out here rather than read from the
 * runtime's ICU data with `toLocaleString` (#5722 review round 1). ICU output
 * changes between Node releases: Node 26.5.1 (CI and the API image) prints the
 * Thai time as "06:30 GMT+7" and Node 26.13 as "06:30 น. GMT+7", so member copy
 * followed whichever Node the server ran. The day format is what the app's
 * `formatDayIn` (`apps/app/src/i18n/dateLocale.ts`) shows: en-GB "7 Nov 2026"
 * (CLDR spells September "Sept"), th-TH "7 พ.ย. 2569" (Buddhist year) and
 * vi-VN "7 thg 11, 2026".
 */
const SHORT_MONTHS: Readonly<Record<'en' | 'th', readonly string[]>> = {
  en: [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sept',
    'Oct',
    'Nov',
    'Dec',
  ],
  th: [
    'ม.ค.',
    'ก.พ.',
    'มี.ค.',
    'เม.ย.',
    'พ.ค.',
    'มิ.ย.',
    'ก.ค.',
    'ส.ค.',
    'ก.ย.',
    'ต.ค.',
    'พ.ย.',
    'ธ.ค.',
  ],
};

/** The Buddhist Era year Thai dates use is the Gregorian year plus 543. */
const BUDDHIST_ERA_OFFSET = 543;

/** Bangkok's zone as members see it next to a time. */
const BANGKOK_ZONE_LABEL = 'GMT+7';

function bangkokDayIn(clock: BangkokClockReading, locale: UserLocale): string {
  const { day, monthIndex, year } = clock;
  switch (locale) {
    case 'th':
      return `${day} ${SHORT_MONTHS.th[monthIndex]} ${year + BUDDHIST_ERA_OFFSET}`;
    case 'vi':
      return `${day} thg ${monthIndex + 1}, ${year}`;
    default:
      return `${day} ${SHORT_MONTHS.en[monthIndex]} ${year}`;
  }
}

/**
 * The day, the time and the zone, in each language's order: "7 Nov 2026,
 * 06:30 GMT+7", "7 พ.ย. 2569 06:30 น. GMT+7" and "06:30 GMT+7 7 thg 11, 2026".
 */
function bangkokMomentIn(
  clock: BangkokClockReading,
  locale: UserLocale,
): string {
  const day = bangkokDayIn(clock, locale);
  switch (locale) {
    case 'th':
      return `${day} ${clock.time} น. ${BANGKOK_ZONE_LABEL}`;
    case 'vi':
      return `${clock.time} ${BANGKOK_ZONE_LABEL} ${day}`;
    default:
      return `${day}, ${clock.time} ${BANGKOK_ZONE_LABEL}`;
  }
}

/** "When: …" in the reader's words, or nothing when the sender gave no time. */
function whenLine(label: string, at: string): string {
  return at ? `${label}: ${at}` : '';
}

/* -------------------------------------------------------------------------- */
/* English — the floor                                                         */
/* -------------------------------------------------------------------------- */

const enMoney = (vars: NotificationEventVars) => money(vars, 'your balance');
const enReference = (vars: NotificationEventVars) =>
  referenceLine(vars, 'Reference');

const en: NotificationLocaleCopy = {
  // #2588 — every member email follows the same order: what happened, what it
  // means for their money, and what (if anything) they should do next. Detail
  // rows (method, reference) come last because they are only read when
  // something looks wrong. Keep th and vi in step with this shape. The same
  // lines also go out as push and LINE text, so a next step never says
  // "email"; it says "we will let you know".
  'cashback.tracked': {
    subject: (vars) => `We tracked ${enMoney(vars)} cashback on your purchase`,
    lines: (vars) => [
      `We tracked your purchase at ${vars.merchant?.trim() || 'a partner store'}. ${enMoney(vars)} cashback is now pending.`,
      withdrawableOncePaid(vars)
        ? 'Pending means the store still has to confirm your order and pay GoGoCash for it. Once the store has paid, the cashback moves to your withdrawable balance. Cancelled, refunded or returned orders do not earn cashback.'
        : 'Pending means the store still has to confirm your order. Once it does, the cashback moves to your withdrawable balance. Cancelled, refunded or returned orders do not earn cashback.',
      'You do not need to do anything. We will let you know when it is confirmed.',
      ...enReference(vars),
    ],
  },
  // #3107: nothing sends this notice today (#4158 removed the purchase
  // payout's sender). A new sender must send it only when
  // `isConfirmedConversion(row, resolvePaidOnlyWithdrawFrom())` first turns
  // true, so that under paid-only it waits for the partner's payment.
  'cashback.confirmed': {
    subject: (vars) => `Your ${enMoney(vars)} cashback is confirmed`,
    lines: (vars) => [
      `${vars.merchant?.trim() || 'The store'} confirmed your order, so ${enMoney(vars)} cashback is now confirmed.`,
      'It has been added to your withdrawable balance.',
      'To cash it out, open Withdraw in the GoGoCash app.',
      ...enReference(vars),
    ],
  },
  'withdrawal.requested': {
    subject: (vars) => `We received your ${enMoney(vars)} withdrawal request`,
    lines: (vars) => [
      `We received your request to withdraw ${enMoney(vars)}.`,
      'Our team checks each request before sending the money.',
      'You do not need to do anything. We will let you know when it is paid, or if there is a problem.',
      `Payout method: ${vars.method?.trim() || 'the method on your account'}`,
      ...enReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `Your ${enMoney(vars)} withdrawal is approved`,
    lines: (vars) => [
      `We approved your request to withdraw ${enMoney(vars)}.`,
      'The money is now being sent to your payout account.',
      'You do not need to do anything. We will let you know once it has been paid.',
      ...enReference(vars),
    ],
  },
  'withdrawal.paid': {
    subject: (vars) => `We paid out your ${enMoney(vars)} withdrawal`,
    lines: (vars) => [
      `We sent ${enMoney(vars)} to your payout account.`,
      'Your withdrawal is complete.',
      'If you cannot see the money, check your payout details in the GoGoCash app, then contact support and quote the reference below.',
      `Payout method: ${vars.method?.trim() || 'the method on your account'}`,
      ...enReference(vars),
    ],
  },
  'withdrawal.rejected': {
    subject: (vars) =>
      `Your ${enMoney(vars)} withdrawal could not be completed`,
    lines: (vars) => [
      `We could not complete your request to withdraw ${enMoney(vars)}.`,
      `Reason: ${vars.reason?.trim() || 'the payout could not be verified'}.`,
      'Your balance was not reduced, so the money is still yours.',
      'Check your payout details in the GoGoCash app and request the withdrawal again. If it fails again, contact support and quote the reference below.',
      ...enReference(vars),
    ],
  },
  // #3113. No reason slot on purpose: the return reason is admin-only.
  'withdrawal.returned': {
    subject: (vars) =>
      `Your ${enMoney(vars)} withdrawal came back from your bank`,
    lines: (vars) => [
      `Your bank sent back the ${enMoney(vars)} we transferred to your payout account.`,
      'The full amount, including the withdrawal fee, is back in your GoGoCash balance.',
      'Update your bank details in the GoGoCash app, then request the withdrawal again.',
      ...enReference(vars),
    ],
  },
  // #3473. The request is still open: the member has a deadline, and the money
  // stays reserved until then. Without a usable deadline the copy says 15 days.
  'withdrawal.payout_details_requested': {
    subject: (vars) => {
      const due = enDueDay(vars);
      return due
        ? `Update your bank details by ${due}`
        : 'Update your bank details to keep your withdrawal';
    },
    lines: (vars) => {
      const due = enDueDay(vars);
      return [
        `We need updated bank details before we can send your ${enMoney(vars)} withdrawal.`,
        due
          ? `Please update them in the GoGoCash app by ${due}.`
          : 'Please update them in the GoGoCash app within 15 days.',
        'Until then, the money stays reserved for this withdrawal, so it cannot be withdrawn twice.',
        'If the details are not updated in time, the request ends and the full amount, including the withdrawal fee, goes back to your GoGoCash balance.',
        ...enReference(vars),
      ];
    },
  },
  // #3473: the day-12 reminder. It repeats the deadline and what happens after
  // it, in the first notice's words. It is only sent with a deadline; the
  // fallback keeps it readable without one.
  'withdrawal.payout_details_reminder': {
    subject: (vars) => {
      const due = enDueDay(vars);
      return due
        ? `Reminder: update your bank details by ${due}`
        : 'Reminder: update your bank details for your withdrawal';
    },
    lines: (vars) => {
      const due = enDueDay(vars);
      return [
        `Your ${enMoney(vars)} withdrawal is still waiting for updated bank details.`,
        due
          ? `Please update them in the GoGoCash app by ${due}.`
          : 'Please update them in the GoGoCash app as soon as you can.',
        'If the details are not updated in time, the request ends and the full amount, including the withdrawal fee, goes back to your GoGoCash balance.',
        ...enReference(vars),
      ];
    },
  },
  // #3473. The request ended at its deadline; the money is back in the balance.
  'withdrawal.payout_details_expired': {
    subject: (vars) => `Your ${enMoney(vars)} withdrawal has ended`,
    lines: (vars) => [
      `We did not receive updated bank details for your ${enMoney(vars)} withdrawal within 15 days, so the request has ended.`,
      'The full amount, including the withdrawal fee, is back in your GoGoCash balance.',
      'To withdraw, update your bank details in the GoGoCash app and request the withdrawal again.',
      ...enReference(vars),
    ],
  },
  'quest.points_earned': {
    subject: (vars) => `You earned ${vars.points?.trim() || 'new'} points`,
    lines: (vars) => [
      `You completed ${vars.questName?.trim() || 'a quest'}.`,
      `Points added to your balance: ${vars.points?.trim() || 'see your balance'}.`,
      'Open Quest in the GoGoCash app to see your points and your next quest.',
      ...enReference(vars),
    ],
  },
  // #2588 — the phone-verification gate belonged to the flat 50-point signup
  // row, which was deleted with the flat bonus. `resolveReferrerId` reads
  // `User.referred_by`, which carries no such gate, so the old sentence named a
  // condition nothing checks and made the bonus sound further away than it is.
  //
  // #3101 — the share is promised only for a friend who earns the inviter one
  // (see `promisesInviterCash`). Every other friend gets a sentence with no
  // money and no points in it: quest points, when a quest pays them, arrive
  // in their own `quest.points_earned` message once they are credited.
  'referral.friend_joined': {
    subject: () => 'Your friend joined GoGoCash',
    lines: (vars) => [
      'Someone you invited just created their account.',
      promisesInviterCash(vars)
        ? 'You earn your share once they shop and their cashback is approved by the store.'
        : 'Open the GoGoCash app to see the friends who joined with your invite.',
      ...enReference(vars),
    ],
  },
  // #2588 — CASH, not points. `creditReferrerCash` credits the inviter's
  // withdrawable wallet; points are a quest score and a different system.
  'referral.bonus_credited': {
    subject: (vars) => `Your referral earned you ${enMoney(vars)} cashback`,
    lines: (vars) => [
      'A friend you referred just earned cashback, so we credited your share.',
      `Added to your withdrawable balance: ${enMoney(vars)}.`,
      ...enReference(vars),
    ],
  },
  // 18B (#4812): what happened, what it means for the balance, then that there
  // is nothing to do. It says "Referral bonus", never the friend's shop, never
  // points, and never asks for money back.
  'referral.bonus_taken_back': {
    subject: (vars) =>
      aroundMoney(vars, 'Your', 'Referral bonus was taken back'),
    lines: (vars) => [
      `Your friend's purchase that earned this Referral bonus was cancelled, refunded or reversed, so we took back ${money(vars, 'the bonus')} from your GoGoCash balance.`,
      'If your balance was less than this amount, the rest comes off your next cashback; you never pay anything back.',
      'You do not need to do anything.',
      ...enReference(vars),
    ],
  },
  'referral.bonus_restored': {
    subject: (vars) =>
      aroundMoney(vars, 'Your', 'Referral bonus was given back'),
    lines: (vars) => [
      `Your friend's purchase that earned this Referral bonus was confirmed again, so we gave back ${money(vars, 'the bonus')}.`,
      'It is back in your GoGoCash balance.',
      'You do not need to do anything.',
      ...enReference(vars),
    ],
  },
  'security.email_changed': {
    subject: () => 'Your GoGoCash account email was changed',
    lines: (vars) => [
      'This address is now the verified email on your GoGoCash account.',
      whenLine('When', enOccurredAt(vars)),
      'If you did not make this change, contact support immediately — someone else may have access to your account.',
    ],
  },
  'security.new_sign_in': {
    subject: () => 'New sign-in to your GoGoCash account',
    lines: (vars) => [
      'Your account was signed in to.',
      vars.detail?.trim() ? `Details: ${vars.detail.trim()}` : '',
      whenLine('When', enOccurredAt(vars)),
      'If this was not you, change your sign-in method and contact support.',
    ],
  },
  // #5726 slice 5.6. No amounts, offers or buttons: it confirms the address
  // and says which emails to expect, and every statement matches what the
  // system does (security alerts and bank-details deadlines are always sent;
  // cashback emails need the member's own switch).
  'account.welcome': {
    subject: () => 'Welcome to GoGoCash',
    lines: () => [
      'Your email address is now verified on your GoGoCash account.',
      'We will email you about important things on your account, such as security alerts and deadlines to update your bank details.',
      'Other emails, such as cashback updates, are your choice. You can turn them on or off any time in Account Settings.',
      'If you did not verify this email address, contact support.',
    ],
    finePrint:
      'You are receiving this one-time email because you verified your email address on your GoGoCash account.',
  },
};

/* -------------------------------------------------------------------------- */
/* Thai                                                                        */
/* -------------------------------------------------------------------------- */

const thMoney = (vars: NotificationEventVars) => money(vars, 'ยอดเงินของคุณ');
const thReference = (vars: NotificationEventVars) =>
  referenceLine(vars, 'เลขอ้างอิง');

const th: Partial<NotificationLocaleCopy> = {
  'cashback.tracked': {
    subject: (vars) => `เราบันทึกเงินคืน ${thMoney(vars)} จากการซื้อของคุณแล้ว`,
    lines: (vars) => [
      `เราบันทึกการซื้อของคุณที่ ${vars.merchant?.trim() || 'ร้านค้าพันธมิตร'} แล้ว เงินคืน ${thMoney(vars)} อยู่ระหว่างรอดำเนินการ`,
      withdrawableOncePaid(vars)
        ? 'รอดำเนินการหมายความว่าร้านค้ายังต้องยืนยันคำสั่งซื้อของคุณและชำระเงินให้ GoGoCash เมื่อร้านค้าชำระเงินแล้ว เงินคืนจะเข้าสู่ยอดที่ถอนได้ของคุณ คำสั่งซื้อที่ถูกยกเลิก คืนเงิน หรือส่งคืนจะไม่ได้รับเงินคืน'
        : 'รอดำเนินการหมายความว่าร้านค้ายังต้องยืนยันคำสั่งซื้อของคุณ เมื่อยืนยันแล้ว เงินคืนจะเข้าสู่ยอดที่ถอนได้ของคุณ คำสั่งซื้อที่ถูกยกเลิก คืนเงิน หรือส่งคืนจะไม่ได้รับเงินคืน',
      'คุณไม่ต้องทำอะไรเพิ่ม เราจะแจ้งให้ทราบเมื่อเงินคืนได้รับการยืนยัน',
      ...thReference(vars),
    ],
  },
  'cashback.confirmed': {
    subject: (vars) => `เงินคืน ${thMoney(vars)} ของคุณได้รับการยืนยันแล้ว`,
    lines: (vars) => [
      `${vars.merchant?.trim() || 'ร้านค้า'} ยืนยันคำสั่งซื้อของคุณแล้ว เงินคืน ${thMoney(vars)} จึงได้รับการยืนยัน`,
      'ยอดนี้ถูกเพิ่มเข้ายอดที่ถอนได้ของคุณแล้ว',
      'หากต้องการถอนเงิน เปิดเมนูถอนเงินในแอป GoGoCash',
      ...thReference(vars),
    ],
  },
  'withdrawal.requested': {
    subject: (vars) => `เราได้รับคำขอถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
    lines: (vars) => [
      `เราได้รับคำขอถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
      'ทีมงานจะตรวจสอบทุกคำขอก่อนโอนเงิน',
      'คุณไม่ต้องทำอะไรเพิ่ม เราจะแจ้งให้คุณทราบเมื่อโอนเงินแล้ว หรือหากมีปัญหา',
      `วิธีรับเงิน: ${vars.method?.trim() || 'วิธีที่ตั้งไว้ในบัญชีของคุณ'}`,
      ...thReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `อนุมัติการถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
    lines: (vars) => [
      `เราอนุมัติคำขอถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
      'กำลังโอนเงินไปยังบัญชีรับเงินของคุณ',
      'คุณไม่ต้องทำอะไรเพิ่ม เราจะแจ้งให้คุณทราบเมื่อโอนเงินเรียบร้อยแล้ว',
      ...thReference(vars),
    ],
  },
  'withdrawal.paid': {
    subject: (vars) => `เราโอนเงินที่ถอน ${thMoney(vars)} ให้คุณแล้ว`,
    lines: (vars) => [
      `เราโอนเงิน ${thMoney(vars)} ไปยังบัญชีรับเงินของคุณแล้ว`,
      'การถอนเงินของคุณเสร็จสมบูรณ์',
      'หากยังไม่เห็นเงินเข้า โปรดตรวจสอบข้อมูลบัญชีรับเงินในแอป GoGoCash แล้วติดต่อฝ่ายสนับสนุนพร้อมแจ้งเลขอ้างอิงด้านล่าง',
      `วิธีรับเงิน: ${vars.method?.trim() || 'วิธีที่ตั้งไว้ในบัญชีของคุณ'}`,
      ...thReference(vars),
    ],
  },
  'withdrawal.rejected': {
    subject: (vars) => `ไม่สามารถดำเนินการถอนเงิน ${thMoney(vars)} ของคุณได้`,
    lines: (vars) => [
      `เราไม่สามารถดำเนินการคำขอถอนเงิน ${thMoney(vars)} ของคุณได้`,
      `เหตุผล: ${vars.reason?.trim() || 'ไม่สามารถตรวจสอบการโอนเงินได้'}`,
      'ยอดเงินของคุณไม่ถูกหัก เงินจำนวนนี้ยังเป็นของคุณ',
      'โปรดตรวจสอบข้อมูลบัญชีรับเงินในแอป GoGoCash แล้วส่งคำขอถอนเงินอีกครั้ง หากยังไม่สำเร็จ โปรดติดต่อฝ่ายสนับสนุนพร้อมแจ้งเลขอ้างอิงด้านล่าง',
      ...thReference(vars),
    ],
  },
  'withdrawal.returned': {
    subject: (vars) => `ยอดถอน ${thMoney(vars)} ของคุณถูกธนาคารตีกลับ`,
    lines: (vars) => [
      `ธนาคารตีกลับเงิน ${thMoney(vars)} ที่เราโอนเข้าบัญชีรับเงินของคุณ`,
      'ยอดเต็มจำนวน รวมค่าธรรมเนียมการถอน ได้คืนเข้ายอดเงิน GoGoCash ของคุณแล้ว',
      'อัปเดตข้อมูลบัญชีธนาคารในแอป GoGoCash แล้วส่งคำขอถอนเงินอีกครั้ง',
      ...thReference(vars),
    ],
  },
  // #3473: see the English entry. The date is the Thai member format (Buddhist
  // year, as the app shows it).
  'withdrawal.payout_details_requested': {
    subject: (vars) => {
      const due = thDueDay(vars);
      return due
        ? `อัปเดตข้อมูลบัญชีธนาคารภายในวันที่ ${due}`
        : 'อัปเดตข้อมูลบัญชีธนาคารสำหรับคำขอถอนเงินของคุณ';
    },
    lines: (vars) => {
      const due = thDueDay(vars);
      return [
        `เรายังต้องใช้ข้อมูลบัญชีธนาคารที่อัปเดตแล้ว ก่อนที่เราจะโอนเงินที่ถอน ${thMoney(vars)} ให้คุณ`,
        due
          ? `โปรดอัปเดตข้อมูลในแอป GoGoCash ภายในวันที่ ${due}`
          : 'โปรดอัปเดตข้อมูลในแอป GoGoCash ภายใน 15 วัน',
        'ระหว่างนี้ เงินจำนวนนี้ยังถูกพักไว้สำหรับคำขอถอนเงินนี้ จึงไม่สามารถถอนซ้ำได้',
        'หากไม่อัปเดตทันเวลา คำขอจะสิ้นสุดลง และยอดเต็มจำนวน รวมค่าธรรมเนียมการถอน จะถูกคืนเข้ายอดเงิน GoGoCash ของคุณ',
        ...thReference(vars),
      ];
    },
  },
  // #3473: see the English entry.
  'withdrawal.payout_details_reminder': {
    subject: (vars) => {
      const due = thDueDay(vars);
      return due
        ? `เตือนความจำ: อัปเดตข้อมูลบัญชีธนาคารภายในวันที่ ${due}`
        : 'เตือนความจำ: อัปเดตข้อมูลบัญชีธนาคารสำหรับคำขอถอนเงินของคุณ';
    },
    lines: (vars) => {
      const due = thDueDay(vars);
      return [
        `คำขอถอนเงิน ${thMoney(vars)} ของคุณยังรอข้อมูลบัญชีธนาคารที่อัปเดตแล้ว`,
        due
          ? `โปรดอัปเดตข้อมูลในแอป GoGoCash ภายในวันที่ ${due}`
          : 'โปรดอัปเดตข้อมูลในแอป GoGoCash โดยเร็วที่สุด',
        'หากไม่อัปเดตทันเวลา คำขอจะสิ้นสุดลง และยอดเต็มจำนวน รวมค่าธรรมเนียมการถอน จะถูกคืนเข้ายอดเงิน GoGoCash ของคุณ',
        ...thReference(vars),
      ];
    },
  },
  'withdrawal.payout_details_expired': {
    subject: (vars) => `คำขอถอนเงิน ${thMoney(vars)} ของคุณสิ้นสุดลงแล้ว`,
    lines: (vars) => [
      `เราไม่ได้รับข้อมูลบัญชีธนาคารที่อัปเดตแล้วสำหรับคำขอถอนเงิน ${thMoney(vars)} ภายใน 15 วัน คำขอนี้จึงสิ้นสุดลง`,
      'ยอดเต็มจำนวน รวมค่าธรรมเนียมการถอน ได้คืนเข้ายอดเงิน GoGoCash ของคุณแล้ว',
      'หากต้องการถอนเงิน โปรดอัปเดตข้อมูลบัญชีธนาคารในแอป GoGoCash แล้วส่งคำขอถอนเงินอีกครั้ง',
      ...thReference(vars),
    ],
  },
  'quest.points_earned': {
    subject: (vars) => `คุณได้รับ ${vars.points?.trim() || 'คะแนนใหม่'} คะแนน`,
    lines: (vars) => [
      vars.questName?.trim()
        ? `คุณทำภารกิจ ${vars.questName.trim()} สำเร็จแล้ว`
        : 'คุณทำภารกิจสำเร็จแล้ว',
      `คะแนนที่เพิ่มเข้ายอดของคุณ: ${vars.points?.trim() || 'ดูได้ที่ยอดคะแนนของคุณ'}`,
      'เปิดเมนู Quest ในแอป GoGoCash เพื่อดูคะแนนและภารกิจถัดไปของคุณ',
      ...thReference(vars),
    ],
  },
  'referral.friend_joined': {
    subject: () => 'เพื่อนของคุณเข้าร่วม GoGoCash แล้ว',
    lines: (vars) => [
      'เพื่อนที่คุณชวนเพิ่งสมัครบัญชีเรียบร้อยแล้ว',
      promisesInviterCash(vars)
        ? 'คุณจะได้รับส่วนแบ่งเมื่อเพื่อนช้อปและร้านค้าอนุมัติเงินคืนของเขา'
        : 'เปิดแอป GoGoCash เพื่อดูเพื่อนที่สมัครผ่านคำเชิญของคุณ',
      ...thReference(vars),
    ],
  },
  'referral.bonus_credited': {
    subject: (vars) => `การแนะนำเพื่อนทำให้คุณได้รับเงินคืน ${thMoney(vars)}`,
    lines: (vars) => [
      'เพื่อนที่คุณแนะนำเพิ่งได้รับเงินคืน เราจึงเพิ่มส่วนแบ่งของคุณให้แล้ว',
      `เพิ่มเข้ายอดที่ถอนได้: ${thMoney(vars)}`,
      ...thReference(vars),
    ],
  },
  // 18B (#4812): see the English entry. Not yet reviewed by a Thai speaker.
  'referral.bonus_taken_back': {
    subject: (vars) =>
      aroundMoney(vars, 'โบนัสแนะนำเพื่อน', 'ของคุณถูกเรียกคืน'),
    lines: (vars) => [
      `การซื้อของเพื่อนที่ทำให้คุณได้รับโบนัสแนะนำเพื่อนนี้ถูกยกเลิก คืนเงิน หรือย้อนกลับ เราจึงเรียกคืน ${money(vars, 'โบนัสนี้')} จากยอดเงิน GoGoCash ของคุณ`,
      'หากยอดเงินของคุณน้อยกว่านี้ ส่วนที่เหลือจะหักจากเงินคืนครั้งถัดไปของคุณ คุณไม่ต้องจ่ายเงินใดๆ ทั้งสิ้น',
      'คุณไม่ต้องทำอะไรเพิ่ม',
      ...thReference(vars),
    ],
  },
  'referral.bonus_restored': {
    subject: (vars) =>
      aroundMoney(vars, 'โบนัสแนะนำเพื่อน', 'ของคุณได้รับคืนแล้ว'),
    lines: (vars) => [
      `การซื้อของเพื่อนที่ทำให้คุณได้รับโบนัสแนะนำเพื่อนนี้ได้รับการยืนยันอีกครั้ง เราจึงคืน ${money(vars, 'โบนัสนี้')} ให้คุณ`,
      'ยอดนี้กลับเข้ายอดเงิน GoGoCash ของคุณแล้ว',
      'คุณไม่ต้องทำอะไรเพิ่ม',
      ...thReference(vars),
    ],
  },
  'security.email_changed': {
    subject: () => 'อีเมลของบัญชี GoGoCash ของคุณถูกเปลี่ยนแปลง',
    lines: (vars) => [
      'อีเมลนี้เป็นอีเมลที่ยืนยันแล้วของบัญชี GoGoCash ของคุณ',
      whenLine('เมื่อ', thOccurredAt(vars)),
      'หากคุณไม่ได้ทำการเปลี่ยนแปลงนี้ กรุณาติดต่อฝ่ายช่วยเหลือทันที อาจมีผู้อื่นเข้าถึงบัญชีของคุณ',
    ],
  },
  'security.new_sign_in': {
    subject: () => 'มีการเข้าสู่ระบบบัญชี GoGoCash ของคุณ',
    lines: (vars) => [
      'มีการเข้าสู่ระบบบัญชีของคุณ',
      vars.detail?.trim() ? `รายละเอียด: ${vars.detail.trim()}` : '',
      whenLine('เมื่อ', thOccurredAt(vars)),
      'หากไม่ใช่คุณ กรุณาเปลี่ยนวิธีเข้าสู่ระบบและติดต่อฝ่ายช่วยเหลือ',
    ],
  },
  'account.welcome': {
    subject: () => 'ยินดีต้อนรับสู่ GoGoCash',
    lines: () => [
      'อีเมลของคุณได้รับการยืนยันในบัญชี GoGoCash เรียบร้อยแล้ว',
      'เราจะส่งอีเมลแจ้งเรื่องสำคัญของบัญชีให้คุณ เช่น การแจ้งเตือนด้านความปลอดภัยและกำหนดเวลาอัปเดตข้อมูลบัญชีธนาคาร',
      'อีเมลอื่น ๆ เช่น การอัปเดตเรื่องเงินคืน เป็นตัวเลือกของคุณ คุณเปิดหรือปิดได้ทุกเมื่อที่การตั้งค่าบัญชี',
      'หากคุณไม่ได้ยืนยันอีเมลนี้ กรุณาติดต่อฝ่ายช่วยเหลือ',
    ],
    finePrint:
      'คุณได้รับอีเมลฉบับนี้เพียงครั้งเดียว เพราะคุณยืนยันอีเมลของบัญชี GoGoCash ของคุณ',
  },
};

/* -------------------------------------------------------------------------- */
/* Vietnamese                                                                  */
/* -------------------------------------------------------------------------- */

const viMoney = (vars: NotificationEventVars) => money(vars, 'số dư của bạn');
const viReference = (vars: NotificationEventVars) =>
  referenceLine(vars, 'Mã tham chiếu');

const vi: Partial<NotificationLocaleCopy> = {
  'cashback.tracked': {
    subject: (vars) =>
      `Đã ghi nhận ${viMoney(vars)} hoàn tiền cho đơn hàng của bạn`,
    lines: (vars) => [
      `Chúng tôi đã ghi nhận đơn hàng của bạn tại ${vars.merchant?.trim() || 'cửa hàng đối tác'}. Khoản hoàn tiền ${viMoney(vars)} đang chờ xử lý.`,
      withdrawableOncePaid(vars)
        ? 'Chờ xử lý nghĩa là cửa hàng vẫn cần xác nhận đơn hàng của bạn và thanh toán cho GoGoCash. Khi cửa hàng đã thanh toán, khoản hoàn tiền sẽ chuyển vào số dư có thể rút của bạn. Đơn hàng bị hủy, hoàn tiền hoặc trả lại sẽ không được hoàn tiền.'
        : 'Chờ xử lý nghĩa là cửa hàng vẫn cần xác nhận đơn hàng của bạn. Khi được xác nhận, khoản hoàn tiền sẽ chuyển vào số dư có thể rút của bạn. Đơn hàng bị hủy, hoàn tiền hoặc trả lại sẽ không được hoàn tiền.',
      'Bạn không cần làm gì thêm. Chúng tôi sẽ báo cho bạn khi khoản này được xác nhận.',
      ...viReference(vars),
    ],
  },
  'cashback.confirmed': {
    subject: (vars) =>
      `Khoản hoàn tiền ${viMoney(vars)} của bạn đã được xác nhận`,
    lines: (vars) => [
      `${vars.merchant?.trim() || 'Cửa hàng'} đã xác nhận đơn hàng của bạn, nên khoản hoàn tiền ${viMoney(vars)} đã được xác nhận.`,
      'Khoản này đã được cộng vào số dư có thể rút của bạn.',
      'Để rút tiền, hãy mở mục Rút tiền trong ứng dụng GoGoCash.',
      ...viReference(vars),
    ],
  },
  'withdrawal.requested': {
    subject: (vars) => `Chúng tôi đã nhận yêu cầu rút ${viMoney(vars)} của bạn`,
    lines: (vars) => [
      `Chúng tôi đã nhận yêu cầu rút ${viMoney(vars)} của bạn.`,
      'Đội ngũ của chúng tôi kiểm tra từng yêu cầu trước khi chuyển tiền.',
      'Bạn không cần làm gì thêm. Chúng tôi sẽ báo cho bạn khi tiền đã được chi trả hoặc nếu có vấn đề.',
      `Phương thức nhận tiền: ${vars.method?.trim() || 'phương thức đã lưu trong tài khoản của bạn'}`,
      ...viReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `Yêu cầu rút ${viMoney(vars)} của bạn đã được duyệt`,
    lines: (vars) => [
      `Chúng tôi đã duyệt yêu cầu rút ${viMoney(vars)} của bạn.`,
      'Tiền đang được chuyển đến tài khoản nhận tiền của bạn.',
      'Bạn không cần làm gì thêm. Chúng tôi sẽ báo cho bạn khi tiền đã được chi trả.',
      ...viReference(vars),
    ],
  },
  'withdrawal.paid': {
    subject: (vars) =>
      `Chúng tôi đã chi trả khoản rút ${viMoney(vars)} của bạn`,
    lines: (vars) => [
      `Chúng tôi đã chuyển ${viMoney(vars)} đến tài khoản nhận tiền của bạn.`,
      'Yêu cầu rút tiền của bạn đã hoàn tất.',
      'Nếu bạn chưa thấy tiền, hãy kiểm tra thông tin nhận tiền trong ứng dụng GoGoCash, sau đó liên hệ bộ phận hỗ trợ và cung cấp mã tham chiếu bên dưới.',
      `Phương thức nhận tiền: ${vars.method?.trim() || 'phương thức đã lưu trong tài khoản của bạn'}`,
      ...viReference(vars),
    ],
  },
  'withdrawal.rejected': {
    subject: (vars) =>
      `Không thể hoàn tất yêu cầu rút ${viMoney(vars)} của bạn`,
    lines: (vars) => [
      `Chúng tôi không thể hoàn tất yêu cầu rút ${viMoney(vars)} của bạn.`,
      `Lý do: ${vars.reason?.trim() || 'không xác minh được khoản chi trả'}.`,
      'Số dư của bạn không bị trừ, nên số tiền này vẫn là của bạn.',
      'Hãy kiểm tra thông tin nhận tiền trong ứng dụng GoGoCash và gửi lại yêu cầu rút tiền. Nếu vẫn không thành công, hãy liên hệ bộ phận hỗ trợ và cung cấp mã tham chiếu bên dưới.',
      ...viReference(vars),
    ],
  },
  'withdrawal.returned': {
    subject: (vars) => `Khoản rút ${viMoney(vars)} đã bị ngân hàng hoàn lại`,
    lines: (vars) => [
      `Ngân hàng đã hoàn lại khoản ${viMoney(vars)} mà chúng tôi chuyển vào tài khoản nhận tiền của bạn.`,
      'Toàn bộ số tiền, kể cả phí rút tiền, đã được hoàn vào số dư GoGoCash của bạn.',
      'Hãy cập nhật thông tin ngân hàng trong ứng dụng GoGoCash, rồi gửi lại yêu cầu rút tiền.',
      ...viReference(vars),
    ],
  },
  // #3473: see the English entry.
  'withdrawal.payout_details_requested': {
    subject: (vars) => {
      const due = viDueDay(vars);
      return due
        ? `Cập nhật thông tin ngân hàng chậm nhất vào ngày ${due}`
        : 'Cập nhật thông tin ngân hàng cho khoản rút tiền của bạn';
    },
    lines: (vars) => {
      const due = viDueDay(vars);
      return [
        `Chúng tôi cần thông tin ngân hàng đã được cập nhật trước khi chuyển khoản rút ${viMoney(vars)} của bạn.`,
        due
          ? `Hãy cập nhật trong ứng dụng GoGoCash chậm nhất vào ngày ${due}.`
          : 'Hãy cập nhật trong ứng dụng GoGoCash trong vòng 15 ngày.',
        'Trong thời gian này, số tiền vẫn được giữ cho yêu cầu rút tiền này, nên không thể rút trùng.',
        'Nếu không cập nhật kịp thời, yêu cầu sẽ kết thúc và toàn bộ số tiền, kể cả phí rút tiền, sẽ được hoàn vào số dư GoGoCash của bạn.',
        ...viReference(vars),
      ];
    },
  },
  // #3473: see the English entry.
  'withdrawal.payout_details_reminder': {
    subject: (vars) => {
      const due = viDueDay(vars);
      return due
        ? `Nhắc nhở: cập nhật thông tin ngân hàng chậm nhất vào ngày ${due}`
        : 'Nhắc nhở: cập nhật thông tin ngân hàng cho khoản rút tiền của bạn';
    },
    lines: (vars) => {
      const due = viDueDay(vars);
      return [
        `Khoản rút ${viMoney(vars)} của bạn vẫn đang chờ thông tin ngân hàng đã được cập nhật.`,
        due
          ? `Hãy cập nhật trong ứng dụng GoGoCash chậm nhất vào ngày ${due}.`
          : 'Hãy cập nhật trong ứng dụng GoGoCash sớm nhất có thể.',
        'Nếu không cập nhật kịp thời, yêu cầu sẽ kết thúc và toàn bộ số tiền, kể cả phí rút tiền, sẽ được hoàn vào số dư GoGoCash của bạn.',
        ...viReference(vars),
      ];
    },
  },
  'withdrawal.payout_details_expired': {
    subject: (vars) => `Khoản rút ${viMoney(vars)} của bạn đã kết thúc`,
    lines: (vars) => [
      `Chúng tôi chưa nhận được thông tin ngân hàng đã cập nhật cho khoản rút ${viMoney(vars)} trong vòng 15 ngày, nên yêu cầu này đã kết thúc.`,
      'Toàn bộ số tiền, kể cả phí rút tiền, đã được hoàn vào số dư GoGoCash của bạn.',
      'Để rút tiền, hãy cập nhật thông tin ngân hàng trong ứng dụng GoGoCash rồi gửi lại yêu cầu rút tiền.',
      ...viReference(vars),
    ],
  },
  'quest.points_earned': {
    subject: (vars) => `Bạn đã nhận ${vars.points?.trim() || 'điểm mới'} điểm`,
    lines: (vars) => [
      `Bạn đã hoàn thành ${vars.questName?.trim() || 'một nhiệm vụ'}.`,
      `Điểm được cộng vào số dư: ${vars.points?.trim() || 'xem số dư điểm của bạn'}.`,
      'Mở mục Quest trong ứng dụng GoGoCash để xem điểm và nhiệm vụ tiếp theo của bạn.',
      ...viReference(vars),
    ],
  },
  'referral.friend_joined': {
    subject: () => 'Bạn bè của bạn đã tham gia GoGoCash',
    lines: (vars) => [
      'Người bạn mời vừa tạo tài khoản.',
      promisesInviterCash(vars)
        ? 'Bạn sẽ nhận phần của mình khi họ mua sắm và cửa hàng duyệt hoàn tiền cho họ.'
        : 'Mở ứng dụng GoGoCash để xem những người bạn đã tham gia qua lời mời của bạn.',
      ...viReference(vars),
    ],
  },
  'referral.bonus_credited': {
    subject: (vars) =>
      `Giới thiệu bạn bè mang về cho bạn ${viMoney(vars)} hoàn tiền`,
    lines: (vars) => [
      'Một người bạn giới thiệu vừa nhận hoàn tiền, nên chúng tôi đã cộng phần của bạn.',
      `Đã cộng vào số dư có thể rút: ${viMoney(vars)}.`,
      ...viReference(vars),
    ],
  },
  // 18B (#4812): see the English entry. Not yet reviewed by a Vietnamese speaker.
  'referral.bonus_taken_back': {
    subject: (vars) =>
      aroundMoney(vars, 'Thưởng giới thiệu', 'của bạn đã bị thu hồi'),
    lines: (vars) => [
      `Đơn hàng của bạn bè, vốn mang lại Thưởng giới thiệu này cho bạn, đã bị hủy, hoàn tiền hoặc đảo ngược, nên chúng tôi đã thu hồi ${money(vars, 'khoản thưởng này')} từ số dư GoGoCash của bạn.`,
      'Nếu số dư của bạn thấp hơn số tiền này, phần còn lại sẽ được trừ vào tiền hoàn tiếp theo của bạn; bạn không bao giờ phải trả bất kỳ khoản tiền nào.',
      'Bạn không cần làm gì thêm.',
      ...viReference(vars),
    ],
  },
  'referral.bonus_restored': {
    subject: (vars) =>
      aroundMoney(vars, 'Thưởng giới thiệu', 'của bạn đã được trả lại'),
    lines: (vars) => [
      `Đơn hàng của bạn bè, vốn mang lại Thưởng giới thiệu này cho bạn, đã được xác nhận lại, nên chúng tôi đã trả lại ${money(vars, 'khoản thưởng này')}.`,
      'Khoản này đã được cộng lại vào số dư GoGoCash của bạn.',
      'Bạn không cần làm gì thêm.',
      ...viReference(vars),
    ],
  },
  'security.email_changed': {
    subject: () => 'Email tài khoản GoGoCash của bạn đã được thay đổi',
    lines: (vars) => [
      'Địa chỉ này hiện là email đã xác minh của tài khoản GoGoCash của bạn.',
      whenLine('Thời điểm', viOccurredAt(vars)),
      'Nếu bạn không thực hiện thay đổi này, hãy liên hệ bộ phận hỗ trợ ngay — có thể người khác đang truy cập tài khoản của bạn.',
    ],
  },
  'security.new_sign_in': {
    subject: () => 'Có phiên đăng nhập mới vào tài khoản GoGoCash của bạn',
    lines: (vars) => [
      'Tài khoản của bạn vừa được đăng nhập.',
      vars.detail?.trim() ? `Chi tiết: ${vars.detail.trim()}` : '',
      whenLine('Thời điểm', viOccurredAt(vars)),
      'Nếu đây không phải bạn, hãy đổi phương thức đăng nhập và liên hệ bộ phận hỗ trợ.',
    ],
  },
  'account.welcome': {
    subject: () => 'Chào mừng bạn đến với GoGoCash',
    lines: () => [
      'Email của bạn đã được xác minh trên tài khoản GoGoCash.',
      'Chúng tôi sẽ gửi email cho bạn về những việc quan trọng của tài khoản, như cảnh báo bảo mật và hạn cập nhật thông tin ngân hàng.',
      'Các email khác, như cập nhật về hoàn tiền, là lựa chọn của bạn. Bạn có thể bật hoặc tắt bất cứ lúc nào trong Cài đặt tài khoản.',
      'Nếu bạn không xác minh email này, hãy liên hệ bộ phận hỗ trợ.',
    ],
    finePrint:
      'Bạn nhận được email này một lần duy nhất vì bạn đã xác minh email của tài khoản GoGoCash.',
  },
};

/* -------------------------------------------------------------------------- */
/* Sign-off (email only)                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Trailing opt-out block appended to the plain-text body. Not part of `lines`
 * (the branded template renders its own fine print) and never part of a push
 * payload, where there is no room and no opt-out link.
 */
const SIGN_OFF: Record<UserLocale, readonly string[]> = {
  en: [
    '',
    'You are receiving this because email notifications are switched on for your GoGoCash account.',
    'You can turn them off any time in Account Settings.',
  ],
  th: [
    '',
    'คุณได้รับอีเมลนี้เพราะเปิดการแจ้งเตือนทางอีเมลไว้สำหรับบัญชี GoGoCash ของคุณ',
    'คุณสามารถปิดการแจ้งเตือนได้ทุกเมื่อที่การตั้งค่าบัญชี',
  ],
  vi: [
    '',
    'Bạn nhận được email này vì thông báo qua email đang được bật cho tài khoản GoGoCash của bạn.',
    'Bạn có thể tắt bất cứ lúc nào trong Cài đặt tài khoản.',
  ],
};

export const NOTIFICATION_COPY_CATALOG: Readonly<
  Record<UserLocale, Partial<NotificationLocaleCopy>>
> = { en, th, vi };

/* -------------------------------------------------------------------------- */
/* Rendering                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Which locale actually has copy for this key.
 *
 * Falls back whole-message rather than per-string: a half-Thai, half-English
 * email reads like a bug, so an untranslated key renders entirely in English.
 */
function resolveEntry(
  key: NotificationEventKey,
  requested: UserLocale,
): { locale: UserLocale; entry: NotificationCopyEntry } {
  const entry = NOTIFICATION_COPY_CATALOG[requested]?.[key];
  if (entry) return { locale: requested, entry };
  return { locale: DEFAULT_USER_LOCALE, entry: en[key] };
}

function nonEmptyLines(
  entry: NotificationCopyEntry,
  vars: NotificationEventVars,
): readonly string[] {
  return entry.lines(vars).filter((line) => line.trim().length > 0);
}

/**
 * Render one notification into every shape a transport needs.
 *
 * `locale` accepts anything (`undefined`, `'th-TH'`, a stale device tag) and is
 * normalised; unknown input degrades to English instead of failing the send.
 * A locale that is known but has no copy for `key` also degrades to English,
 * and the returned `locale` reports which language the caller actually got.
 *
 * Never throws and never returns an empty subject or an empty body: if a
 * translation somehow renders blank, the English entry is used, and if that
 * were also blank the subject is reused as the body.
 */
export function renderNotificationCopy(
  key: NotificationEventKey,
  vars: NotificationEventVars = {},
  locale?: string | null,
): RenderedNotificationCopy {
  const requested = normalizeUserLocale(locale);
  let resolved = resolveEntry(key, requested);

  let subject = resolved.entry.subject(vars).trim();
  let lines = nonEmptyLines(resolved.entry, vars);

  // Defence in depth: a translation that renders to nothing is treated the same
  // as a missing one. An empty money notification is worse than an English one.
  if (
    (!subject || lines.length === 0) &&
    resolved.locale !== DEFAULT_USER_LOCALE
  ) {
    resolved = { locale: DEFAULT_USER_LOCALE, entry: en[key] };
    subject = resolved.entry.subject(vars).trim();
    lines = nonEmptyLines(resolved.entry, vars);
  }
  if (!subject) {
    subject = lines[0] ?? key;
  }
  if (lines.length === 0) {
    lines = [subject];
  }

  // The entry that actually rendered, so a whole-message fallback to English
  // brings English fine print with it rather than mixing two languages.
  const finePrint = resolved.entry.finePrint?.trim() || undefined;

  return {
    locale: resolved.locale,
    subject,
    lines,
    ...(finePrint ? { finePrint } : {}),
    text: [
      ...lines,
      ...(finePrint ? ['', finePrint] : SIGN_OFF[resolved.locale]),
    ].join('\n'),
    push: { title: subject, body: lines.join(' ') },
  };
}
