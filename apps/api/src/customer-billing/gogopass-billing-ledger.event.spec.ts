import { parseRevenueCatBillingEvent } from './gogopass-billing-ledger.event';

const receivedAt = new Date('2026-09-27T05:00:00.000Z');
const appUserId = '11111111-2222-4333-8444-555555555555';

function payload(event: Record<string, unknown>) {
  return {
    api_version: '1.0',
    event: {
      id: 'evt-1',
      type: 'RENEWAL',
      app_user_id: appUserId,
      original_app_user_id: '$RCAnonymousID:abc',
      aliases: [appUserId, '$RCAnonymousID:abc'],
      event_timestamp_ms: Date.parse('2026-09-27T04:59:00.000Z'),
      purchased_at_ms: Date.parse('2026-09-27T04:58:00.000Z'),
      expiration_at_ms: Date.parse('2026-10-27T04:58:00.000Z'),
      environment: 'PRODUCTION',
      store: 'PLAY_STORE',
      product_id: 'gogopass_monthly_thb_v2',
      period_type: 'NORMAL',
      transaction_id: 'GPA.1234-5678-9012-34567..1',
      original_transaction_id: 'GPA.1234-5678-9012-34567',
      price: 1.52,
      price_in_purchased_currency: 49,
      currency: 'THB',
      is_family_share: false,
      country_code: 'TH',
      takehome_percentage: 0.85,
      subscriber_attributes: {
        $email: { value: 'member@example.com', updated_at_ms: 1 },
      },
      ...event,
    },
  };
}

describe('parseRevenueCatBillingEvent', () => {
  it('maps a verified renewal to one ledger row in integer satang', () => {
    const parsed = parseRevenueCatBillingEvent(payload({}), receivedAt);

    expect(parsed).toEqual({
      kind: 'record',
      appUserIds: [appUserId, '$RCAnonymousID:abc'],
      row: {
        app_user_id: appUserId,
        currency: 'THB',
        environment: 'production',
        event_id: 'evt-1',
        event_type: 'renewal',
        expires_at: new Date('2026-10-27T04:58:00.000Z'),
        is_family_share: false,
        observed_at: new Date('2026-09-27T04:59:00.000Z'),
        original_transaction_id: 'GPA.1234-5678-9012-34567',
        period_type: 'normal',
        price_minor: 4_900,
        product_id: 'gogopass_monthly_thb_v2',
        provider: 'revenuecat',
        provider_event_type: 'RENEWAL',
        purchased_at: new Date('2026-09-27T04:58:00.000Z'),
        received_at: receivedAt,
        store: 'play_store',
        store_transaction_id: 'GPA.1234-5678-9012-34567..1',
        verification: 'reported',
      },
    });
  });

  it('never copies subscriber attributes, storefront country, USD price or take-home share', () => {
    const parsed = parseRevenueCatBillingEvent(payload({}), receivedAt);
    const serialized = JSON.stringify(parsed);

    expect(serialized).not.toContain('member@example.com');
    expect(serialized).not.toContain('subscriber_attributes');
    expect(serialized).not.toContain('country');
    expect(serialized).not.toContain('takehome');
    expect(serialized).not.toContain('1.52');
  });

  it.each([
    ['INITIAL_PURCHASE', 'initial'],
    ['RENEWAL', 'renewal'],
    ['PRODUCT_CHANGE', 'product_change'],
    ['UNCANCELLATION', 'uncancel'],
    ['BILLING_ISSUE', 'billing_issue'],
    ['EXPIRATION', 'expiration'],
    ['REFUND_REVERSED', 'refund_reversed'],
  ])('maps %s to %s', (type, eventType) => {
    const parsed = parseRevenueCatBillingEvent(payload({ type }), receivedAt);
    expect(parsed).toMatchObject({
      kind: 'record',
      row: { event_type: eventType },
    });
  });

  it('records a trial start with a zero price and the trial period', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({
        type: 'INITIAL_PURCHASE',
        period_type: 'TRIAL',
        price: 0,
        price_in_purchased_currency: 0,
      }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      kind: 'record',
      row: { event_type: 'initial', period_type: 'trial', price_minor: 0 },
    });
  });

  it('classifies a customer-support cancellation as a refund with a negative amount', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({
        type: 'CANCELLATION',
        cancel_reason: 'CUSTOMER_SUPPORT',
        price: -1.52,
        price_in_purchased_currency: -49,
      }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      kind: 'record',
      row: {
        event_type: 'refund',
        price_minor: -4_900,
        reason: 'customer_support',
      },
    });
  });

  it('classifies a negative-price cancellation as a refund even without the reason', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({
        type: 'CANCELLATION',
        cancel_reason: 'UNKNOWN',
        price_in_purchased_currency: -490,
      }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      kind: 'record',
      row: { event_type: 'refund', price_minor: -49_000 },
    });
  });

  it('keeps a voluntary cancellation as a cancel', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({
        type: 'CANCELLATION',
        cancel_reason: 'UNSUBSCRIBE',
        price_in_purchased_currency: 0,
      }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      kind: 'record',
      row: { event_type: 'cancel', reason: 'unsubscribe' },
    });
  });

  it.each([
    ['CANCELLATION', 'cancel', { cancel_reason: 'UNSUBSCRIBE' }],
    ['UNCANCELLATION', 'uncancel', {}],
    ['BILLING_ISSUE', 'billing_issue', {}],
    ['EXPIRATION', 'expiration', { expiration_reason: 'UNSUBSCRIBE' }],
    // RevenueCat reports an upgrade/downgrade charge on the accompanying
    // RENEWAL (App Store) or INITIAL_PURCHASE (Play) event, not here.
    [
      'PRODUCT_CHANGE',
      'product_change',
      { new_product_id: 'gogopass_annual_thb_v2' },
    ],
    ['TRANSFER', 'transfer', { transaction_id: undefined }],
  ])(
    'records %s, which moves no money, at 0 minor units even though RevenueCat repeats the price',
    (type, eventType, extra) => {
      const parsed = parseRevenueCatBillingEvent(
        payload({ type, price_in_purchased_currency: 49, ...extra }),
        receivedAt,
      );
      expect(parsed).toMatchObject({
        kind: 'record',
        row: { event_type: eventType, price_minor: 0 },
      });
    },
  );

  it('records a non-money event at 0 even when the repeated price is unrepresentable', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({ type: 'EXPIRATION', price_in_purchased_currency: 49.005 }),
      receivedAt,
    );
    expect(parsed).toMatchObject({ row: { price_minor: 0 } });
  });

  it('sums one transaction lifecycle to the single amount actually charged', () => {
    const lifecycle = [
      { id: 'evt-renewal', type: 'RENEWAL' },
      { id: 'evt-billing', type: 'BILLING_ISSUE' },
      {
        id: 'evt-cancel',
        type: 'CANCELLATION',
        cancel_reason: 'BILLING_ERROR',
      },
      { id: 'evt-uncancel', type: 'UNCANCELLATION' },
      { id: 'evt-expired', type: 'EXPIRATION' },
    ].map((event) => parseRevenueCatBillingEvent(payload(event), receivedAt));

    const total = lifecycle.reduce(
      (sum, parsed) =>
        sum + (parsed.kind === 'record' ? (parsed.row.price_minor ?? 0) : 0),
      0,
    );
    expect(total).toBe(4_900);
  });

  it('stores a refund as a negative amount even if the provider sends it unsigned', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({
        type: 'CANCELLATION',
        cancel_reason: 'CUSTOMER_SUPPORT',
        price_in_purchased_currency: 49,
      }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      row: { event_type: 'refund', price_minor: -4_900 },
    });
  });

  it('stores a reversed refund as a positive amount', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({ type: 'REFUND_REVERSED', price_in_purchased_currency: -49 }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      row: { event_type: 'refund_reversed', price_minor: 4_900 },
    });
  });

  it('never stores a negative zero for a zero-amount refund', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({
        type: 'CANCELLATION',
        cancel_reason: 'CUSTOMER_SUPPORT',
        price_in_purchased_currency: 0,
      }),
      receivedAt,
    );
    expect(
      parsed.kind === 'record' && Object.is(parsed.row.price_minor, 0),
    ).toBe(true);
  });

  it('keys a transfer, which has no store transaction, on its event id', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({
        type: 'TRANSFER',
        transaction_id: undefined,
        original_transaction_id: undefined,
        product_id: undefined,
        transferred_from: ['old-user'],
        transferred_to: [appUserId],
      }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      kind: 'record',
      row: { event_type: 'transfer', store_transaction_id: 'event:evt-1' },
    });
  });

  it('records the row but not a guessed amount when the price is unrepresentable', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({ price_in_purchased_currency: 49.005 }),
      receivedAt,
    );
    expect(parsed.kind).toBe('record');
    expect(parsed.kind === 'record' && parsed.row).not.toHaveProperty(
      'price_minor',
    );
  });

  it('keeps a null price out of the row', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({ price_in_purchased_currency: null, currency: null }),
      receivedAt,
    );
    expect(parsed.kind === 'record' && parsed.row).not.toHaveProperty(
      'price_minor',
    );
    expect(parsed.kind === 'record' && parsed.row).not.toHaveProperty(
      'currency',
    );
  });

  it('marks the sandbox environment so App Review purchases stay separate', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({ environment: 'SANDBOX', store: 'APP_STORE' }),
      receivedAt,
    );
    expect(parsed).toMatchObject({
      kind: 'record',
      row: { environment: 'sandbox', store: 'app_store' },
    });
  });

  it.each([
    'TEST',
    'SUBSCRIBER_ALIAS',
    'EXPERIMENT_ENROLLMENT',
    'SUBSCRIPTION_PAUSED',
  ])('ignores %s, which moves no money and changes no subscription', (type) => {
    expect(parseRevenueCatBillingEvent(payload({ type }), receivedAt)).toEqual({
      kind: 'ignored',
      reason: 'unsupported_event_type',
    });
  });

  it.each([
    null,
    {},
    { event: [] },
    { event: { id: '', type: 'RENEWAL' } },
    { event: { id: 'x'.repeat(256), type: 'RENEWAL' } },
  ])('ignores a malformed payload without throwing (%#)', (value) => {
    expect(parseRevenueCatBillingEvent(value, receivedAt)).toEqual({
      kind: 'ignored',
      reason: 'malformed',
    });
  });

  it('falls back to the receive time when the event timestamp is missing', () => {
    const parsed = parseRevenueCatBillingEvent(
      payload({ event_timestamp_ms: 'soon' }),
      receivedAt,
    );
    expect(parsed).toMatchObject({ row: { observed_at: receivedAt } });
  });
});
