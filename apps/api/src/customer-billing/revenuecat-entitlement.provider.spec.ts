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

function subscriberPayload() {
  return {
    request_date_ms: Date.parse('2026-08-09T12:00:00.000Z'),
    subscriber: {
      original_app_user_id: appUserId,
      entitlements: {
        gogopass: {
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
