import { USER_LOCALES } from '@gogocash/contracts';

import {
  NOTIFICATION_COPY_CATALOG,
  renderNotificationCopy,
} from './notification-copy.catalog';
import {
  NOTIFICATION_EVENT_KEYS,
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
 * GoGoPass trial reminder (brief slice C2): "{end−3d} — we remind you".
 *
 * The date is an ISO instant formatted per locale on the Bangkok clock at
 * render time, so the Activity row re-renders it in whatever language the
 * member reads later. The copy never states a price: prices come only from
 * the store offering, which the server does not have.
 */
describe('notification copy catalog > gogopass.trial_ending', () => {
  // 30 Oct 2026 01:30 in Bangkok, but still 29 Oct in UTC.
  const ENDS_AT = '2026-10-29T18:30:00.000Z';

  it.each([
    ['en', '30 October 2026'],
    ['th', '30 ตุลาคม 2569'],
    ['vi', '30 tháng 10, 2026'],
  ])(
    'in %s > states the trial end date on the Bangkok calendar (%s)',
    (locale, expected) => {
      const rendered = renderNotificationCopy(
        'gogopass.trial_ending',
        { endsAt: ENDS_AT, store: 'app_store' },
        locale,
      );
      expect(rendered.locale).toBe(locale);
      expect(rendered.subject).toContain(expected);
      expect(rendered.push.body).toContain(expected);
    },
  );

  it.each([
    ['app_store', 'App Store'],
    ['play_store', 'Google Play'],
    ['web', 'Manage subscription'],
  ])(
    'in en with store %s > tells the member where to cancel (%s) and the 24h rule',
    (store, where) => {
      const body = renderNotificationCopy(
        'gogopass.trial_ending',
        { endsAt: ENDS_AT, store },
        'en',
      ).push.body;
      expect(body).toContain(where);
      expect(body).toContain('24 hours');
      expect(body).toMatch(/automatically/i);
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > names the store and the Manage subscription wording the app uses',
    (locale) => {
      const render = (store: string) =>
        renderNotificationCopy(
          'gogopass.trial_ending',
          { endsAt: ENDS_AT, store },
          locale,
        ).push.body;
      expect(render('app_store')).toContain('App Store');
      expect(render('play_store')).toContain('Google Play');
      expect(render('web')).toContain(
        {
          en: 'Manage subscription',
          th: 'จัดการการสมัครสมาชิก',
          vi: 'Quản lý gói đăng ký',
        }[locale],
      );
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > never states a price or a trial length the server cannot know',
    (locale) => {
      for (const store of ['app_store', 'play_store', 'web', undefined]) {
        const rendered = renderNotificationCopy(
          'gogopass.trial_ending',
          { endsAt: ENDS_AT, store },
          locale,
        );
        const copy = [rendered.subject, ...rendered.lines].join('\n');
        expect(copy).not.toMatch(/฿|THB|\b49\b|\b490\b/);
        expect(copy).not.toMatch(/month|เดือน|tháng dùng thử/i);
      }
    },
  );

  it.each([...USER_LOCALES])(
    'in %s > given no or an invalid end date > then it still renders a complete sentence',
    (locale) => {
      for (const endsAt of [undefined, '', 'not-a-date']) {
        const rendered = renderNotificationCopy(
          'gogopass.trial_ending',
          { endsAt, store: 'play_store' },
          locale,
        );
        expect(rendered.locale).toBe(locale);
        expect(rendered.subject.trim().length).toBeGreaterThan(0);
        expect(rendered.subject).not.toContain('undefined');
        expect(rendered.subject).not.toContain('Invalid');
        expect(rendered.push.body).not.toContain('Invalid');
      }
    },
  );

  it('given an unknown store > then it falls back to a generic cancel instruction', () => {
    const body = renderNotificationCopy(
      'gogopass.trial_ending',
      { endsAt: ENDS_AT, store: 'amazon' },
      'en',
    ).push.body;
    expect(body).toContain('where you subscribed');
    expect(body).not.toContain('amazon');
  });
});
