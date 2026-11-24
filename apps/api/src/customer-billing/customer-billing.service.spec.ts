import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { MongoCustomerBillingAccountAdapter } from './customer-billing-account.mongo.adapter';
import { CustomerBillingService } from './customer-billing.service';
import type {
  CustomerBillingOptions,
  CustomerBillingProvider,
} from './customer-billing.types';

function makeQueryResult<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
  };
}

function makeService(
  overrides: {
    enabled?: boolean;
    priceIds?: CustomerBillingOptions['priceIds'];
    user?: { _id: string; email?: string | null } | null;
  } = {},
) {
  const user = overrides.user ?? {
    _id: 'user-1',
    email: 'member@gogocash.co',
  };
  const userModel = {
    findById: jest.fn().mockReturnValue(makeQueryResult(user)),
  };
  const provider = {
    createCheckoutSession: jest.fn(async () => ({
      url: 'https://checkout.stripe.com/session/test',
    })),
    createBillingPortalSession: jest.fn(async () => ({
      url: 'https://billing.stripe.com/session/test',
    })),
    getSubscriptionStatus: jest.fn(async () => ({
      enabled: true,
      status: 'active',
      currentPeriodEnd: '2026-06-23T00:00:00.000Z',
    })),
  } satisfies CustomerBillingProvider;
  const options: CustomerBillingOptions = {
    enabled: overrides.enabled ?? true,
    frontendUrl: 'https://app.gogocash.co',
    priceIds: overrides.priceIds ?? {
      'starter:month': 'price_starter_month',
      'starter:year': 'price_starter_year',
      'plus:month': 'price_plus_month',
      'plus:year': 'price_plus_year',
      'pro:month': 'price_pro_month',
      'pro:year': 'price_pro_year',
    },
  };

  return {
    options,
    provider,
    service: new CustomerBillingService(
      new MongoCustomerBillingAccountAdapter(userModel as any),
      provider,
      options,
    ),
    userModel,
  };
}

describe('CustomerBillingService checkout', () => {
  it('customer billing checkout > given billing disabled > rejects with ForbiddenException', async () => {
    const { provider, service } = makeService({ enabled: false });

    await expect(
      service.createCheckoutSession('user-1', {
        interval: 'month',
        locale: 'en',
        tier: 'starter',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(provider.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('customer billing checkout > given missing price id > rejects with ServiceUnavailableException', async () => {
    const { provider, service } = makeService({ priceIds: {} });

    await expect(
      service.createCheckoutSession('user-1', {
        interval: 'month',
        locale: 'en',
        tier: 'starter',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(provider.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('customer billing checkout > given invalid tier > rejects with BadRequestException', async () => {
    const { provider, service } = makeService();

    await expect(
      service.createCheckoutSession('user-1', {
        interval: 'month',
        locale: 'en',
        tier: 'enterprise',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(provider.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('customer billing checkout > given authenticated user without email > rejects with UnauthorizedException', async () => {
    const { provider, service } = makeService({
      user: { _id: 'user-1', email: '' },
    });

    await expect(
      service.createCheckoutSession('user-1', {
        interval: 'month',
        locale: 'en',
        tier: 'starter',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(provider.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('customer billing checkout > given configured provider > returns checkout url', async () => {
    const { provider, service } = makeService();

    await expect(
      service.createCheckoutSession('user-1', {
        interval: 'month',
        locale: 'th',
        tier: 'starter',
      }),
    ).resolves.toEqual({
      url: 'https://checkout.stripe.com/session/test',
    });
    expect(provider.createCheckoutSession).toHaveBeenCalledWith({
      cancelUrl: 'https://app.gogocash.co/th/membership?checkout=cancel',
      customerEmail: 'member@gogocash.co',
      interval: 'month',
      priceId: 'price_starter_month',
      successUrl: 'https://app.gogocash.co/th/membership?checkout=success',
      tier: 'starter',
      userId: 'user-1',
    });
  });
});

describe('CustomerBillingService portal', () => {
  it('customer billing portal > given provider customer missing > rejects with NotFoundException', async () => {
    const { provider, service } = makeService();
    provider.createBillingPortalSession.mockResolvedValueOnce(null);

    await expect(
      service.createBillingPortalSession('user-1', {
        locale: 'en',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CustomerBillingService subscription status', () => {
  it('customer billing subscription > given billing disabled > returns disabled status without provider call', async () => {
    const { provider, service } = makeService({ enabled: false });

    await expect(service.getSubscriptionStatus('user-1')).resolves.toEqual({
      enabled: false,
      status: 'disabled',
    });
    expect(provider.getSubscriptionStatus).not.toHaveBeenCalled();
  });

  it('customer billing subscription > given authenticated user without email > returns email_required (not 401)', async () => {
    const { provider, service } = makeService({
      user: { _id: 'user-1', email: '' },
    });

    await expect(service.getSubscriptionStatus('user-1')).resolves.toEqual({
      enabled: false,
      status: 'email_required',
    });
    expect(provider.getSubscriptionStatus).not.toHaveBeenCalled();
  });

  it('customer billing subscription > given configured provider > returns provider status', async () => {
    const { provider, service } = makeService();

    await expect(service.getSubscriptionStatus('user-1')).resolves.toEqual({
      enabled: true,
      status: 'active',
      currentPeriodEnd: '2026-06-23T00:00:00.000Z',
    });
    expect(provider.getSubscriptionStatus).toHaveBeenCalledWith({
      customerEmail: 'member@gogocash.co',
      userId: 'user-1',
    });
  });
});

describe('CustomerBillingService checkout attempt key (#6459)', () => {
  const dto = { interval: 'month', locale: 'en', tier: 'plus' } as const;

  it('passes the caller attempt key on to the provider', async () => {
    const { provider, service } = makeService();
    await service.createCheckoutSession('user-1', dto, 'attempt-0001-aaaa');
    expect(provider.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ attemptKey: 'attempt-0001-aaaa' }),
    );
  });

  it('passes no attempt key when the caller sent none', async () => {
    const { provider, service } = makeService();
    await service.createCheckoutSession('user-1', dto);
    expect(provider.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ attemptKey: undefined }),
    );
  });

  it.each(['short', 'has space in it', 'x'.repeat(129), 'a@b.co-12345'])(
    'refuses a malformed attempt key (%s) before any provider call',
    async (bad) => {
      const { provider, service } = makeService();
      await expect(
        service.createCheckoutSession('user-1', dto, bad),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(provider.createCheckoutSession).not.toHaveBeenCalled();
    },
  );

  it('trims a header with surrounding whitespace and accepts it', async () => {
    const { provider, service } = makeService();
    await service.createCheckoutSession(
      'user-1',
      dto,
      '  attempt-0001-aaaa \t',
    );
    expect(provider.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ attemptKey: 'attempt-0001-aaaa' }),
    );
  });

  it.each(['', '   ', '\t \n'])(
    'counts an empty or blank header (%j) as absent: no key, no error',
    async (blank) => {
      const { provider, service } = makeService();
      await service.createCheckoutSession('user-1', dto, blank);
      expect(provider.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ attemptKey: undefined }),
      );
    },
  );

  it('refuses a duplicated header, which arrives as "a, b", with 400', async () => {
    const { provider, service } = makeService();
    await expect(
      service.createCheckoutSession(
        'user-1',
        dto,
        'attempt-0001, attempt-0002',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(provider.createCheckoutSession).not.toHaveBeenCalled();
  });

  it.each([7, 129])('refuses a key of %i characters', async (length) => {
    const { provider, service } = makeService();
    await expect(
      service.createCheckoutSession('user-1', dto, 'k'.repeat(length)),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(provider.createCheckoutSession).not.toHaveBeenCalled();
  });

  it.each([8, 128])('accepts a key of %i characters', async (length) => {
    const { provider, service } = makeService();
    await service.createCheckoutSession('user-1', dto, 'k'.repeat(length));
    expect(provider.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ attemptKey: 'k'.repeat(length) }),
    );
  });
});
