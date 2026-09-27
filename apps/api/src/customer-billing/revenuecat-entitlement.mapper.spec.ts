import { mapRevenueCatSubscriber } from './revenuecat-entitlement.mapper';

describe('mapRevenueCatSubscriber', () => {
  const now = new Date('2026-08-09T12:00:00.000Z');

  it('fails closed when the canonical entitlement is absent', () => {
    expect(
      mapRevenueCatSubscriber(
        {
          request_date_ms: now.getTime(),
          subscriber: {
            entitlements: {},
            original_app_user_id: 'member-1',
          },
        },
        'gogopass',
        now,
      ),
    ).toEqual({
      isActive: false,
      originalAppUserId: 'member-1',
      providerObservedAt: now,
      status: 'none',
    });
  });

  it('maps a future paid entitlement and its originating subscription', () => {
    expect(
      mapRevenueCatSubscriber(
        {
          request_date_ms: now.getTime(),
          subscriber: {
            management_url:
              'https://play.google.com/store/account/subscriptions',
            original_app_user_id: 'member-1',
            entitlements: {
              gogopass: {
                expires_date: '2026-09-09T12:00:00.000Z',
                product_identifier: 'gogopass_monthly_thb',
                purchase_date: '2026-08-09T12:00:00.000Z',
              },
            },
            subscriptions: {
              gogopass_monthly_thb: {
                expires_date: '2026-09-09T12:00:00.000Z',
                is_sandbox: false,
                original_purchase_date: '2026-08-09T12:00:00.000Z',
                purchase_date: '2026-08-09T12:00:00.000Z',
                store: 'play_store',
              },
            },
          },
        },
        'gogopass',
        now,
      ),
    ).toEqual({
      environment: 'production',
      expiresAt: new Date('2026-09-09T12:00:00.000Z'),
      isActive: true,
      managementUrl: 'https://play.google.com/store/account/subscriptions',
      originalPurchaseAt: new Date('2026-08-09T12:00:00.000Z'),
      originalAppUserId: 'member-1',
      productId: 'gogopass_monthly_thb',
      providerObservedAt: now,
      purchasedAt: new Date('2026-08-09T12:00:00.000Z'),
      status: 'active',
      store: 'play_store',
      willRenew: true,
    });
  });

  it('drops unsafe or credential-bearing management URLs', () => {
    for (const managementUrl of [
      'http://play.google.com/store/account/subscriptions',
      'https://user:secret@play.google.com/store/account/subscriptions',
      'javascript:alert(1)',
    ]) {
      const mapped = mapRevenueCatSubscriber(
        {
          request_date_ms: now.getTime(),
          subscriber: {
            management_url: managementUrl,
            original_app_user_id: 'member-1',
            entitlements: {
              gogopass: {
                expires_date: '2026-09-09T12:00:00.000Z',
                product_identifier: 'gogopass_monthly_thb',
              },
            },
            subscriptions: {
              gogopass_monthly_thb: { is_sandbox: false },
            },
          },
        },
        'gogopass',
        now,
      );

      expect(mapped).not.toHaveProperty('managementUrl');
    }
  });

  it('keeps a cancelled subscription active until its paid expiry', () => {
    const mapped = mapRevenueCatSubscriber(
      {
        request_date_ms: now.getTime(),
        subscriber: {
          original_app_user_id: 'member-1',
          entitlements: {
            gogopass: {
              expires_date: '2026-09-09T12:00:00.000Z',
              product_identifier: 'gogopass_monthly_thb',
              purchase_date: '2026-08-09T12:00:00.000Z',
            },
          },
          subscriptions: {
            gogopass_monthly_thb: {
              expires_date: '2026-09-09T12:00:00.000Z',
              original_purchase_date: '2026-08-09T12:00:00.000Z',
              purchase_date: '2026-08-09T12:00:00.000Z',
              store: 'app_store',
              unsubscribe_detected_at: '2026-08-10T00:00:00.000Z',
            },
          },
        },
      },
      'gogopass',
      now,
    );

    expect(mapped).toMatchObject({
      isActive: true,
      status: 'cancelled',
      willRenew: false,
    });
  });

  it('uses the grace-period expiry and fails closed on malformed dates', () => {
    expect(
      mapRevenueCatSubscriber(
        {
          request_date_ms: now.getTime(),
          subscriber: {
            original_app_user_id: 'member-1',
            entitlements: {
              gogopass: {
                expires_date: '2026-08-01T00:00:00.000Z',
                grace_period_expires_date: '2026-08-12T00:00:00.000Z',
                product_identifier: 'gogopass_monthly_thb',
              },
            },
            subscriptions: {},
          },
        },
        'gogopass',
        now,
      ),
    ).toMatchObject({
      isActive: true,
      status: 'grace_period',
      expiresAt: new Date('2026-08-12T00:00:00.000Z'),
    });

    expect(
      mapRevenueCatSubscriber(
        {
          request_date_ms: now.getTime(),
          subscriber: {
            original_app_user_id: 'member-1',
            entitlements: {
              gogopass: {
                expires_date: 'not-a-date',
                product_identifier: 'gogopass_monthly_thb',
              },
            },
          },
        },
        'gogopass',
        now,
      ),
    ).toEqual({ isActive: false, status: 'invalid' });
  });

  it('fails closed when RevenueCat omits its canonical customer identity', () => {
    expect(
      mapRevenueCatSubscriber(
        { subscriber: { entitlements: {} } },
        'gogopass',
        now,
      ),
    ).toEqual({ isActive: false, status: 'invalid' });
  });

  describe('store period type', () => {
    function withPeriodType(periodType: unknown, subscriptionPresent = true) {
      return mapRevenueCatSubscriber(
        {
          request_date_ms: now.getTime(),
          subscriber: {
            original_app_user_id: 'member-1',
            entitlements: {
              gogopass: {
                expires_date: '2026-09-09T12:00:00.000Z',
                product_identifier: 'gogopass_monthly_thb_v2',
                purchase_date: '2026-08-09T12:00:00.000Z',
              },
            },
            subscriptions: subscriptionPresent
              ? {
                  gogopass_monthly_thb_v2: {
                    expires_date: '2026-09-09T12:00:00.000Z',
                    is_sandbox: false,
                    original_purchase_date: '2026-08-09T12:00:00.000Z',
                    period_type: periodType,
                    purchase_date: '2026-08-09T12:00:00.000Z',
                    store: 'app_store',
                  },
                }
              : {},
          },
        },
        'gogopass',
        now,
      );
    }

    it.each([
      ['trial', 'trial'],
      ['TRIAL', 'trial'],
      [' intro ', 'intro'],
      ['normal', 'normal'],
      // A Play prepaid plan is a paid period.
      ['prepaid', 'normal'],
    ])('maps RevenueCat period_type %j to %j', (raw, expected) => {
      expect(withPeriodType(raw)).toMatchObject({
        isActive: true,
        periodType: expected,
        status: 'active',
      });
    });

    it.each([['promo'], [''], [null], [42], [undefined]])(
      'never guesses a period for %j',
      (raw) => {
        expect(withPeriodType(raw)).not.toHaveProperty('periodType');
      },
    );

    it('omits the period when the originating subscription is absent', () => {
      expect(withPeriodType('trial', false)).not.toHaveProperty('periodType');
    });
  });

  describe('product switch re-projection', () => {
    it('projects the upgraded annual product, not the replaced monthly one', () => {
      expect(
        mapRevenueCatSubscriber(
          {
            request_date_ms: now.getTime(),
            subscriber: {
              original_app_user_id: 'member-1',
              entitlements: {
                gogopass: {
                  expires_date: '2027-08-09T11:00:00.000Z',
                  product_identifier: 'gogopass_annual_thb_v2',
                  purchase_date: '2026-08-09T11:00:00.000Z',
                },
              },
              subscriptions: {
                // Replaced by the upgrade: its cancellation and trial state
                // must not leak onto the annual projection.
                gogopass_monthly_thb_v2: {
                  expires_date: '2026-08-09T11:00:00.000Z',
                  is_sandbox: false,
                  original_purchase_date: '2026-07-20T00:00:00.000Z',
                  period_type: 'trial',
                  purchase_date: '2026-07-20T00:00:00.000Z',
                  store: 'play_store',
                  unsubscribe_detected_at: '2026-08-09T11:00:00.000Z',
                },
                gogopass_annual_thb_v2: {
                  expires_date: '2027-08-09T11:00:00.000Z',
                  is_sandbox: false,
                  original_purchase_date: '2026-08-09T11:00:00.000Z',
                  period_type: 'normal',
                  purchase_date: '2026-08-09T11:00:00.000Z',
                  store: 'play_store',
                },
              },
            },
          },
          'gogopass',
          now,
        ),
      ).toEqual({
        environment: 'production',
        expiresAt: new Date('2027-08-09T11:00:00.000Z'),
        isActive: true,
        originalAppUserId: 'member-1',
        originalPurchaseAt: new Date('2026-08-09T11:00:00.000Z'),
        periodType: 'normal',
        productId: 'gogopass_annual_thb_v2',
        providerObservedAt: now,
        purchasedAt: new Date('2026-08-09T11:00:00.000Z'),
        status: 'active',
        store: 'play_store',
        willRenew: true,
      });
    });

    it('projects a legacy member moved to the v2 SKU on the v2 product', () => {
      expect(
        mapRevenueCatSubscriber(
          {
            request_date_ms: now.getTime(),
            subscriber: {
              original_app_user_id: 'member-1',
              entitlements: {
                gogopass: {
                  expires_date: '2026-09-01T00:00:00.000Z',
                  product_identifier: 'gogopass_monthly_thb_v2',
                  purchase_date: '2026-08-01T00:00:00.000Z',
                },
              },
              subscriptions: {
                gogopass_monthly_thb: {
                  expires_date: '2026-08-01T00:00:00.000Z',
                  is_sandbox: false,
                  original_purchase_date: '2026-03-01T00:00:00.000Z',
                  period_type: 'normal',
                  purchase_date: '2026-07-01T00:00:00.000Z',
                  store: 'app_store',
                },
                gogopass_monthly_thb_v2: {
                  expires_date: '2026-09-01T00:00:00.000Z',
                  is_sandbox: false,
                  original_purchase_date: '2026-03-01T00:00:00.000Z',
                  period_type: 'normal',
                  purchase_date: '2026-08-01T00:00:00.000Z',
                  store: 'app_store',
                },
              },
            },
          },
          'gogopass',
          now,
        ),
      ).toMatchObject({
        isActive: true,
        originalPurchaseAt: new Date('2026-03-01T00:00:00.000Z'),
        periodType: 'normal',
        productId: 'gogopass_monthly_thb_v2',
        purchasedAt: new Date('2026-08-01T00:00:00.000Z'),
        status: 'active',
        willRenew: true,
      });
    });
  });

  it('fails closed when the provider observation timestamp is missing or malformed', () => {
    const subscriber = {
      entitlements: {},
      original_app_user_id: 'member-1',
    };
    expect(mapRevenueCatSubscriber({ subscriber }, 'gogopass', now)).toEqual({
      isActive: false,
      status: 'invalid',
    });
    expect(
      mapRevenueCatSubscriber(
        { request_date_ms: Number.NaN, subscriber },
        'gogopass',
        now,
      ),
    ).toEqual({ isActive: false, status: 'invalid' });
  });
});
