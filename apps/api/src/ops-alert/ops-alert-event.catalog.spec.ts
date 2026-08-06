import {
  OPS_ALERT_EVENT_CATALOG,
  OPS_ALERT_EVENT_KEYS,
  renderOpsAlertEvent,
  type OpsAlertEventKey,
} from './ops-alert-event.catalog';

describe('ops alert catalog', () => {
  it('defines every declared key, so a key cannot be referenced without copy', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      expect(OPS_ALERT_EVENT_CATALOG[key]?.key).toBe(key);
    }
    expect(Object.keys(OPS_ALERT_EVENT_CATALOG).sort()).toEqual(
      [...OPS_ALERT_EVENT_KEYS].sort(),
    );
  });

  it.each(OPS_ALERT_EVENT_KEYS)(
    '%s renders a non-empty subject and body with no vars at all',
    (key) => {
      const rendered = renderOpsAlertEvent(key, {});

      expect(rendered.subject.trim()).not.toBe('');
      expect(rendered.lines.length).toBeGreaterThan(0);
      // A missing amount must degrade to prose, never to "undefined" or "NaN"
      // in an operator's inbox.
      expect(rendered.text).not.toMatch(/undefined|null|NaN|\[object/i);
    },
  );

  it('formats money from the caller-supplied strings without reformatting', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '1,500.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '507f1f77bcf86cd799439011',
      userRef: '439011',
    });

    expect(rendered.subject).toBe('New withdrawal request — 1,500.00 THB');
    expect(rendered.text).toContain('Method: bank_transfer');
    expect(rendered.text).toContain('Member ref: 439011');
  });

  it('omits optional detail lines instead of printing empty labels', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '10',
      currency: 'USD',
      method: '   ',
    });

    expect(rendered.text).not.toContain('Method:');
    expect(rendered.text).not.toContain('Withdrawal id:');
    expect(rendered.lines.every((line) => line.trim().length > 0)).toBe(true);
  });

  it('signs off as an internal alert and never offers a member opt-out', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      const { text } = renderOpsAlertEvent(key, {});

      expect(text).toContain('automated internal GoGoCash operations alert');
      // The member catalog's sign-off tells the reader to turn notifications off
      // in Account Settings. An ops mailbox has no account and no such control,
      // so that copy must never leak into these.
      expect(text).not.toMatch(/account settings/i);
      expect(text).not.toMatch(/turn them off/i);
      expect(text).not.toMatch(/your GoGoCash account/i);
    }
  });

  /**
   * PDPA guard. These alerts go to an internal distribution list, so the blast
   * radius of leaking member contact data is wider than a single inbox.
   */
  it('carries no member contact data', () => {
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '900',
      currency: 'THB',
      reference: '507f1f77bcf86cd799439011',
      userRef: '439011',
    });

    // No email address anywhere in the body.
    expect(rendered.text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    // No phone-shaped value. Deliberately not a bare "9+ digits in a row" rule:
    // a Mongo ObjectId hex legitimately contains long digit runs (the reference
    // above ends in 799439011), so that rule would fail on correct output and
    // teach the next person to weaken the assertion.
    expect(rendered.text).not.toMatch(/(?:\+|\b0)\d[\d\s-]{7,}\d/);
  });

  it('never interpolates a value the caller did not supply', () => {
    // Guards against a future edit reading a member field off some ambient
    // context: the only member-identifying string present must be the masked ref.
    const rendered = renderOpsAlertEvent('ops.withdrawal.requested', {
      amount: '900',
      currency: 'THB',
      userRef: '439011',
    });

    expect(rendered.text).toContain('439011');
    expect(rendered.text).not.toMatch(/bank|account number|wallet|iban/i);
  });

  it('pluralises the batch subject from the caller-supplied count', () => {
    const withCount = renderOpsAlertEvent('ops.offers.pending_review_batch', {
      count: '12',
      items: 'Banana IT, Adidas',
      reference: 'abc123',
    });
    expect(withCount.subject).toBe('12 offer(s) awaiting review');
    expect(withCount.text).toContain('Offers: Banana IT, Adidas');

    // No count is still a coherent sentence, not "undefined offer(s)".
    const withoutCount = renderOpsAlertEvent(
      'ops.offers.pending_review_batch',
      {},
    );
    expect(withoutCount.subject).toBe('Offers awaiting review');
    expect(withoutCount.text).toContain('added new offer(s)');
  });

  // IMPORTANT 3 (final whole-branch review): this alert used to tell the
  // operator to "Review and clear them in Admin → Stuck reservations", but
  // that admin panel is never mounted (no page, route, or API client) in this
  // branch. Point at the real superadmin endpoints instead of a screen that
  // does not exist.
  it('tells the operator the real endpoint, not an unmounted admin screen', () => {
    const rendered = renderOpsAlertEvent(
      'ops.affiliate.stuck_mint_reservations',
      { count: '3' },
    );

    expect(rendered.text).toContain('GET /admin/affiliate/stuck-reservations');
    expect(rendered.text).toContain(
      'POST /admin/affiliate/stuck-reservations/clear',
    );
    expect(rendered.text).not.toMatch(/Admin\s*(→|->)\s*Stuck reservations/i);
  });

  it('gives every event a header tag, so internal mail is scannable', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      const definition = OPS_ALERT_EVENT_CATALOG[key as OpsAlertEventKey];
      expect(definition.tag.trim()).not.toBe('');
      expect(definition.label.trim()).not.toBe('');
    }
  });
});
