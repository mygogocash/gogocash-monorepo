import { USER_LOCALES } from '@gogocash/contracts';

import {
  NOTIFICATION_COPY_CATALOG,
  renderNotificationCopy,
} from './notification-copy.catalog';
import {
  NOTIFICATION_EVENT_KEYS,
  type NotificationEventKey,
  renderNotificationEvent,
} from './notification-event.catalog';

/** A payload that exercises every interpolation slot at once. */
const FULL_VARS = {
  amount: '1,250.75',
  currency: 'THB',
  merchant: 'Shopee',
  method: 'promptpay',
  reference: 'ref-42',
  points: '120',
  questName: 'Weekly streak',
  reason: 'account name mismatch',
  occurredAt: '2026-07-25T00:00:00.000Z',
  detail: 'iPhone · Bangkok',
} as const;

describe('notification copy catalog', () => {
  it('coverage > given every key and every shipped locale > then copy resolves in that locale', () => {
    for (const locale of USER_LOCALES) {
      for (const key of NOTIFICATION_EVENT_KEYS) {
        const rendered = renderNotificationCopy(key, FULL_VARS, locale);

        // Resolved in the requested locale, not silently fallen back: this is
        // the assertion that fails when a translation is forgotten.
        expect({ key, locale, resolved: rendered.locale }).toEqual({
          key,
          locale,
          resolved: locale,
        });
        expect(rendered.subject.trim().length).toBeGreaterThan(0);
        expect(rendered.lines.length).toBeGreaterThan(0);
        expect(rendered.text.trim().length).toBeGreaterThan(0);
        expect(rendered.push.title.trim().length).toBeGreaterThan(0);
        expect(rendered.push.body.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('coverage > given the shipped locales > then each is a distinct translation, not a copy of English', () => {
    for (const locale of USER_LOCALES) {
      if (locale === 'en') continue;
      for (const key of NOTIFICATION_EVENT_KEYS) {
        const translated = renderNotificationCopy(key, FULL_VARS, locale);
        const english = renderNotificationCopy(key, FULL_VARS, 'en');
        expect(`${locale}:${key}:${translated.subject}`).not.toEqual(
          `${locale}:${key}:${english.subject}`,
        );
      }
    }
  });

  it('money > given an amount and currency > then every locale renders it byte-identically', () => {
    for (const locale of USER_LOCALES) {
      const rendered = renderNotificationCopy(
        'withdrawal.paid',
        { amount: '1,250.75', currency: 'THB', method: 'promptpay' },
        locale,
      );
      // Translation repositions the amount in the sentence; it never reformats,
      // re-rounds, or localizes the digits.
      expect(rendered.subject).toContain('1,250.75 THB');
      expect(rendered.text).toContain('1,250.75 THB');
      expect(rendered.push.body).toContain('1,250.75 THB');
    }
  });

  it('locale input > given a region tag or junk > then it degrades instead of throwing', () => {
    expect(renderNotificationCopy('withdrawal.paid', {}, 'th-TH').locale).toBe(
      'th',
    );
    expect(renderNotificationCopy('withdrawal.paid', {}, 'vi_VN').locale).toBe(
      'vi',
    );
    expect(renderNotificationCopy('withdrawal.paid', {}, 'kr').locale).toBe(
      'en',
    );
    expect(
      renderNotificationCopy('withdrawal.paid', {}, undefined).locale,
    ).toBe('en');
    expect(renderNotificationCopy('withdrawal.paid', {}, null).locale).toBe(
      'en',
    );
  });

  it('fallback > given a locale missing that key > then it renders English and says so', () => {
    const th = NOTIFICATION_COPY_CATALOG.th as Record<string, unknown>;
    const original = th['withdrawal.paid'];
    delete th['withdrawal.paid'];
    try {
      const rendered = renderNotificationCopy(
        'withdrawal.paid',
        { amount: '25.00', currency: 'USDT' },
        'th',
      );
      const english = renderNotificationCopy(
        'withdrawal.paid',
        { amount: '25.00', currency: 'USDT' },
        'en',
      );

      expect(rendered.locale).toBe('en');
      expect(rendered.subject).toBe(english.subject);
      // The fallback is whole-message: a half-translated email reads like a bug.
      expect(rendered.text).toBe(english.text);
    } finally {
      th['withdrawal.paid'] = original;
    }
  });

  it('fallback > given a translation that renders blank > then English is used and nothing empty ships', () => {
    const th = NOTIFICATION_COPY_CATALOG.th as Record<string, unknown>;
    const original = th['withdrawal.paid'];
    th['withdrawal.paid'] = { subject: () => '   ', lines: () => ['', '  '] };
    try {
      const rendered = renderNotificationCopy(
        'withdrawal.paid',
        { amount: '25.00', currency: 'USDT' },
        'th',
      );

      expect(rendered.locale).toBe('en');
      expect(rendered.subject).toContain('25.00 USDT');
      expect(rendered.lines.length).toBeGreaterThan(0);
    } finally {
      th['withdrawal.paid'] = original;
    }
  });

  it('fallback > given a broken locale > then rendering never throws', () => {
    const th = NOTIFICATION_COPY_CATALOG.th as Record<string, unknown>;
    const original = th['withdrawal.paid'];
    delete th['withdrawal.paid'];
    try {
      expect(() =>
        renderNotificationCopy('withdrawal.paid', {}, 'th'),
      ).not.toThrow();
    } finally {
      th['withdrawal.paid'] = original;
    }
  });

  it('sign-off > given a localized send > then the opt-out line is in that locale and only in `text`', () => {
    const th = renderNotificationCopy('withdrawal.paid', FULL_VARS, 'th');
    expect(th.text).toContain('การตั้งค่าบัญชี');
    expect(th.lines.join(' ')).not.toContain('การตั้งค่าบัญชี');
    // Push has no room for an opt-out and no link to send them to.
    expect(th.push.body).not.toContain('การตั้งค่าบัญชี');
  });

  it('push > given a rendered event > then title is the subject and body is the joined lines', () => {
    const rendered = renderNotificationCopy(
      'cashback.confirmed',
      FULL_VARS,
      'vi',
    );
    expect(rendered.push.title).toBe(rendered.subject);
    expect(rendered.push.body).toBe(rendered.lines.join(' '));
  });

  it('compat > given no locale > then the email wrapper renders the unchanged English copy', () => {
    for (const key of NOTIFICATION_EVENT_KEYS) {
      const viaEvent = renderNotificationEvent(key, FULL_VARS);
      const viaCopy = renderNotificationCopy(key, FULL_VARS, 'en');
      expect(viaEvent).toEqual({
        subject: viaCopy.subject,
        text: viaCopy.text,
        lines: viaCopy.lines,
      });
    }
  });
});

/**
 * Two statements these emails made that the code does not (#2588).
 *
 * Copy is not just tone. Both of these told a member something factually wrong
 * about their own money, in all three languages, and no test noticed because
 * every existing assertion checked that copy RESOLVES, not that it is true.
 */
describe('notification copy catalog > says what actually happens', () => {
  /**
   * The inviter is paid CASH into their withdrawable wallet by
   * `creditReferrerCash`, not points. Points are a quest score and a different
   * system — the payout writer says so in its own comment. Every locale
   * rendered the cash figure as a points balance.
   */
  it.each([...USER_LOCALES])(
    'referral.bonus_credited in %s > describes cash, never points',
    (locale) => {
      const rendered = renderNotificationCopy(
        'referral.bonus_credited',
        FULL_VARS,
        locale,
      );
      const body = [rendered.subject, ...rendered.lines].join('\n');

      expect(body).toContain('1,250.75');
      expect(body).not.toMatch(/points/i);
      expect(body).not.toContain('คะแนน');
      expect(body).not.toContain('điểm');
    },
  );

  /**
   * `resolveReferrerId` reads `User.referred_by`, which carries no phone gate —
   * the gate belonged to the flat 50-point signup row that was deleted with the
   * flat bonus, and its removal is why a LINE-only referral now counts. The
   * email still told the inviter their bonus waits on a phone verification that
   * nothing checks.
   */
  it.each([...USER_LOCALES])(
    'referral.friend_joined in %s > does not promise a phone-verification gate',
    (locale) => {
      const rendered = renderNotificationCopy(
        'referral.friend_joined',
        FULL_VARS,
        locale,
      );
      const body = [rendered.subject, ...rendered.lines].join('\n');

      expect(body).not.toMatch(/phone/i);
      expect(body).not.toContain('เบอร์โทร');
      expect(body).not.toContain('số điện thoại');
    },
  );
});

/**
 * #3101 — the friend-joined message promises the inviter a cash share only
 * when that friend actually earns them one.
 *
 * Who earns is decided at sign-up: the admin Referral bonus switch is copied
 * onto the friend as `User.referral_bonus_eligible`, and a payout follows that
 * copy. A friend who signed up while the bonus was off never earns their
 * inviter anything, yet every locale told the inviter "You earn your share once
 * they shop". The sender now says `inviterReward: 'cash'` only when the friend
 * is stamped eligible and payouts are not on hold; everything else gets the
 * version that announces the friend and promises nothing.
 */
describe('notification copy catalog > referral.friend_joined promises cash only when it is owed', () => {
  const CASH_LINE: Record<string, string> = {
    en: 'You earn your share once they shop and their cashback is approved by the store.',
    th: 'คุณจะได้รับส่วนแบ่งเมื่อเพื่อนช้อปและร้านค้าอนุมัติเงินคืนของเขา',
    vi: 'Bạn sẽ nhận phần của mình khi họ mua sắm và cửa hàng duyệt hoàn tiền cho họ.',
  };
  const NEUTRAL_LINE: Record<string, string> = {
    en: 'Open the GoGoCash app to see the friends who joined with your invite.',
    th: 'เปิดแอป GoGoCash เพื่อดูเพื่อนที่สมัครผ่านคำเชิญของคุณ',
    vi: 'Mở ứng dụng GoGoCash để xem những người bạn đã tham gia qua lời mời của bạn.',
  };
  /** Words that promise money or points, per locale. */
  const REWARD_WORDS: Record<string, RegExp> = {
    en: /share|earn|cashback|bonus|reward|points|money/i,
    th: /ส่วนแบ่ง|เงินคืน|โบนัส|รางวัล|คะแนน|เงิน/,
    vi: /phần của mình|hoàn tiền|thưởng|điểm|tiền/i,
  };

  const render = (vars: Record<string, string>, locale: string) =>
    renderNotificationCopy(
      'referral.friend_joined',
      vars as Parameters<typeof renderNotificationCopy>[1],
      locale,
    );

  it.each([...USER_LOCALES])(
    'in %s > given nothing says the friend earns the inviter cash > then it announces the friend and promises nothing',
    (locale) => {
      const rendered = render({}, locale);
      const copy = [rendered.subject, ...rendered.lines].join('\n');

      expect(rendered.locale).toBe(locale);
      expect(rendered.lines).toContain(NEUTRAL_LINE[locale]);
      expect(copy).not.toMatch(REWARD_WORDS[locale]);
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > given the sender says the friend earns the inviter cash > then it promises the share',
    (locale) => {
      const rendered = render({ inviterReward: 'cash' }, locale);

      expect(rendered.locale).toBe(locale);
      expect(rendered.lines).toContain(CASH_LINE[locale]);
      expect(rendered.lines).not.toContain(NEUTRAL_LINE[locale]);
    },
  );

  it.each([['CASH'], ['true'], ['yes'], [' cash '], ['points'], ['']] as const)(
    'given an inviterReward of %p > then it is not read as cash',
    (value) => {
      for (const locale of USER_LOCALES) {
        const rendered = render({ inviterReward: value }, locale);
        expect(rendered.lines).not.toContain(CASH_LINE[locale]);
        expect(rendered.lines).toContain(NEUTRAL_LINE[locale]);
      }
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > both versions keep the push and LINE rules: no email, no phone gate, a short subject',
    (locale) => {
      for (const vars of [{}, { inviterReward: 'cash' }]) {
        const rendered = render(vars, locale);
        const body = rendered.lines.join('\n');
        // The same lines go out as push and LINE text, which are not email.
        expect(body).not.toMatch(/e-?mail|อีเมล/i);
        expect(body).not.toMatch(/phone|เบอร์โทร|số điện thoại/i);
        expect(rendered.subject.length).toBeLessThanOrEqual(70);
        expect(rendered.push.body).toBe(rendered.lines.join(' '));
      }
    },
  );
});

/**
 * #3107 paid-only: from the cut-over, an Involve purchase becomes withdrawable
 * once the store has paid GoGoCash, not once it confirms the order. The sender
 * says so with `withdrawableWhen: 'partner_paid'`; without it the notice keeps
 * today's sentence word for word.
 */
describe('notification copy catalog > cashback.tracked says when the cashback becomes withdrawable (#3107)', () => {
  const TODAY_LINE: Record<string, string> = {
    en: 'Pending means the store still has to confirm your order. Once it does, the cashback moves to your withdrawable balance. Cancelled, refunded or returned orders do not earn cashback.',
    th: 'รอดำเนินการหมายความว่าร้านค้ายังต้องยืนยันคำสั่งซื้อของคุณ เมื่อยืนยันแล้ว เงินคืนจะเข้าสู่ยอดที่ถอนได้ของคุณ คำสั่งซื้อที่ถูกยกเลิก คืนเงิน หรือส่งคืนจะไม่ได้รับเงินคืน',
    vi: 'Chờ xử lý nghĩa là cửa hàng vẫn cần xác nhận đơn hàng của bạn. Khi được xác nhận, khoản hoàn tiền sẽ chuyển vào số dư có thể rút của bạn. Đơn hàng bị hủy, hoàn tiền hoặc trả lại sẽ không được hoàn tiền.',
  };
  const PAID_LINE: Record<string, string> = {
    en: 'Pending means the store still has to confirm your order and pay GoGoCash for it. Once the store has paid, the cashback moves to your withdrawable balance. Cancelled, refunded or returned orders do not earn cashback.',
    th: 'รอดำเนินการหมายความว่าร้านค้ายังต้องยืนยันคำสั่งซื้อของคุณและชำระเงินให้ GoGoCash เมื่อร้านค้าชำระเงินแล้ว เงินคืนจะเข้าสู่ยอดที่ถอนได้ของคุณ คำสั่งซื้อที่ถูกยกเลิก คืนเงิน หรือส่งคืนจะไม่ได้รับเงินคืน',
    vi: 'Chờ xử lý nghĩa là cửa hàng vẫn cần xác nhận đơn hàng của bạn và thanh toán cho GoGoCash. Khi cửa hàng đã thanh toán, khoản hoàn tiền sẽ chuyển vào số dư có thể rút của bạn. Đơn hàng bị hủy, hoàn tiền hoặc trả lại sẽ không được hoàn tiền.',
  };

  const render = (vars: Record<string, string>, locale: string) =>
    renderNotificationCopy(
      'cashback.tracked',
      vars as Parameters<typeof renderNotificationCopy>[1],
      locale,
    );

  it.each([...USER_LOCALES])(
    "in %s > given no selector > then it keeps today's sentence",
    (locale) => {
      const rendered = render({ ...FULL_VARS }, locale);
      expect(rendered.locale).toBe(locale);
      expect(rendered.lines).toContain(TODAY_LINE[locale]);
      expect(rendered.lines).not.toContain(PAID_LINE[locale]);
    },
  );

  it.each([...USER_LOCALES])(
    "in %s > given the cashback waits for the store's payment > then it says it becomes withdrawable once the store has paid",
    (locale) => {
      const rendered = render(
        { ...FULL_VARS, withdrawableWhen: 'partner_paid' },
        locale,
      );
      expect(rendered.locale).toBe(locale);
      expect(rendered.lines).toContain(PAID_LINE[locale]);
      expect(rendered.lines).not.toContain(TODAY_LINE[locale]);
    },
  );

  it.each([
    ['PARTNER_PAID'],
    [' partner_paid '],
    ['paid'],
    ['true'],
    [''],
  ] as const)(
    "given a withdrawableWhen of %p > then it keeps today's sentence",
    (value) => {
      for (const locale of USER_LOCALES) {
        const rendered = render(
          { ...FULL_VARS, withdrawableWhen: value },
          locale,
        );
        expect(rendered.lines).toContain(TODAY_LINE[locale]);
        expect(rendered.lines).not.toContain(PAID_LINE[locale]);
      }
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > both versions keep the subject, every other line and the caller values, and never print the selector',
    (locale) => {
      const today = render({ ...FULL_VARS }, locale);
      const paid = render(
        { ...FULL_VARS, withdrawableWhen: 'partner_paid' },
        locale,
      );
      expect(paid.subject).toBe(today.subject);
      expect(paid.lines.filter((line) => line !== PAID_LINE[locale])).toEqual(
        today.lines.filter((line) => line !== TODAY_LINE[locale]),
      );
      const copy = [paid.subject, ...paid.lines].join('\n');
      for (const value of ['1,250.75 THB', 'Shopee', 'ref-42']) {
        expect(copy).toContain(value);
      }
      expect(copy).not.toMatch(/partner_paid|withdrawableWhen/);
      expect(paid.push.body).toBe(paid.lines.join(' '));
    },
  );
});

/**
 * #2588 — member emails say what happened, what it means and what to do next.
 *
 * Pins the shape, not every word: each rewritten email must still carry the
 * caller's values (amount, store, method, reason, quest, reference) in every
 * locale, keep its subject short enough for an inbox preview, and end its
 * explanation with a next step the member can act on.
 */
describe('notification copy catalog > what happened, what it means, what to do', () => {
  const SUBJECT_MAX = 70;

  /** The caller values each email must still print, by key. */
  const REQUIRED_VARS: Record<string, readonly string[]> = {
    'cashback.tracked': ['1,250.75 THB', 'Shopee', 'ref-42'],
    'cashback.confirmed': ['1,250.75 THB', 'Shopee', 'ref-42'],
    'withdrawal.requested': ['1,250.75 THB', 'promptpay', 'ref-42'],
    'withdrawal.approved': ['1,250.75 THB', 'ref-42'],
    'withdrawal.paid': ['1,250.75 THB', 'promptpay', 'ref-42'],
    'withdrawal.rejected': ['1,250.75 THB', 'account name mismatch', 'ref-42'],
    'withdrawal.returned': ['1,250.75 THB', 'ref-42'],
    'quest.points_earned': ['120', 'Weekly streak', 'ref-42'],
    'referral.bonus_taken_back': ['1,250.75 THB', 'ref-42'],
    'referral.bonus_restored': ['1,250.75 THB', 'ref-42'],
  };

  /** The next-step phrase each locale uses, by key. */
  const NEXT_STEP: Record<string, Record<string, string>> = {
    'cashback.tracked': {
      en: 'You do not need to do anything',
      th: 'คุณไม่ต้องทำอะไรเพิ่ม',
      vi: 'Bạn không cần làm gì thêm',
    },
    'cashback.confirmed': {
      en: 'open Withdraw in the GoGoCash app',
      th: 'เปิดเมนูถอนเงินในแอป GoGoCash',
      vi: 'mở mục Rút tiền trong ứng dụng GoGoCash',
    },
    'withdrawal.requested': {
      en: 'You do not need to do anything',
      th: 'คุณไม่ต้องทำอะไรเพิ่ม',
      vi: 'Bạn không cần làm gì thêm',
    },
    'withdrawal.approved': {
      en: 'You do not need to do anything',
      th: 'คุณไม่ต้องทำอะไรเพิ่ม',
      vi: 'Bạn không cần làm gì thêm',
    },
    'withdrawal.paid': {
      en: 'contact support and quote the reference below',
      th: 'ติดต่อฝ่ายสนับสนุนพร้อมแจ้งเลขอ้างอิงด้านล่าง',
      vi: 'liên hệ bộ phận hỗ trợ và cung cấp mã tham chiếu bên dưới',
    },
    'withdrawal.rejected': {
      en: 'request the withdrawal again',
      th: 'ส่งคำขอถอนเงินอีกครั้ง',
      vi: 'gửi lại yêu cầu rút tiền',
    },
    'withdrawal.returned': {
      en: 'Update your bank details in the GoGoCash app',
      th: 'อัปเดตข้อมูลบัญชีธนาคารในแอป GoGoCash',
      vi: 'cập nhật thông tin ngân hàng trong ứng dụng GoGoCash',
    },
    'quest.points_earned': {
      en: 'Open Quest in the GoGoCash app',
      th: 'เปิดเมนู Quest ในแอป GoGoCash',
      vi: 'Mở mục Quest trong ứng dụng GoGoCash',
    },
    'referral.bonus_taken_back': {
      en: 'You do not need to do anything',
      th: 'คุณไม่ต้องทำอะไรเพิ่ม',
      vi: 'Bạn không cần làm gì thêm',
    },
    'referral.bonus_restored': {
      en: 'You do not need to do anything',
      th: 'คุณไม่ต้องทำอะไรเพิ่ม',
      vi: 'Bạn không cần làm gì thêm',
    },
  };

  const cases = USER_LOCALES.flatMap((locale) =>
    Object.keys(REQUIRED_VARS).map((key) => [key, locale] as const),
  );

  it.each(cases)(
    '%s in %s > keeps every caller value, a short subject and a next step',
    (key, locale) => {
      const rendered = renderNotificationCopy(
        key as NotificationEventKey,
        FULL_VARS,
        locale,
      );
      const body = rendered.lines.join('\n');

      expect(rendered.locale).toBe(locale);
      expect(rendered.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
      for (const value of REQUIRED_VARS[key]) {
        expect(`${key}:${locale}:${body}`).toContain(value);
      }
      expect(body).toContain(NEXT_STEP[key][locale]);
      // The next step comes after what happened, never as the opening line.
      expect(rendered.lines[0]).not.toContain(NEXT_STEP[key][locale]);
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > every money subject still names the amount',
    (locale) => {
      for (const key of Object.keys(REQUIRED_VARS)) {
        if (key === 'quest.points_earned') continue;
        const rendered = renderNotificationCopy(
          key as NotificationEventKey,
          FULL_VARS,
          locale,
        );
        expect(`${key}:${rendered.subject}`).toContain('1,250.75 THB');
      }
    },
  );

  it('cashback.tracked in en > explains pending and that returns earn nothing', () => {
    const body = renderNotificationCopy(
      'cashback.tracked',
      FULL_VARS,
      'en',
    ).lines.join('\n');
    expect(body).toContain('cashback is now pending');
    expect(body).toContain('the store still has to confirm your order');
    expect(body).toContain('returned orders do not earn cashback');
  });

  // #3113, founder decision Q2 (2026-10-03): full refund, fee included.
  it.each([
    ['en', 'including the withdrawal fee, is back in your GoGoCash balance'],
    ['th', 'รวมค่าธรรมเนียมการถอน ได้คืนเข้ายอดเงิน GoGoCash ของคุณแล้ว'],
    ['vi', 'kể cả phí rút tiền, đã được hoàn vào số dư GoGoCash của bạn'],
  ] as const)(
    'withdrawal.returned in %s > says the full amount, fee included, is back and never prints a reason',
    (locale, refund) => {
      const rendered = renderNotificationCopy(
        'withdrawal.returned',
        FULL_VARS,
        locale,
      );
      const body = rendered.lines.join('\n');
      expect(rendered.locale).toBe(locale);
      expect(body).toContain(refund);
      // The return reason is admin-only. Even if a caller passed one, the
      // member copy has no slot for it.
      expect(body).not.toContain('account name mismatch');
    },
  );

  it('withdrawal.rejected in en > says the balance was not reduced', () => {
    const body = renderNotificationCopy(
      'withdrawal.rejected',
      FULL_VARS,
      'en',
    ).lines.join('\n');
    expect(body).toContain('Your balance was not reduced');
    expect(body).toContain('Reason: account name mismatch.');
  });

  it.each([...USER_LOCALES])(
    'in %s > the next step never promises an email, because the same lines go out as push and LINE text',
    (locale) => {
      for (const key of Object.keys(REQUIRED_VARS)) {
        const body = renderNotificationCopy(
          key as NotificationEventKey,
          FULL_VARS,
          locale,
        ).lines.join('\n');
        expect(`${key}:${body}`).not.toMatch(/e-?mail|อีเมล/i);
      }
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > given no optional values > then no email prints a blank or "undefined"',
    (locale) => {
      for (const key of Object.keys(REQUIRED_VARS)) {
        const rendered = renderNotificationCopy(
          key as NotificationEventKey,
          {},
          locale,
        );
        const copy = [rendered.subject, ...rendered.lines].join('\n');
        expect(copy).not.toContain('undefined');
        expect(copy).not.toMatch(/: *$/m);
        expect(rendered.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
      }
    },
  );
});

/**
 * #3473: the deadline is one instant, shown as a day in each locale's member
 * date format (the app's `formatDayIn`), on the Bangkok calendar.
 */
describe('notification copy catalog > payout-details requests (#3473)', () => {
  // 2026-11-09 03:10 UTC is 10:10 on the 9th in Bangkok.
  const DUE_VARS = {
    amount: '1,250.00',
    currency: 'THB',
    method: 'bank_transfer',
    reference: 'ref-7',
    dueAt: '2026-11-09T03:10:00.000Z',
  };

  it('deadline > given the same instant > then each locale shows its own day format', () => {
    const subject = (locale: 'en' | 'th' | 'vi') =>
      renderNotificationCopy(
        'withdrawal.payout_details_requested',
        DUE_VARS,
        locale,
      ).subject;

    expect(subject('en')).toContain('9 Nov 2026');
    expect(subject('th')).toContain('9 พ.ย. 2569');
    expect(subject('vi')).toContain('9 thg 11, 2026');
  });

  it('deadline > given an instant late on the UTC day > then the Bangkok day is the one shown', () => {
    // 2026-11-09 18:30 UTC is 01:30 on the 10th in Bangkok.
    const rendered = renderNotificationCopy(
      'withdrawal.payout_details_requested',
      { ...DUE_VARS, dueAt: '2026-11-09T18:30:00.000Z' },
      'en',
    );

    expect(rendered.text).toContain('10 Nov 2026');
    expect(rendered.text).not.toContain('9 Nov 2026');
  });

  it('deadline > given no usable instant > then the copy still reads in full, without a date', () => {
    for (const locale of USER_LOCALES) {
      for (const dueAt of [undefined, 'not-a-date']) {
        const rendered = renderNotificationCopy(
          'withdrawal.payout_details_requested',
          { amount: '1.00', currency: 'THB', dueAt },
          locale,
        );

        expect(rendered.locale).toBe(locale);
        expect(rendered.lines.length).toBeGreaterThan(1);
        expect(rendered.text).not.toMatch(/undefined|NaN|Invalid/);
      }
    }
  });

  it('expiry > given an amount > then every locale names the money and that it is back in the balance', () => {
    for (const locale of USER_LOCALES) {
      const rendered = renderNotificationCopy(
        'withdrawal.payout_details_expired',
        { amount: '1,250.00', currency: 'THB', reference: 'ref-7' },
        locale,
      );

      expect(rendered.locale).toBe(locale);
      expect(rendered.text).toContain('1,250.00 THB');
      expect(rendered.text).toContain('ref-7');
    }
  });

  it('deadline > given the Vietnamese copy > then the day is the latest day the member can act, in both lines', () => {
    const rendered = renderNotificationCopy(
      'withdrawal.payout_details_requested',
      DUE_VARS,
      'vi',
    );

    expect(rendered.subject).toContain('chậm nhất vào ngày 9 thg 11, 2026');
    expect(rendered.text).toContain('chậm nhất vào ngày 9 thg 11, 2026');
    expect(rendered.text).not.toContain('trước ngày');
  });

  it('deadline > given the Thai copy > then the amount line names the money being paid out', () => {
    const rendered = renderNotificationCopy(
      'withdrawal.payout_details_requested',
      DUE_VARS,
      'th',
    );

    expect(rendered.text).toContain(
      'ก่อนที่เราจะโอนเงินที่ถอน 1,250.00 THB ให้คุณ',
    );
    expect(rendered.text).not.toContain('ก่อนที่จะโอนเงินถอน');
  });
});

/**
 * #3473 slice 2: the day-12 reminder repeats the deadline in each locale's
 * member date format, on the Bangkok calendar, and the first notice's ending.
 */
describe('notification copy catalog > payout-details reminder (#3473)', () => {
  // The last instant of 12 Nov in Bangkok.
  const DUE_VARS = {
    amount: '1,250.00',
    currency: 'THB',
    method: 'bank_transfer',
    reference: 'ref-7',
    dueAt: '2026-11-12T16:59:59.999Z',
  };

  it('reminder > given the last instant of the stated day > then each locale names that Bangkok day in its own format', () => {
    const subject = (locale: 'en' | 'th' | 'vi') =>
      renderNotificationCopy(
        'withdrawal.payout_details_reminder',
        DUE_VARS,
        locale,
      ).subject;

    expect(subject('en')).toBe(
      'Reminder: update your bank details by 12 Nov 2026',
    );
    expect(subject('th')).toBe(
      'เตือนความจำ: อัปเดตข้อมูลบัญชีธนาคารภายในวันที่ 12 พ.ย. 2569',
    );
    expect(subject('vi')).toBe(
      'Nhắc nhở: cập nhật thông tin ngân hàng chậm nhất vào ngày 12 thg 11, 2026',
    );
  });

  it('reminder > given an amount > then every locale names the money and the reference, and English repeats the first notice ending word for word', () => {
    for (const locale of USER_LOCALES) {
      const rendered = renderNotificationCopy(
        'withdrawal.payout_details_reminder',
        DUE_VARS,
        locale,
      );
      expect(rendered.locale).toBe(locale);
      expect(rendered.text).toContain('1,250.00 THB');
      expect(rendered.text).toContain('ref-7');
    }
    const ending =
      'If the details are not updated in time, the request ends and the full amount, including the withdrawal fee, goes back to your GoGoCash balance.';
    expect(
      renderNotificationCopy(
        'withdrawal.payout_details_requested',
        DUE_VARS,
        'en',
      ).lines,
    ).toContain(ending);
    expect(
      renderNotificationCopy(
        'withdrawal.payout_details_reminder',
        DUE_VARS,
        'en',
      ).lines,
    ).toContain(ending);
  });

  it('reminder > given no usable instant > then the copy still reads in full, without a date', () => {
    for (const locale of USER_LOCALES) {
      for (const dueAt of [undefined, 'not-a-date']) {
        const rendered = renderNotificationCopy(
          'withdrawal.payout_details_reminder',
          { amount: '1.00', currency: 'THB', dueAt },
          locale,
        );
        expect(rendered.locale).toBe(locale);
        expect(rendered.lines.length).toBeGreaterThan(1);
        expect(rendered.text).not.toMatch(/undefined|NaN|Invalid/);
      }
    }
  });
});

/**
 * 18B (#4812) slice 2: the inviter is told when a paid Referral bonus is taken
 * back and when it is given back. The notice says what happened, gives the
 * amount and the reference, and closes with the house next step. It names the
 * Referral bonus, never the friend's shop, never points, and never asks for
 * money back.
 */
describe('notification copy catalog > a Referral bonus taken back or given back (#4812)', () => {
  const KEYS = [
    'referral.bonus_taken_back',
    'referral.bonus_restored',
  ] as const;
  const BONUS = {
    en: 'Referral bonus',
    th: 'โบนัสแนะนำเพื่อน',
    vi: 'Thưởng giới thiệu',
  } as const;
  const CLOSING = {
    en: ['You do not need to do anything.', 'Reference: ref-42'],
    th: ['คุณไม่ต้องทำอะไรเพิ่ม', 'เลขอ้างอิง: ref-42'],
    vi: ['Bạn không cần làm gì thêm.', 'Mã tham chiếu: ref-42'],
  } as const;
  const cases = USER_LOCALES.flatMap((locale) =>
    KEYS.map((key) => [key, locale] as const),
  );

  it.each(cases)(
    '%s in %s > names the Referral bonus and closes with the next step, never the shop, points or paying back',
    (key, locale) => {
      const rendered = renderNotificationCopy(key, FULL_VARS, locale);
      const copy = [rendered.subject, ...rendered.lines].join('\n');

      expect(rendered.locale).toBe(locale);
      expect(rendered.subject).toContain(BONUS[locale]);
      expect(rendered.lines.slice(-2)).toEqual(CLOSING[locale]);
      expect(copy).not.toContain('Shopee');
      expect(copy).not.toMatch(/pay back|repay|points/i);
      expect(copy).not.toContain('คะแนน');
      expect(copy).not.toContain('điểm');
    },
  );

  it.each([
    [
      'en',
      'If your balance was less than this amount, the rest comes off your next cashback; you never pay anything back.',
    ],
    [
      'th',
      'หากยอดเงินของคุณน้อยกว่านี้ ส่วนที่เหลือจะหักจากเงินคืนครั้งถัดไปของคุณ คุณไม่ต้องจ่ายเงินใดๆ ทั้งสิ้น',
    ],
    [
      'vi',
      'Nếu số dư của bạn thấp hơn số tiền này, phần còn lại sẽ được trừ vào tiền hoàn tiếp theo của bạn; bạn không bao giờ phải trả bất kỳ khoản tiền nào.',
    ],
  ] as const)(
    'referral.bonus_taken_back in %s > says a lower balance is covered by the next cashback and nothing is ever paid back',
    (locale, line) => {
      const taken = renderNotificationCopy(
        'referral.bonus_taken_back',
        FULL_VARS,
        locale,
      );
      const given = renderNotificationCopy(
        'referral.bonus_restored',
        FULL_VARS,
        locale,
      );
      expect(taken.lines[1]).toBe(line);
      expect(given.lines).not.toContain(line);
    },
  );
});

/**
 * #5722 slice 1.1: a security email says WHEN on the Bangkok clock, in the
 * reader's language. Senders pass one ISO-8601 instant (like `dueAt`) and each
 * locale formats it: the member day format, the 24-hour time and the zone
 * Intl names for Bangkok. Before this the sender pre-formatted
 * "2026-11-06 23:30 UTC" in every language, so a member in Bangkok or Ho Chi
 * Minh City read a sign-in at 06:30 on the 7th as the night of the 6th.
 */
describe('notification copy catalog > security times on the Bangkok clock (#5722)', () => {
  // 23:30 UTC on the 6th is 06:30 on the 7th in Bangkok (UTC+7, no DST).
  const LATE_UTC = '2026-11-06T23:30:00.000Z';
  const SECURITY_KEYS = [
    'security.new_sign_in',
    'security.email_changed',
  ] as const;

  it.each([
    ['en', 'When: 7 Nov 2026, 06:30 GMT+7'],
    ['th', 'เมื่อ: 7 พ.ย. 2569 06:30 น. GMT+7'],
    ['vi', 'Thời điểm: 06:30 GMT+7 7 thg 11, 2026'],
  ] as const)(
    'given a 23:30 UTC instant in %s > then the line names the next Bangkok day and its time',
    (locale, line) => {
      for (const key of SECURITY_KEYS) {
        const rendered = renderNotificationCopy(
          key,
          { occurredAt: LATE_UTC },
          locale,
        );
        expect({ key, lines: rendered.lines }).toEqual({
          key,
          lines: expect.arrayContaining([line]),
        });
        // Never the raw instant, never the UTC day, never a UTC label.
        expect(rendered.text).not.toContain('2026-11-06');
        expect(rendered.text).not.toContain('T23:30');
        expect(rendered.text).not.toContain('UTC');
        // The push and LINE text carry the same time.
        expect(rendered.push.body).toContain(line);
      }
    },
  );

  it('given a row written before #5722 with the old UTC text > then it re-renders on the Bangkok clock', () => {
    // The Activity feed re-renders stored vars, so old rows keep reading right.
    const rendered = renderNotificationCopy(
      'security.new_sign_in',
      { occurredAt: '2026-11-06 23:30 UTC' },
      'th',
    );
    expect(rendered.lines).toContain('เมื่อ: 7 พ.ย. 2569 06:30 น. GMT+7');
  });

  it('given a value that is not a time > then the line keeps the value as sent rather than a broken date', () => {
    for (const locale of USER_LOCALES) {
      for (const key of SECURITY_KEYS) {
        const rendered = renderNotificationCopy(
          key,
          { occurredAt: ' yesterday ' },
          locale,
        );
        expect(rendered.text).toContain('yesterday');
        expect(rendered.text).not.toMatch(/undefined|NaN|Invalid/);
      }
    }
  });

  it('given no time > then there is no When line and the copy still reads in full', () => {
    for (const locale of USER_LOCALES) {
      for (const key of SECURITY_KEYS) {
        const withTime = renderNotificationCopy(
          key,
          { occurredAt: LATE_UTC },
          locale,
        );
        for (const occurredAt of [undefined, '   ']) {
          const rendered = renderNotificationCopy(key, { occurredAt }, locale);
          expect(rendered.locale).toBe(locale);
          expect(rendered.lines.length).toBe(withTime.lines.length - 1);
          expect(rendered.text).not.toContain('GMT+7');
          expect(rendered.text).not.toMatch(/undefined|NaN|Invalid/);
        }
      }
    }
  });
});

/**
 * #5722 review round 1 (H1): the time and the day a member reads must not
 * follow the runtime's ICU data. Node 26.5.1 (CI and the API image) prints the
 * Thai time as "06:30 GMT+7" and Node 26.13 (ICU 79) as "06:30 น. GMT+7", so
 * copy built with `toLocaleString` changed with a Node patch bump and turned CI
 * red. The catalog now builds both lines from the Bangkok clock (UTC+7, no
 * DST) and fixed month names, and these are the strings members get.
 */
describe('notification copy catalog > Bangkok times and days without the runtime locale data (#5722)', () => {
  const fakeRuntimeLocaleData = () => [
    jest.spyOn(Date.prototype, 'toLocaleString').mockReturnValue('ICU'),
    jest.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('ICU'),
    jest.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue('ICU'),
    jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new Error('the copy read the runtime locale data');
    }),
  ];

  it('given a runtime whose locale data prints something else > then the When line and the deadline day are unchanged', () => {
    const spies = fakeRuntimeLocaleData();
    try {
      const when = (locale: 'en' | 'th' | 'vi') =>
        renderNotificationCopy(
          'security.new_sign_in',
          { occurredAt: '2026-11-06T23:30:00.000Z' },
          locale,
        ).lines;
      expect(when('en')).toContain('When: 7 Nov 2026, 06:30 GMT+7');
      expect(when('th')).toContain('เมื่อ: 7 พ.ย. 2569 06:30 น. GMT+7');
      expect(when('vi')).toContain('Thời điểm: 06:30 GMT+7 7 thg 11, 2026');

      const due = (locale: 'en' | 'th' | 'vi') =>
        renderNotificationCopy(
          'withdrawal.payout_details_requested',
          {
            amount: '1.00',
            currency: 'THB',
            dueAt: '2026-11-09T03:10:00.000Z',
          },
          locale,
        ).subject;
      expect(due('en')).toContain('9 Nov 2026');
      expect(due('th')).toContain('9 พ.ย. 2569');
      expect(due('vi')).toContain('9 thg 11, 2026');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  // 20:05 UTC on the 14th is 03:05 on the 15th in Bangkok, in every month.
  const EACH_MONTH = Array.from({ length: 12 }, (_, month) =>
    new Date(Date.UTC(2026, month, 14, 20, 5)).toISOString(),
  );

  it.each([
    [
      'en',
      [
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
      (month: string) => `When: 15 ${month} 2026, 03:05 GMT+7`,
    ],
    [
      'th',
      [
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
      (month: string) => `เมื่อ: 15 ${month} 2569 03:05 น. GMT+7`,
    ],
    [
      'vi',
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'],
      (month: string) => `Thời điểm: 03:05 GMT+7 15 thg ${month}, 2026`,
    ],
  ] as const)(
    'given an instant in each month in %s > then the month reads as the member date format names it',
    (locale, months, line) => {
      EACH_MONTH.forEach((occurredAt, index) => {
        const rendered = renderNotificationCopy(
          'security.new_sign_in',
          { occurredAt },
          locale,
        );
        expect({ index, lines: rendered.lines }).toEqual({
          index,
          lines: expect.arrayContaining([line(months[index])]),
        });
      });
    },
  );

  it('given New Year on the Bangkok clock > then the day, the year and midnight read on that clock', () => {
    // 17:00 UTC on 31 Dec 2026 is 00:00 on 1 Jan 2027 in Bangkok (BE 2570).
    const when = (locale: 'en' | 'th' | 'vi', occurredAt: string) =>
      renderNotificationCopy('security.email_changed', { occurredAt }, locale)
        .lines;
    const newYear = '2026-12-31T17:00:00.000Z';
    expect(when('en', newYear)).toContain('When: 1 Jan 2027, 00:00 GMT+7');
    expect(when('th', newYear)).toContain('เมื่อ: 1 ม.ค. 2570 00:00 น. GMT+7');
    expect(when('vi', newYear)).toContain(
      'Thời điểm: 00:00 GMT+7 1 thg 1, 2027',
    );
    // A minute earlier is still the old year.
    expect(when('th', '2026-12-31T16:59:00.000Z')).toContain(
      'เมื่อ: 31 ธ.ค. 2569 23:59 น. GMT+7',
    );
  });
});

/**
 * #5726 slice 5.6: the welcome email. These are the words the founder approves
 * in the PR, so they are pinned verbatim: a later wording change is a visible
 * edit here, not a silent one in the catalog.
 */
describe('notification copy catalog > the welcome email (#5726 slice 5.6)', () => {
  const WELCOME = {
    en: {
      subject: 'Welcome to GoGoCash',
      lines: [
        'Your email address is now verified on your GoGoCash account.',
        'We will email you about important things on your account, such as security alerts and deadlines to update your bank details.',
        'Other emails, such as cashback updates, are your choice. You can turn them on or off any time in Account Settings.',
        'If you did not verify this email address, contact support.',
      ],
      finePrint:
        'You are receiving this one-time email because you verified your email address on your GoGoCash account.',
    },
    th: {
      subject: 'ยินดีต้อนรับสู่ GoGoCash',
      lines: [
        'อีเมลของคุณได้รับการยืนยันในบัญชี GoGoCash เรียบร้อยแล้ว',
        'เราจะส่งอีเมลแจ้งเรื่องสำคัญของบัญชีให้คุณ เช่น การแจ้งเตือนด้านความปลอดภัยและกำหนดเวลาอัปเดตข้อมูลบัญชีธนาคาร',
        'อีเมลอื่น ๆ เช่น การอัปเดตเรื่องเงินคืน เป็นตัวเลือกของคุณ คุณเปิดหรือปิดได้ทุกเมื่อที่การตั้งค่าบัญชี',
        'หากคุณไม่ได้ยืนยันอีเมลนี้ กรุณาติดต่อฝ่ายช่วยเหลือ',
      ],
      finePrint:
        'คุณได้รับอีเมลฉบับนี้เพียงครั้งเดียว เพราะคุณยืนยันอีเมลของบัญชี GoGoCash ของคุณ',
    },
    vi: {
      subject: 'Chào mừng bạn đến với GoGoCash',
      lines: [
        'Email của bạn đã được xác minh trên tài khoản GoGoCash.',
        'Chúng tôi sẽ gửi email cho bạn về những việc quan trọng của tài khoản, như cảnh báo bảo mật và hạn cập nhật thông tin ngân hàng.',
        'Các email khác, như cập nhật về hoàn tiền, là lựa chọn của bạn. Bạn có thể bật hoặc tắt bất cứ lúc nào trong Cài đặt tài khoản.',
        'Nếu bạn không xác minh email này, hãy liên hệ bộ phận hỗ trợ.',
      ],
      finePrint:
        'Bạn nhận được email này một lần duy nhất vì bạn đã xác minh email của tài khoản GoGoCash.',
    },
  } as const;

  it.each(USER_LOCALES)(
    'words > given %s > then the subject, the four lines and the fine print are exactly the approved words',
    (locale) => {
      const rendered = renderNotificationCopy('account.welcome', {}, locale);

      expect(rendered.locale).toBe(locale);
      expect(rendered.subject).toBe(WELCOME[locale].subject);
      expect(rendered.lines).toEqual(WELCOME[locale].lines);
      expect(rendered.finePrint).toBe(WELCOME[locale].finePrint);
    },
  );

  // "No promotional content" made mechanical. A word list cannot prove a
  // message is not marketing, but it stops the usual drift: an offer, a
  // discount, a link, a number to chase. The approved words above are the
  // real contract; this fails first when someone adds a sales line.
  const PROMOTIONAL: Record<(typeof USER_LOCALES)[number], RegExp> = {
    en: /\b(offers?|discounts?|deals?|sales?|promo\w*|coupons?|vouchers?|free|bonus\w*|earn\b|up to|limited|win|prizes?|rewards?|shop now|download|invite)\b|%/i,
    th: /ส่วนลด|โปรโมชั่น|คูปอง|ฟรี|โบนัส|ข้อเสนอ|รางวัล|ชวนเพื่อน|ช้อปเลย|ดาวน์โหลด|%/,
    vi: /giảm giá|khuyến mãi|ưu đãi|mã giảm|miễn phí|thưởng|quà tặng|mời bạn bè|mua sắm ngay|tải|%/i,
  };

  it('no promotion > given a promotional sentence in each language > then the word lists do match it (the guard below is not vacuous)', () => {
    expect(PROMOTIONAL.en.test('Get 10% off your next purchase today')).toBe(
      true,
    );
    expect(PROMOTIONAL.en.test('Earn a free bonus with this offer')).toBe(true);
    expect(PROMOTIONAL.th.test('รับส่วนลดและโปรโมชั่นพิเศษ')).toBe(true);
    expect(PROMOTIONAL.th.test('ฟรี โบนัส ทุกวัน')).toBe(true);
    expect(PROMOTIONAL.vi.test('Nhận ưu đãi giảm giá hôm nay')).toBe(true);
    expect(PROMOTIONAL.vi.test('Miễn phí quà tặng')).toBe(true);
  });

  it.each(USER_LOCALES)(
    'no promotion > given %s > then there is no offer, link, amount or call to buy anywhere in it',
    (locale) => {
      const rendered = renderNotificationCopy(
        'account.welcome',
        // Every slot a caller could fill: the welcome must ignore all of them.
        FULL_VARS,
        locale,
      );
      const everything = [
        rendered.subject,
        ...rendered.lines,
        rendered.finePrint ?? '',
        rendered.text,
      ].join('\n');

      expect(everything).not.toMatch(PROMOTIONAL[locale]);
      expect(everything).not.toMatch(/https?:|www\.|\.com\b|\.co\b/i);
      // No amount, merchant or reference from the vars leaks into it.
      expect(everything).not.toContain(FULL_VARS.amount);
      expect(everything).not.toContain(FULL_VARS.merchant);
      expect(everything).not.toContain(FULL_VARS.reference);
    },
  );

  it.each(USER_LOCALES)(
    'fine print > given %s > then the plain text ends with the welcome fine print and never claims notifications are on',
    (locale) => {
      const rendered = renderNotificationCopy('account.welcome', {}, locale);

      expect(rendered.text.endsWith(WELCOME[locale].finePrint)).toBe(true);
      // The shared sign-off says email notifications are switched on. The
      // welcome is sent whether or not they are, so it must not say so.
      expect(rendered.text).not.toContain(SHARED_SIGN_OFF[locale]);
      expect(rendered.finePrint).not.toMatch(
        /notifications? (are|is) (switched )?on|เปิดการแจ้งเตือน|đang được bật/i,
      );
      // And it is the plain text only: push has no room for it.
      expect(rendered.push.body).not.toContain(WELCOME[locale].finePrint);
    },
  );

  it.each(USER_LOCALES)(
    'fine print > given %s > then every other event still ends with the shared opt-out line and has no fine print of its own',
    (locale) => {
      for (const key of NOTIFICATION_EVENT_KEYS) {
        if (key === 'account.welcome') continue;
        const rendered = renderNotificationCopy(key, FULL_VARS, locale);
        expect(rendered.finePrint).toBeUndefined();
        expect(rendered.text).toContain(SHARED_SIGN_OFF[locale]);
      }
    },
  );

  it('fallback > given a language with no translation > then the whole welcome, fine print included, is English', () => {
    const rendered = renderNotificationCopy('account.welcome', {}, 'fr');

    expect(rendered.locale).toBe('en');
    expect(rendered.subject).toBe(WELCOME.en.subject);
    expect(rendered.finePrint).toBe(WELCOME.en.finePrint);
    expect(rendered.text.endsWith(WELCOME.en.finePrint)).toBe(true);
  });

  it('given a translation without its own fine print > then English wording is used whole, never a Thai body over an English fine print', () => {
    // Whole-message fallback: the fine print follows the entry that rendered.
    const original = NOTIFICATION_COPY_CATALOG.th['account.welcome'];
    try {
      (NOTIFICATION_COPY_CATALOG.th as Record<string, unknown>)[
        'account.welcome'
      ] = { subject: () => '', lines: () => [] };
      const rendered = renderNotificationCopy('account.welcome', {}, 'th');
      expect(rendered.locale).toBe('en');
      expect(rendered.lines).toEqual(WELCOME.en.lines);
      expect(rendered.finePrint).toBe(WELCOME.en.finePrint);
    } finally {
      (NOTIFICATION_COPY_CATALOG.th as Record<string, unknown>)[
        'account.welcome'
      ] = original;
    }
  });
});

/** The shared fine print each locale appends to the plain text (first line). */
const SHARED_SIGN_OFF = {
  en: 'You are receiving this because email notifications are switched on for your GoGoCash account.',
  th: 'คุณได้รับอีเมลนี้เพราะเปิดการแจ้งเตือนทางอีเมลไว้สำหรับบัญชี GoGoCash ของคุณ',
  vi: 'Bạn nhận được email này vì thông báo qua email đang được bật cho tài khoản GoGoCash của bạn.',
} as const;
