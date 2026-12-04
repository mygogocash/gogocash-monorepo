import 'reflect-metadata';
import { Test, TestingModule } from '@nestjs/testing';
import type { Request } from 'express';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { CustomerBillingController } from './customer-billing.controller';
import { CustomerBillingService } from './customer-billing.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

const attempt = { attemptId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' };

function reqWithUser(sub: string): Request {
  return { user: { sub } } as unknown as Request;
}

describe('CustomerBillingController', () => {
  let controller: CustomerBillingController;
  const service = {
    createCheckoutSession: jest
      .fn()
      .mockResolvedValue({ url: 'https://checkout.test' }),
    createBillingPortalSession: jest
      .fn()
      .mockResolvedValue({ url: 'https://portal.test' }),
    getSubscriptionStatus: jest
      .fn()
      .mockResolvedValue({ enabled: true, status: 'active' }),
  };
  const entitlements = {
    getSubscriptionStatus: jest
      .fn()
      .mockResolvedValue({ enabled: true, status: 'active' }),
    sync: jest.fn().mockResolvedValue({ enabled: true, status: 'active' }),
    reserveEnrollment: jest
      .fn()
      .mockResolvedValue({ permit: { status: 'reserved' } }),
    releaseEnrollment: jest.fn().mockResolvedValue({ released: true }),
    startEnrollmentPurchase: jest
      .fn()
      .mockResolvedValue({ permit: { status: 'purchase_started' } }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CustomerBillingController],
      providers: [
        { provide: CustomerBillingService, useValue: service },
        { provide: CustomerEntitlementService, useValue: entitlements },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(CustomerBillingController);
  });

  it('getSubscriptionStatus > given authenticated caller > forwards caller sub to service', async () => {
    await controller.getSubscriptionStatus(reqWithUser('member-1'));

    expect(service.getSubscriptionStatus).toHaveBeenCalledWith('member-1');
    expect(entitlements.getSubscriptionStatus).not.toHaveBeenCalled();
  });

  it('getGoGoPassStatus > preserves a dedicated provider-entitlement contract', async () => {
    await controller.getGoGoPassStatus(reqWithUser('member-1'));

    expect(entitlements.getSubscriptionStatus).toHaveBeenCalledWith('member-1');
  });

  it('getGoGoPassStatus > carries a bounded authenticated read budget', () => {
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        CustomerBillingController.prototype.getGoGoPassStatus,
      ),
    ).toEqual({
      authenticatedPrincipal: { maxPerClient: 300 },
      key: 'gogopass-entitlement-status',
      max: 60,
      windowMs: 60_000,
    });
  });

  it('syncSubscription > given authenticated caller > forwards caller sub to entitlement sync', async () => {
    await controller.syncGoGoPass(reqWithUser('member-1'));

    expect(entitlements.sync).toHaveBeenCalledWith('member-1');
  });

  it('syncSubscription > carries a bounded provider-call budget', () => {
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        CustomerBillingController.prototype.syncGoGoPass,
      ),
    ).toEqual({
      authenticatedPrincipal: { maxPerClient: 100 },
      key: 'gogopass-entitlement-sync',
      max: 10,
      windowMs: 60_000,
    });
  });

  it('reserveGoGoPassEnrollment > reserves against the authenticated account', async () => {
    await controller.reserveGoGoPassEnrollment(
      reqWithUser('member-1'),
      attempt,
    );

    expect(entitlements.reserveEnrollment).toHaveBeenCalledWith(
      'member-1',
      attempt.attemptId,
    );
  });

  it('releaseGoGoPassEnrollment > releases only the authenticated account reservation', async () => {
    await controller.releaseGoGoPassEnrollment(
      reqWithUser('member-1'),
      attempt,
    );

    expect(entitlements.releaseEnrollment).toHaveBeenCalledWith(
      'member-1',
      attempt.attemptId,
    );
  });

  it('startGoGoPassEnrollmentPurchase > fences the authenticated attempt before store purchase', async () => {
    await controller.startGoGoPassEnrollmentPurchase(
      reqWithUser('member-1'),
      attempt,
    );

    expect(entitlements.startEnrollmentPurchase).toHaveBeenCalledWith(
      'member-1',
      attempt.attemptId,
    );
  });

  it('hands the Idempotency-Key header to the checkout service as the attempt key (#6459)', async () => {
    await controller.createCheckoutSession(
      reqWithUser('u1'),
      { tier: 'plus', interval: 'month' },
      'attempt-0001-aaaa',
    );
    expect(service.createCheckoutSession).toHaveBeenCalledWith(
      'u1',
      { tier: 'plus', interval: 'month' },
      'attempt-0001-aaaa',
    );
  });
});
