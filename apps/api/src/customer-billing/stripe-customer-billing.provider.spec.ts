import { StripeCustomerBillingProvider } from './stripe-customer-billing.provider';
import type { CreateCheckoutSessionInput } from './customer-billing.types';

const BASE: CreateCheckoutSessionInput = {
  userId: 'user-1',
  customerEmail: 'member@gogocash.co',
  priceId: 'price_plus_month',
  tier: 'plus',
  interval: 'month',
  successUrl: 'https://app.gogocash.co/en/membership?checkout=success',
  cancelUrl: 'https://app.gogocash.co/en/membership?checkout=cancel',
  attemptKey: 'attempt-0001-aaaa',
};

function makeProvider() {
  const create = jest.fn(async () => ({
    url: 'https://checkout.stripe.test/s',
  }));
  const portalCreate = jest.fn(async () => ({
    url: 'https://billing.stripe.test/p',
  }));
  const provider = new StripeCustomerBillingProvider();
  jest
    .spyOn(provider as unknown as { getStripe: () => unknown }, 'getStripe')
    .mockReturnValue({
      checkout: { sessions: { create } },
      billingPortal: { sessions: { create: portalCreate } },
      customers: { list: jest.fn(async () => ({ data: [{ id: 'cus_1' }] })) },
    });
  return { provider, create, portalCreate };
}

const keyOf = (create: jest.Mock, call = 0): unknown =>
  (create.mock.calls[call] as unknown[])[1] &&
  ((create.mock.calls[call] as unknown[])[1] as { idempotencyKey?: string })
    .idempotencyKey;

describe('StripeCustomerBillingProvider checkout idempotency key (#6459)', () => {
  it('sends the same key when the same checkout attempt is sent twice', async () => {
    const { provider, create } = makeProvider();
    await provider.createCheckoutSession(BASE);
    await provider.createCheckoutSession({ ...BASE });
    expect(typeof keyOf(create, 0)).toBe('string');
    expect(keyOf(create, 0)).toBe(keyOf(create, 1));
  });

  it('sends a different key for a different attempt', async () => {
    const { provider, create } = makeProvider();
    await provider.createCheckoutSession(BASE);
    await provider.createCheckoutSession({
      ...BASE,
      attemptKey: 'attempt-0002-bbbb',
    });
    expect(keyOf(create, 0)).not.toBe(keyOf(create, 1));
  });

  it.each([
    ['price', { priceId: 'price_pro_year' }],
    ['tier', { tier: 'pro' as const }],
    ['interval', { interval: 'year' as const }],
    ['member', { userId: 'user-2' }],
    ['email', { customerEmail: 'new-address@gogocash.co' }],
    ['success url', { successUrl: 'https://app.gogocash.co/th/membership' }],
    ['cancel url', { cancelUrl: 'https://app.gogocash.co/th/membership' }],
  ])('changes the key when the %s changes', async (_name, change) => {
    const { provider, create } = makeProvider();
    await provider.createCheckoutSession(BASE);
    await provider.createCheckoutSession({ ...BASE, ...change });
    expect(keyOf(create, 0)).not.toBe(keyOf(create, 1));
  });

  it('gives the same key for the same email', async () => {
    const { provider, create } = makeProvider();
    await provider.createCheckoutSession(BASE);
    await provider.createCheckoutSession({
      ...BASE,
      customerEmail: 'member@gogocash.co',
    });
    expect(keyOf(create, 0)).toBe(keyOf(create, 1));
  });

  it('is an opaque hash: no member id, email or attempt id inside it', async () => {
    const { provider, create } = makeProvider();
    await provider.createCheckoutSession(BASE);
    const key = String(keyOf(create));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('user-1');
    expect(key).not.toContain('attempt-0001');
    expect(key).not.toContain('member@gogocash.co');
  });

  it('sends no key when the caller gave no attempt id (first send unchanged)', async () => {
    const { provider, create } = makeProvider();
    await provider.createCheckoutSession({ ...BASE, attemptKey: undefined });
    expect((create.mock.calls[0] as unknown[])[1]).toBeUndefined();
  });

  it('keeps the request body the same with and without a key', async () => {
    const { provider, create } = makeProvider();
    await provider.createCheckoutSession(BASE);
    await provider.createCheckoutSession({ ...BASE, attemptKey: undefined });
    expect((create.mock.calls[0] as unknown[])[0]).toEqual(
      (create.mock.calls[1] as unknown[])[0],
    );
  });

  it('sends no idempotency key on a portal session: it is short lived and must be new each time', async () => {
    const { provider, portalCreate } = makeProvider();
    await provider.createBillingPortalSession({
      userId: 'user-1',
      customerEmail: 'member@gogocash.co',
      returnUrl: 'https://app.gogocash.co/en/membership',
    });
    expect((portalCreate.mock.calls[0] as unknown[]).length).toBe(1);
  });
});
