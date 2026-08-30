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
