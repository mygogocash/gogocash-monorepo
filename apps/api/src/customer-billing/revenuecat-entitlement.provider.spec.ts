import { ServiceUnavailableException } from '@nestjs/common';
import { RevenueCatApiEntitlementProvider } from './revenuecat-entitlement.provider';
import type { RevenueCatOptions } from './revenuecat.types';

const appUserId = '11111111-2222-4333-8444-555555555555';
const options: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'secret-test-key',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: ['gogopass_monthly_thb'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: '65f0c0ffee1234567890abcd',
  webhookAuthorization: 'Bearer webhook-test',
  webhookHmacSecret: 'hmac-test',
};

/**
 * Frozen, so the dates below keep meaning what they say (#2595).
 *
 * `mapRevenueCatSubscriber` compares `expires_date` against the clock. With the
 * real one, this fixture described a live subscription until the day it did not,
 * and then `CI / api · tests` was red on every open PR and every new branch for
 * a reason unrelated to the change under review — which is how people learn to
 * ignore a red check.
 *
 * It was first patched by moving the expiry a year out. That re-arms the same
 * failure rather than removing it. Freezing the clock is what makes the dates
 * mean one thing forever, and it is also what lets the expired case below be
 * tested at all rather than waited for.
 *
 * Frozen AFTER `request_date_ms` and before the expiry, which is the ordinary
 * state this fixture is meant to describe.
 */
const NOW = new Date('2026-08-10T12:00:00.000Z');

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

function subscriberPayload() {
  return {
    request_date_ms: Date.parse('2026-08-09T12:00:00.000Z'),
    subscriber: {
      original_app_user_id: appUserId,
      entitlements: {
        gogopass: {
          // A month past NOW. Restored from the 2027 date the year-bump left,
          // because with the clock frozen it no longer needs the headroom.
          expires_date: '2026-09-09T12:00:00.000Z',
          product_identifier: 'gogopass_monthly_thb',
        },
      },
      subscriptions: {
        gogopass_monthly_thb: {
          is_sandbox: false,
          original_purchase_date: '2026-08-09T12:00:00.000Z',
          purchase_date: '2026-08-09T12:00:00.000Z',
          store: 'play_store',
        },
      },
    },
  };
}

class TestProvider extends RevenueCatApiEntitlementProvider {
  readonly requestMock = jest.fn<Promise<Response>, [string, RequestInit]>();

  protected request(url: string, init: RequestInit): Promise<Response> {
    return this.requestMock(url, init);
  }
}

describe('RevenueCatApiEntitlementProvider', () => {
  it('uses the opaque app user id and secret bearer key, then maps provider truth', async () => {
    const provider = new TestProvider(options);
    provider.requestMock.mockResolvedValue(
      new Response(JSON.stringify(subscriberPayload()), { status: 201 }),
    );

    await expect(provider.getEntitlement(appUserId)).resolves.toMatchObject({
      environment: 'production',
      isActive: true,
      productId: 'gogopass_monthly_thb',
      status: 'active',
    });
    expect(provider.requestMock).toHaveBeenCalledWith(
      `https://api.revenuecat.com/v1/subscribers/${appUserId}`,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer secret-test-key',
        }),
        method: 'GET',
      }),
    );
  });

  /**
   * The case the real clock made untestable, and which the year-bump left
   * uncovered: a subscription whose expiry has passed must report inactive.
   *
   * Only expressible with the clock frozen. Against the real one this would
   * have needed a date that is already past — which is exactly the state that
   * broke the suite above — and it could never have coexisted with an active
   * fixture in the same file.
   */
  it('reports a lapsed subscription as expired rather than active', async () => {
    const provider = new TestProvider(options);
    const lapsed = subscriberPayload();
    lapsed.subscriber.entitlements.gogopass.expires_date =
      '2026-08-09T12:00:00.000Z';
    provider.requestMock.mockResolvedValue(
      new Response(JSON.stringify(lapsed), { status: 200 }),
    );

    await expect(provider.getEntitlement(appUserId)).resolves.toMatchObject({
      isActive: false,
      status: 'expired',
    });
  });

  it('fails closed before the network for a non-opaque customer identity', async () => {
    const provider = new TestProvider(options);

    await expect(
      provider.getEntitlement('firebase-user-id'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(provider.requestMock).not.toHaveBeenCalled();
  });

  it('does not leak an upstream response when provider verification fails', async () => {
    const provider = new TestProvider(options);
    provider.requestMock.mockResolvedValue(
      new Response('provider detail that must stay private', { status: 401 }),
    );

    await expect(provider.getEntitlement(appUserId)).rejects.toMatchObject({
      message: 'Membership verification is temporarily unavailable.',
    });
  });

  it('rejects an aliased customer whose canonical owner is another GoGoCash account', async () => {
    const provider = new TestProvider(options);
    const aliased = subscriberPayload();
    aliased.subscriber.original_app_user_id =
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    provider.requestMock.mockResolvedValue(
      new Response(JSON.stringify(aliased), { status: 200 }),
    );

    await expect(provider.getEntitlement(appUserId)).rejects.toMatchObject({
      message: 'Membership identity could not be verified.',
    });
  });
});
