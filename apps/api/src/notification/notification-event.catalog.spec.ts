import {
  NOTIFICATION_EVENT_CATALOG,
  NOTIFICATION_EVENT_KEYS,
  isNotificationEventKey,
  renderNotificationEvent,
} from './notification-event.catalog';

describe('notification event catalog', () => {
  it('catalog > given the shipped key list > then every key has a definition', () => {
    for (const key of NOTIFICATION_EVENT_KEYS) {
      expect(NOTIFICATION_EVENT_CATALOG[key]).toBeDefined();
      expect(NOTIFICATION_EVENT_CATALOG[key].key).toBe(key);
    }
  });

  it('catalog > given the money/account events the product asked for > then all are catalogued', () => {
    // The catalog is the contract: wiring can lag, the catalogue may not.
    expect([...NOTIFICATION_EVENT_KEYS].sort()).toEqual(
      [
        'account.welcome',
        'cashback.confirmed',
        'cashback.tracked',
        'referral.bonus_credited',
        'referral.bonus_restored',
        'referral.bonus_taken_back',
        'referral.friend_joined',
        'security.email_changed',
        'security.new_sign_in',
        'quest.points_earned',
        'withdrawal.approved',
        'withdrawal.paid',
        'withdrawal.payout_details_expired',
        'withdrawal.payout_details_reminder',
        'withdrawal.payout_details_requested',
        'withdrawal.rejected',
        'withdrawal.requested',
        'withdrawal.returned',
      ].sort(),
    );
  });

  // #3473: the member has to act on the deadline notice, and needs the expiry
  // notice to know their money is back. Both go out whatever the marketing
  // preference says, on the same channels as a rejection.
  it('catalog > given the payout-details requests > then all three are money events sent regardless of the opt-out, on every transactional channel', () => {
    for (const key of [
      'withdrawal.payout_details_requested',
      'withdrawal.payout_details_reminder',
      'withdrawal.payout_details_expired',
    ] as const) {
      expect(NOTIFICATION_EVENT_CATALOG[key]).toEqual({
        key,
        category: 'money',
        channels: ['email', 'push', 'line'],
        alwaysSend: true,
        label: expect.any(String),
      });
    }
  });

  it('catalog > given a security event > then it is always sent (opt-out cannot silence it)', () => {
    expect(
      NOTIFICATION_EVENT_CATALOG['security.email_changed'].alwaysSend,
    ).toBe(true);
    expect(NOTIFICATION_EVENT_CATALOG['security.new_sign_in'].alwaysSend).toBe(
      true,
    );
  });

  it('catalog > given a money event > then it respects the opt-out', () => {
    expect(NOTIFICATION_EVENT_CATALOG['withdrawal.paid'].alwaysSend).toBe(
      false,
    );
    expect(NOTIFICATION_EVENT_CATALOG['cashback.confirmed'].alwaysSend).toBe(
      false,
    );
  });

  it('catalog > lists push on exactly the intended live transactional events', () => {
    const pushEvents = NOTIFICATION_EVENT_KEYS.filter((key) =>
      NOTIFICATION_EVENT_CATALOG[key].channels.includes('push'),
    );

    expect(pushEvents.sort()).toEqual(
      [
        'cashback.confirmed',
        'quest.points_earned',
        'referral.bonus_credited',
        'referral.bonus_restored',
        'referral.bonus_taken_back',
        'referral.friend_joined',
        'withdrawal.approved',
        'withdrawal.paid',
        'withdrawal.payout_details_expired',
        'withdrawal.payout_details_reminder',
        'withdrawal.payout_details_requested',
        'withdrawal.rejected',
        'withdrawal.returned',
      ].sort(),
    );
  });

  // #3113: a returned bank transfer is a money event the member has to act on
  // (fix the payout method), so it goes out like a rejection and respects the
  // opt-out like every money event.
  it('catalog > given a returned transfer > then it reaches the member like the other withdrawal outcomes and respects the opt-out', () => {
    expect(NOTIFICATION_EVENT_CATALOG['withdrawal.returned']).toEqual({
      key: 'withdrawal.returned',
      category: 'money',
      channels: NOTIFICATION_EVENT_CATALOG['withdrawal.rejected'].channels,
      alwaysSend: false,
      label: 'Withdrawal returned by the bank',
    });
  });

  // 18B (#4812): the inviter's own balance moved, so a Referral bonus taken back
  // or given back goes out like a returned transfer: a money event on every
  // transactional channel that respects the opt-out.
  it('catalog > given a Referral bonus taken back or given back > then each is a money event sent like a returned transfer', () => {
    for (const [key, label] of [
      ['referral.bonus_taken_back', 'Referral bonus taken back'],
      ['referral.bonus_restored', 'Referral bonus given back'],
    ] as const) {
      expect(NOTIFICATION_EVENT_CATALOG[key]).toEqual({
        key,
        category: 'money',
        channels: NOTIFICATION_EVENT_CATALOG['withdrawal.returned'].channels,
        alwaysSend: false,
        label,
      });
    }
  });

  it('catalog > keeps unwired and always-send security events off push', () => {
    for (const key of [
      'cashback.tracked',
      'withdrawal.requested',
      'security.email_changed',
      'security.new_sign_in',
    ] as const) {
      expect(NOTIFICATION_EVENT_CATALOG[key].channels).toEqual([
        'email',
        'line',
      ]);
    }
  });

  it('catalog > lists LINE on every event but the welcome, and every other event is money, rewards or security', () => {
    // LINE may carry transactional messages only (policy: no LINE promo). The
    // catalog holds nothing else, so listing it is safe; the flag, the token,
    // a linked account and the member opt-in still gate each send. The welcome
    // (#5726 slice 5.6) is an email only, so it is the one event that does not
    // list LINE, and its own category keeps it out of the LINE gate as well.
    for (const key of NOTIFICATION_EVENT_KEYS) {
      if (key === 'account.welcome') continue;
      expect(NOTIFICATION_EVENT_CATALOG[key].channels).toContain('line');
      expect(['money', 'rewards', 'security']).toContain(
        NOTIFICATION_EVENT_CATALOG[key].category,
      );
    }
  });

  it('catalog > given the welcome (#5726 slice 5.6) > then it is an email only, always sent, with no Activity row', () => {
    const welcome = NOTIFICATION_EVENT_CATALOG['account.welcome'];
    expect(welcome.category).toBe('welcome');
    // No push and no LINE: it is one email, not a message on every channel.
    expect(welcome.channels).toEqual(['email']);
    // A new member has no preference row and email_enabled is off by default,
    // so under the opt-in the welcome would reach almost nobody.
    expect(welcome.alwaysSend).toBe(true);
    // The Activity screen lists money and security events; a welcome row would
    // need a new Activity category in the shared contract and the app.
    expect(welcome.inApp).toBe(false);
    expect(welcome.label).toBe('Welcome');
  });

  it('catalog > given any event but the welcome > then it keeps its Activity row', () => {
    const withoutRow = NOTIFICATION_EVENT_KEYS.filter(
      (key) => NOTIFICATION_EVENT_CATALOG[key].inApp === false,
    );
    expect(withoutRow).toEqual(['account.welcome']);
  });

  it('render > given a withdrawal.paid payload > then subject and bodies interpolate it', () => {
    const rendered = renderNotificationEvent('withdrawal.paid', {
      amount: '25.00',
      currency: 'USDT',
      method: 'minipay_manual',
      reference: 'abc123',
    });

    expect(rendered.subject).toContain('25.00 USDT');
    expect(rendered.text).toContain('25.00 USDT');
    expect(rendered.lines.join(' ')).toContain('25.00 USDT');
    expect(rendered.lines.length).toBeGreaterThan(0);
  });

  // Note: the catalog no longer renders HTML or escapes values — it returns raw
  // body `lines`. Escaping is now the email render layer's responsibility and is
  // covered in src/email/branded-email.renderer.spec.ts (BrandedEmailRenderer >
  // renderNotification escapes HTML in body lines).

  it('render > given every catalogued event > then it produces a non-empty subject and text', () => {
    for (const key of NOTIFICATION_EVENT_KEYS) {
      const rendered = renderNotificationEvent(key, {
        amount: '1.00',
        currency: 'THB',
        merchant: 'Shop',
        method: 'minipay_manual',
        reference: 'ref',
        points: '10',
        questName: 'Quest',
        reason: 'reason',
        occurredAt: '2026-07-25T00:00:00.000Z',
        detail: 'detail',
      });
      expect(rendered.subject.trim().length).toBeGreaterThan(0);
      expect(rendered.text.trim().length).toBeGreaterThan(0);
      expect(rendered.lines.length).toBeGreaterThan(0);
    }
  });

  it('isNotificationEventKey > given an unknown key > then it is rejected', () => {
    expect(isNotificationEventKey('withdrawal.paid')).toBe(true);
    expect(isNotificationEventKey('withdrawal.exploded')).toBe(false);
  });
});
