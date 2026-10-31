import {
  NOTIFICATION_ACTIVITY_EVENT_KEYS,
  NOTIFICATION_ACTIVITY_PATHS,
  isNotificationActivityEventKey,
  resolveNotificationActivityPath,
} from '@gogocash/contracts';

import {
  NOTIFICATION_EVENT_CATALOG,
  NOTIFICATION_EVENT_KEYS,
} from './notification-event.catalog';

/**
 * `packages/contracts` cannot import `apps/api`, so the eleven event keys are
 * written down twice. This file is the reason that is safe: the duplication is
 * a compile-time-free copy held in place by an assertion, not by discipline.
 *
 * Without it, adding a twelfth catalog event would ship an API that dispatches
 * it, a ledger that stores it, and a screen that silently drops it.
 */
describe('notification activity contract parity', () => {
  it('given the shared contract > then its event keys are the catalog keys, in order', () => {
    expect([...NOTIFICATION_ACTIVITY_EVENT_KEYS]).toEqual([
      ...NOTIFICATION_EVENT_KEYS,
    ]);
  });

  it('given every catalog key > then the contract recognises it', () => {
    for (const key of NOTIFICATION_EVENT_KEYS) {
      expect(isNotificationActivityEventKey(key)).toBe(true);
    }
  });

  it('given every event key > then it resolves to a declared destination', () => {
    for (const key of NOTIFICATION_ACTIVITY_EVENT_KEYS) {
      const path = resolveNotificationActivityPath(key);
      expect(NOTIFICATION_ACTIVITY_PATHS).toContain(path);
    }
  });

  it('given a money or rewards event > then it opens the screen holding that balance', () => {
    // The ticket's rule, made mechanical: a money row goes where the money is.
    expect(resolveNotificationActivityPath('cashback.confirmed')).toBe(
      '/wallet',
    );
    expect(resolveNotificationActivityPath('withdrawal.paid')).toBe('/wallet');
    expect(resolveNotificationActivityPath('referral.friend_joined')).toBe(
      '/referral',
    );
  });

  it('given a Referral bonus taken back or given back > then it opens the wallet, where the balance moved', () => {
    // 18B (#4812): the push and the Activity row land on the same page.
    expect(resolveNotificationActivityPath('referral.bonus_taken_back')).toBe(
      '/wallet',
    );
    expect(resolveNotificationActivityPath('referral.bonus_restored')).toBe(
      '/wallet',
    );
  });

  it('given a security event > then it opens Account Settings, not the wallet', () => {
    // A member reading "your email was changed" needs the screen where they can
    // act on it. `/language` is the route Account Settings lives at.
    expect(resolveNotificationActivityPath('security.email_changed')).toBe(
      '/language',
    );
    expect(resolveNotificationActivityPath('security.new_sign_in')).toBe(
      '/language',
    );
  });

  it('given every destination > then it is a relative in-app path', () => {
    for (const path of NOTIFICATION_ACTIVITY_PATHS) {
      // Never an absolute URL and never protocol-relative: a row's destination
      // is navigated, so anything that could leave the app is a redirect.
      expect(path.startsWith('/')).toBe(true);
      expect(path.startsWith('//')).toBe(false);
      expect(path).not.toMatch(/^\w+:/);
    }
  });

  it('given the catalog > then every event has a category the contract declares', () => {
    for (const key of NOTIFICATION_EVENT_KEYS) {
      expect(['money', 'rewards', 'security']).toContain(
        NOTIFICATION_EVENT_CATALOG[key].category,
      );
    }
  });
});
