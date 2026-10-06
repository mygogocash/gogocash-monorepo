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

import type {
  NotificationEventKey,
  NotificationEventVars,
} from './notification-event.catalog';

export interface NotificationCopyEntry {
  readonly subject: (vars: NotificationEventVars) => string;
  readonly lines: (vars: NotificationEventVars) => readonly string[];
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
  /** Plain-text body: `lines` plus the localized sign-off, newline joined. */
  readonly text: string;
  /** Same copy shaped for a push payload. Phase 3 consumes this; no sign-off. */
  readonly push: RenderedPushCopy;
}

/* -------------------------------------------------------------------------- */
/* Shared value helpers                                                        */
/* -------------------------------------------------------------------------- */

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
 * The GoGoPass trial end date, written the way this locale writes dates, on
 * the Bangkok clock (GoGoPass is sold on the Thai storefront only).
 *
 * `endsAt` is an ISO instant rather than a pre-formatted string because the
 * Activity row re-renders it in whatever language the member reads later. A
 * missing or unparseable value returns `null` so the caller can use its
 * dateless sentence instead of printing "Invalid Date".
 */
function trialEndDate(
  vars: NotificationEventVars,
  intlLocale: string,
): string | null {
  const raw = vars.endsAt?.trim();
  if (!raw) return null;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(intlLocale, {
      day: 'numeric',
      month: 'long',
      timeZone: 'Asia/Bangkok',
      year: 'numeric',
    }).format(at);
  } catch {
    return null;
  }
}

type TrialCancelCopy = {
  readonly app_store: string;
  readonly play_store: string;
  readonly web: string;
  readonly fallback: string;
};

/**
 * Where this member cancels, by the store that bills them. The store names are
 * product names and stay untranslated; an unknown store gets the generic line.
 */
function trialCancelLine(
  vars: NotificationEventVars,
  copy: TrialCancelCopy,
): string {
  const store = vars.store?.trim();
  if (store === 'app_store' || store === 'play_store' || store === 'web') {
    return copy[store];
  }
  return copy.fallback;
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
  // something looks wrong. Keep th and vi in step with this shape.
  'cashback.tracked': {
    subject: (vars) => `We tracked ${enMoney(vars)} cashback on your purchase`,
    lines: (vars) => [
      `We tracked your purchase at ${vars.merchant?.trim() || 'a partner store'}. ${enMoney(vars)} cashback is now pending.`,
      'Pending means the store still has to confirm your order. Once it does, the cashback moves to your withdrawable balance. Cancelled, refunded or returned orders do not earn cashback.',
      'You do not need to do anything. We will let you know when it is confirmed.',
      ...enReference(vars),
    ],
  },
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
      'You do not need to do anything. We will email you when it is paid, or if there is a problem.',
      `Payout method: ${vars.method?.trim() || 'the method on your account'}`,
      ...enReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `Your ${enMoney(vars)} withdrawal is approved`,
    lines: (vars) => [
      `We approved your request to withdraw ${enMoney(vars)}.`,
      'The money is now being sent to your payout account.',
      'You do not need to do anything. We will email you once it has been paid.',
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
  'referral.friend_joined': {
    subject: () => 'Your friend joined GoGoCash',
    lines: (vars) => [
      'Someone you invited just created their account.',
      'You earn your share once they shop and their cashback is approved by the store.',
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
  'security.email_changed': {
    subject: () => 'Your GoGoCash account email was changed',
    lines: (vars) => [
      'This address is now the verified email on your GoGoCash account.',
      vars.occurredAt?.trim() ? `When: ${vars.occurredAt.trim()}` : '',
      'If you did not make this change, contact support immediately — someone else may have access to your account.',
    ],
  },
  'security.new_sign_in': {
    subject: () => 'New sign-in to your GoGoCash account',
    lines: (vars) => [
      'Your account was signed in to.',
      vars.detail?.trim() ? `Details: ${vars.detail.trim()}` : '',
      vars.occurredAt?.trim() ? `When: ${vars.occurredAt.trim()}` : '',
      'If this was not you, change your sign-in method and contact support.',
    ],
  },
  // No price and no trial length: the server has neither from the store, and
  // a hard-coded figure would go stale the day the offering changes.
  'gogopass.trial_ending': {
    subject: (vars) => {
      const date = trialEndDate(vars, 'en-GB');
      return date
        ? `Your GoGoPass free trial ends on ${date}`
        : 'Your GoGoPass free trial is ending soon';
    },
    lines: (vars) => {
      const date = trialEndDate(vars, 'en-GB');
      return [
        date
          ? `Your free trial ends on ${date}. Your paid GoGoPass subscription then starts automatically.`
          : 'Your free trial is ending soon. Your paid GoGoPass subscription then starts automatically.',
        trialCancelLine(vars, {
          app_store:
            "Don't want to be charged? Cancel in your App Store subscriptions at least 24 hours before the trial ends.",
          play_store:
            "Don't want to be charged? Cancel in your Google Play subscriptions at least 24 hours before the trial ends.",
          web: "Don't want to be charged? Cancel from Manage subscription on the GoGoPass page at least 24 hours before the trial ends.",
          fallback:
            "Don't want to be charged? Cancel where you subscribed at least 24 hours before the trial ends.",
        }),
      ];
    },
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
      'รอดำเนินการหมายความว่าร้านค้ายังต้องยืนยันคำสั่งซื้อของคุณ เมื่อยืนยันแล้ว เงินคืนจะเข้าสู่ยอดที่ถอนได้ของคุณ คำสั่งซื้อที่ถูกยกเลิก คืนเงิน หรือส่งคืนจะไม่ได้รับเงินคืน',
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
      'คุณไม่ต้องทำอะไรเพิ่ม เราจะแจ้งทางอีเมลเมื่อโอนเงินแล้ว หรือหากมีปัญหา',
      `วิธีรับเงิน: ${vars.method?.trim() || 'วิธีที่ตั้งไว้ในบัญชีของคุณ'}`,
      ...thReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `อนุมัติการถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
    lines: (vars) => [
      `เราอนุมัติคำขอถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
      'กำลังโอนเงินไปยังบัญชีรับเงินของคุณ',
      'คุณไม่ต้องทำอะไรเพิ่ม เราจะแจ้งทางอีเมลเมื่อโอนเงินเรียบร้อยแล้ว',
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
      'คุณจะได้รับส่วนแบ่งเมื่อเพื่อนช้อปและร้านค้าอนุมัติเงินคืนของเขา',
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
  'security.email_changed': {
    subject: () => 'อีเมลของบัญชี GoGoCash ของคุณถูกเปลี่ยนแปลง',
    lines: (vars) => [
      'อีเมลนี้เป็นอีเมลที่ยืนยันแล้วของบัญชี GoGoCash ของคุณ',
      vars.occurredAt?.trim() ? `เมื่อ: ${vars.occurredAt.trim()}` : '',
      'หากคุณไม่ได้ทำการเปลี่ยนแปลงนี้ กรุณาติดต่อฝ่ายช่วยเหลือทันที อาจมีผู้อื่นเข้าถึงบัญชีของคุณ',
    ],
  },
  'security.new_sign_in': {
    subject: () => 'มีการเข้าสู่ระบบบัญชี GoGoCash ของคุณ',
    lines: (vars) => [
      'มีการเข้าสู่ระบบบัญชีของคุณ',
      vars.detail?.trim() ? `รายละเอียด: ${vars.detail.trim()}` : '',
      vars.occurredAt?.trim() ? `เมื่อ: ${vars.occurredAt.trim()}` : '',
      'หากไม่ใช่คุณ กรุณาเปลี่ยนวิธีเข้าสู่ระบบและติดต่อฝ่ายช่วยเหลือ',
    ],
  },
  // Draft pending native review (GoGoPass launch copy pass).
  'gogopass.trial_ending': {
    subject: (vars) => {
      const date = trialEndDate(vars, 'th-TH');
      return date
        ? `ช่วงทดลองใช้ฟรี GoGoPass ของคุณจะสิ้นสุดในวันที่ ${date}`
        : 'ช่วงทดลองใช้ฟรี GoGoPass ของคุณใกล้สิ้นสุดแล้ว';
    },
    lines: (vars) => {
      const date = trialEndDate(vars, 'th-TH');
      return [
        date
          ? `ช่วงทดลองใช้ฟรีของคุณจะสิ้นสุดในวันที่ ${date} จากนั้นการสมัครสมาชิก GoGoPass แบบชำระเงินจะเริ่มต้นโดยอัตโนมัติ`
          : 'ช่วงทดลองใช้ฟรีของคุณใกล้สิ้นสุดแล้ว จากนั้นการสมัครสมาชิก GoGoPass แบบชำระเงินจะเริ่มต้นโดยอัตโนมัติ',
        trialCancelLine(vars, {
          app_store:
            'หากไม่ต้องการถูกเรียกเก็บเงิน โปรดยกเลิกในการสมัครสมาชิกของ App Store อย่างน้อย 24 ชั่วโมงก่อนช่วงทดลองสิ้นสุด',
          play_store:
            'หากไม่ต้องการถูกเรียกเก็บเงิน โปรดยกเลิกในการสมัครใช้บริการของ Google Play อย่างน้อย 24 ชั่วโมงก่อนช่วงทดลองสิ้นสุด',
          web: 'หากไม่ต้องการถูกเรียกเก็บเงิน โปรดยกเลิกที่ "จัดการการสมัครสมาชิก" ในหน้า GoGoPass อย่างน้อย 24 ชั่วโมงก่อนช่วงทดลองสิ้นสุด',
          fallback:
            'หากไม่ต้องการถูกเรียกเก็บเงิน โปรดยกเลิกในช่องทางที่คุณใช้สมัคร อย่างน้อย 24 ชั่วโมงก่อนช่วงทดลองสิ้นสุด',
        }),
      ];
    },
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
      'Chờ xử lý nghĩa là cửa hàng vẫn cần xác nhận đơn hàng của bạn. Khi được xác nhận, khoản hoàn tiền sẽ chuyển vào số dư có thể rút của bạn. Đơn hàng bị hủy, hoàn tiền hoặc trả lại sẽ không được hoàn tiền.',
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
      'Bạn không cần làm gì thêm. Chúng tôi sẽ gửi email khi tiền đã được chi trả hoặc nếu có vấn đề.',
      `Phương thức nhận tiền: ${vars.method?.trim() || 'phương thức đã lưu trong tài khoản của bạn'}`,
      ...viReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `Yêu cầu rút ${viMoney(vars)} của bạn đã được duyệt`,
    lines: (vars) => [
      `Chúng tôi đã duyệt yêu cầu rút ${viMoney(vars)} của bạn.`,
      'Tiền đang được chuyển đến tài khoản nhận tiền của bạn.',
      'Bạn không cần làm gì thêm. Chúng tôi sẽ gửi email khi tiền đã được chi trả.',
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
      'Bạn sẽ nhận phần của mình khi họ mua sắm và cửa hàng duyệt hoàn tiền cho họ.',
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
  'security.email_changed': {
    subject: () => 'Email tài khoản GoGoCash của bạn đã được thay đổi',
    lines: (vars) => [
      'Địa chỉ này hiện là email đã xác minh của tài khoản GoGoCash của bạn.',
      vars.occurredAt?.trim() ? `Thời điểm: ${vars.occurredAt.trim()}` : '',
      'Nếu bạn không thực hiện thay đổi này, hãy liên hệ bộ phận hỗ trợ ngay — có thể người khác đang truy cập tài khoản của bạn.',
    ],
  },
  'security.new_sign_in': {
    subject: () => 'Có phiên đăng nhập mới vào tài khoản GoGoCash của bạn',
    lines: (vars) => [
      'Tài khoản của bạn vừa được đăng nhập.',
      vars.detail?.trim() ? `Chi tiết: ${vars.detail.trim()}` : '',
      vars.occurredAt?.trim() ? `Thời điểm: ${vars.occurredAt.trim()}` : '',
      'Nếu đây không phải bạn, hãy đổi phương thức đăng nhập và liên hệ bộ phận hỗ trợ.',
    ],
  },
  // Draft pending native review (GoGoPass launch copy pass).
  'gogopass.trial_ending': {
    subject: (vars) => {
      const date = trialEndDate(vars, 'vi-VN');
      return date
        ? `Thời gian dùng thử miễn phí GoGoPass của bạn kết thúc vào ${date}`
        : 'Thời gian dùng thử miễn phí GoGoPass của bạn sắp kết thúc';
    },
    lines: (vars) => {
      const date = trialEndDate(vars, 'vi-VN');
      return [
        date
          ? `Thời gian dùng thử miễn phí của bạn kết thúc vào ${date}. Sau đó, gói GoGoPass trả phí sẽ tự động bắt đầu.`
          : 'Thời gian dùng thử miễn phí của bạn sắp kết thúc. Sau đó, gói GoGoPass trả phí sẽ tự động bắt đầu.',
        trialCancelLine(vars, {
          app_store:
            'Không muốn bị tính phí? Hãy hủy trong mục đăng ký của App Store ít nhất 24 giờ trước khi thời gian dùng thử kết thúc.',
          play_store:
            'Không muốn bị tính phí? Hãy hủy trong mục gói đăng ký của Google Play ít nhất 24 giờ trước khi thời gian dùng thử kết thúc.',
          web: 'Không muốn bị tính phí? Hãy hủy tại "Quản lý gói đăng ký" trên trang GoGoPass ít nhất 24 giờ trước khi thời gian dùng thử kết thúc.',
          fallback:
            'Không muốn bị tính phí? Hãy hủy tại nơi bạn đã đăng ký ít nhất 24 giờ trước khi thời gian dùng thử kết thúc.',
        }),
      ];
    },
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

  return {
    locale: resolved.locale,
    subject,
    lines,
    text: [...lines, ...SIGN_OFF[resolved.locale]].join('\n'),
    push: { title: subject, body: lines.join(' ') },
  };
}
