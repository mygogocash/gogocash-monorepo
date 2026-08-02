import { ServiceUnavailableException } from '@nestjs/common';

import { StripeCommercePaymentProvider } from './stripe-commerce-payment.provider';

// prod-readiness F3: the Stripe commerce webhook is public and its events mark
// orders paid + commit inventory. Verification must fail CLOSED — an unverified
// payload must never be trusted, even when the webhook secret is unset.
describe('StripeCommercePaymentProvider.parseWebhook — fail-closed signature verification', () => {
  const ORIGINAL_SECRET = process.env.STRIPE_COMMERCE_WEBHOOK_SECRET;

  afterEach(() => {
    if (ORIGINAL_SECRET === undefined) {
      delete process.env.STRIPE_COMMERCE_WEBHOOK_SECRET;
    } else {
      process.env.STRIPE_COMMERCE_WEBHOOK_SECRET = ORIGINAL_SECRET;
    }
    jest.restoreAllMocks();
  });

  it('rejects (never trusts) a forged payload when STRIPE_COMMERCE_WEBHOOK_SECRET is not configured', async () => {
    delete process.env.STRIPE_COMMERCE_WEBHOOK_SECRET;
    const provider = new StripeCommercePaymentProvider();
    // The exact forgery an attacker would send to self-confirm an unpaid order.
    const forged = {
      id: 'evt_forged',
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_attacker_known_session' } },
    };

    await expect(provider.parseWebhook(forged)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('rejects when the secret is configured but no stripe-signature header is present', async () => {
    process.env.STRIPE_COMMERCE_WEBHOOK_SECRET = 'whsec_test';
    const provider = new StripeCommercePaymentProvider();

    await expect(
      provider.parseWebhook(Buffer.from('{}')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('verifies the Stripe signature via constructEvent when secret + signature are present', async () => {
    process.env.STRIPE_COMMERCE_WEBHOOK_SECRET = 'whsec_test';
    const provider = new StripeCommercePaymentProvider();
    const constructEvent = jest.fn().mockReturnValue({
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_1' } },
    });
    jest
      .spyOn(provider as unknown as { getStripe: () => unknown }, 'getStripe')
      .mockReturnValue({ webhooks: { constructEvent } });

    const result = await provider.parseWebhook(
      Buffer.from('{"x":1}'),
      'sig_123',
    );

    expect(constructEvent).toHaveBeenCalledWith(
      expect.any(Buffer),
      'sig_123',
      'whsec_test',
    );
    expect(result).toEqual({
      id: 'evt_1',
      type: 'checkout.session.completed',
      providerSessionId: 'cs_1',
    });
  });
});
