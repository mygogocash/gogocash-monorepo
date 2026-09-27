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
  'cashback.tracked': {
    subject: (vars) => `We tracked ${enMoney(vars)} cashback`,
    lines: (vars) => [
      `Your purchase at ${vars.merchant?.trim() || 'a partner store'} was tracked.`,
      `Pending cashback: ${enMoney(vars)}.`,
      'It becomes withdrawable once the store confirms the order.',
      ...enReference(vars),
    ],
  },
  'cashback.confirmed': {
    subject: (vars) => `${enMoney(vars)} cashback is confirmed`,
    lines: (vars) => [
      `Good news — ${enMoney(vars)} cashback from ${vars.merchant?.trim() || 'a partner store'} is confirmed.`,
      'It is now part of your withdrawable balance.',
      ...enReference(vars),
    ],
  },
  'withdrawal.requested': {
    subject: (vars) => `We received your ${enMoney(vars)} withdrawal request`,
    lines: (vars) => [
      `Your withdrawal request for ${enMoney(vars)} is in the queue.`,
      `Payout method: ${vars.method?.trim() || 'the method on your account'}.`,
      'We will email you again when it is approved and when it is paid.',
      ...enReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `Your ${enMoney(vars)} withdrawal is approved`,
    lines: (vars) => [
      `Your withdrawal of ${enMoney(vars)} has been approved.`,
      'The payout is on its way — we will confirm once it has settled.',
      ...enReference(vars),
    ],
  },
  'withdrawal.paid': {
    subject: (vars) => `${enMoney(vars)} has been paid out`,
    lines: (vars) => [
      `We have sent ${enMoney(vars)} to your payout destination.`,
      `Method: ${vars.method?.trim() || 'the method on your account'}.`,
      ...enReference(vars),
    ],
  },
  'withdrawal.rejected': {
    subject: (vars) =>
      `Your ${enMoney(vars)} withdrawal could not be completed`,
    lines: (vars) => [
      `Your withdrawal of ${enMoney(vars)} was not completed.`,
      `Reason: ${vars.reason?.trim() || 'the payout could not be verified'}.`,
      'Your balance has not been reduced. You can request the withdrawal again.',
      ...enReference(vars),
    ],
  },
  'quest.points_earned': {
    subject: (vars) => `You earned ${vars.points?.trim() || 'new'} points`,
    lines: (vars) => [
      `${vars.questName?.trim() || 'A quest'} is complete.`,
      `Points added: ${vars.points?.trim() || 'see your balance'}.`,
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
    subject: (vars) => `บันทึกเงินคืน ${thMoney(vars)} แล้ว`,
    lines: (vars) => [
      `การซื้อของคุณที่ ${vars.merchant?.trim() || 'ร้านค้าพันธมิตร'} ถูกบันทึกแล้ว`,
      `เงินคืนที่รอดำเนินการ: ${thMoney(vars)}`,
      'เงินคืนจะถอนได้เมื่อร้านค้ายืนยันคำสั่งซื้อแล้ว',
      ...thReference(vars),
    ],
  },
  'cashback.confirmed': {
    subject: (vars) => `ยืนยันเงินคืน ${thMoney(vars)} แล้ว`,
    lines: (vars) => [
      `ข่าวดี — เงินคืน ${thMoney(vars)} จาก ${vars.merchant?.trim() || 'ร้านค้าพันธมิตร'} ได้รับการยืนยันแล้ว`,
      'ยอดนี้เข้าเป็นส่วนหนึ่งของยอดที่ถอนได้ของคุณแล้ว',
      ...thReference(vars),
    ],
  },
  'withdrawal.requested': {
    subject: (vars) => `ได้รับคำขอถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
    lines: (vars) => [
      `คำขอถอนเงิน ${thMoney(vars)} ของคุณอยู่ในคิวรอดำเนินการ`,
      `วิธีการถอนเงิน: ${vars.method?.trim() || 'วิธีที่ตั้งไว้ในบัญชีของคุณ'}`,
      'เราจะแจ้งคุณอีกครั้งเมื่อคำขอได้รับการอนุมัติ และเมื่อโอนเงินเรียบร้อยแล้ว',
      ...thReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `อนุมัติการถอนเงิน ${thMoney(vars)} ของคุณแล้ว`,
    lines: (vars) => [
      `การถอนเงิน ${thMoney(vars)} ของคุณได้รับการอนุมัติแล้ว`,
      'กำลังดำเนินการโอนเงิน เราจะยืนยันอีกครั้งเมื่อเงินเข้าเรียบร้อย',
      ...thReference(vars),
    ],
  },
  'withdrawal.paid': {
    subject: (vars) => `โอนเงิน ${thMoney(vars)} เรียบร้อยแล้ว`,
    lines: (vars) => [
      `เราได้โอนเงิน ${thMoney(vars)} ไปยังปลายทางรับเงินของคุณแล้ว`,
      `วิธีการ: ${vars.method?.trim() || 'วิธีที่ตั้งไว้ในบัญชีของคุณ'}`,
      ...thReference(vars),
    ],
  },
  'withdrawal.rejected': {
    subject: (vars) => `ไม่สามารถดำเนินการถอนเงิน ${thMoney(vars)} ของคุณได้`,
    lines: (vars) => [
      `การถอนเงิน ${thMoney(vars)} ของคุณไม่สำเร็จ`,
      `เหตุผล: ${vars.reason?.trim() || 'ไม่สามารถตรวจสอบการโอนเงินได้'}`,
      'ยอดเงินของคุณไม่ถูกหัก คุณสามารถส่งคำขอถอนเงินใหม่ได้',
      ...thReference(vars),
    ],
  },
  'quest.points_earned': {
    subject: (vars) => `คุณได้รับ ${vars.points?.trim() || 'คะแนนใหม่'} คะแนน`,
    lines: (vars) => [
      `${vars.questName?.trim() || 'ภารกิจ'} สำเร็จแล้ว`,
      `คะแนนที่เพิ่ม: ${vars.points?.trim() || 'ดูได้ที่ยอดคะแนนของคุณ'}`,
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
    subject: (vars) => `Đã ghi nhận ${viMoney(vars)} hoàn tiền`,
    lines: (vars) => [
      `Đơn hàng của bạn tại ${vars.merchant?.trim() || 'cửa hàng đối tác'} đã được ghi nhận.`,
      `Hoàn tiền đang chờ xử lý: ${viMoney(vars)}.`,
      'Khoản này sẽ rút được sau khi cửa hàng xác nhận đơn hàng.',
      ...viReference(vars),
    ],
  },
  'cashback.confirmed': {
    subject: (vars) => `Đã xác nhận ${viMoney(vars)} hoàn tiền`,
    lines: (vars) => [
      `Tin vui — khoản hoàn tiền ${viMoney(vars)} từ ${vars.merchant?.trim() || 'cửa hàng đối tác'} đã được xác nhận.`,
      'Khoản này đã được cộng vào số dư có thể rút của bạn.',
      ...viReference(vars),
    ],
  },
  'withdrawal.requested': {
    subject: (vars) => `Chúng tôi đã nhận yêu cầu rút ${viMoney(vars)} của bạn`,
    lines: (vars) => [
      `Yêu cầu rút ${viMoney(vars)} của bạn đang trong hàng chờ xử lý.`,
      `Phương thức rút tiền: ${vars.method?.trim() || 'phương thức đã lưu trong tài khoản của bạn'}.`,
      'Chúng tôi sẽ thông báo lại khi yêu cầu được duyệt và khi tiền được chi trả.',
      ...viReference(vars),
    ],
  },
  'withdrawal.approved': {
    subject: (vars) => `Yêu cầu rút ${viMoney(vars)} của bạn đã được duyệt`,
    lines: (vars) => [
      `Yêu cầu rút ${viMoney(vars)} của bạn đã được duyệt.`,
      'Khoản tiền đang được chuyển đi — chúng tôi sẽ xác nhận khi giao dịch hoàn tất.',
      ...viReference(vars),
    ],
  },
  'withdrawal.paid': {
    subject: (vars) => `Đã chi trả ${viMoney(vars)}`,
    lines: (vars) => [
      `Chúng tôi đã chuyển ${viMoney(vars)} đến tài khoản nhận tiền của bạn.`,
      `Phương thức: ${vars.method?.trim() || 'phương thức đã lưu trong tài khoản của bạn'}.`,
      ...viReference(vars),
    ],
  },
  'withdrawal.rejected': {
    subject: (vars) =>
      `Không thể hoàn tất yêu cầu rút ${viMoney(vars)} của bạn`,
    lines: (vars) => [
      `Yêu cầu rút ${viMoney(vars)} của bạn chưa được hoàn tất.`,
      `Lý do: ${vars.reason?.trim() || 'không xác minh được khoản chi trả'}.`,
      'Số dư của bạn không bị trừ. Bạn có thể gửi lại yêu cầu rút tiền.',
      ...viReference(vars),
    ],
  },
  'quest.points_earned': {
    subject: (vars) => `Bạn đã nhận ${vars.points?.trim() || 'điểm mới'} điểm`,
    lines: (vars) => [
      `${vars.questName?.trim() || 'Một nhiệm vụ'} đã hoàn thành.`,
      `Điểm được cộng: ${vars.points?.trim() || 'xem số dư điểm của bạn'}.`,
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
