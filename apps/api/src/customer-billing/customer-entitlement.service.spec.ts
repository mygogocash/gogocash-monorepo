import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
} from '@gogocash/contracts';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MembershipService } from '../admin/membership/membership.service';
import { MongoMembershipAdapter } from 'src/admin/membership/membership.mongo.adapter';
import { MongoCustomerEntitlementAdapter } from './customer-entitlement.mongo.adapter';
import { CustomerEntitlementService } from './customer-entitlement.service';
import type {
  RevenueCatEntitlementProvider,
  RevenueCatOptions,
} from './revenuecat.types';

function query<T>(result: T) {
  const chain = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    select: jest.fn(),
    session: jest.fn(),
  };
  chain.lean.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  chain.session.mockReturnValue(chain);
  return chain;
}

const userId = new Types.ObjectId('65f0c0ffee1234567890abcd');
const tierId = new Types.ObjectId('65f0c0ffee1234567890abce');
const appUserId = '11111111-2222-4333-8444-555555555555';
const purchaseAttemptId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const now = new Date('2026-08-09T12:00:00.000Z');

function makeService(
  overrides: {
    membership?: Record<string, unknown> | null;
    provider?: Partial<RevenueCatEntitlementProvider>;
    options?: Partial<RevenueCatOptions>;
    /** A tier collection another service writes too (#5535). */
    tierModel?: { findById: jest.Mock };
  } = {},
) {
  const user = {
    _id: userId,
    revenuecat_app_user_id: appUserId,
  };
  const membership =
    overrides.membership === undefined
      ? {
          _id: new Types.ObjectId(),
          user_id: userId,
          tier_id: tierId,
          source: 'revenuecat',
          status: 'active',
          provider_entitlement_id: 'gogopass',
          provider_status: 'active',
          provider_product_id: 'gogopass_monthly_thb',
          provider_store: 'play_store',
          provider_environment: 'production',
          will_renew: true,
          start_date: new Date('2026-08-01T00:00:00.000Z'),
          end_date: new Date('2026-09-01T00:00:00.000Z'),
          last_verified_at: new Date('2026-08-09T11:00:00.000Z'),
          provider_observed_at: new Date('2026-08-09T11:00:00.000Z'),
        }
      : overrides.membership;
  const userModel = {
    findById: jest.fn().mockReturnValue(query(user)),
    find: jest.fn().mockReturnValue(query([user])),
    findOne: jest.fn().mockReturnValue(query(user)),
    findOneAndUpdate: jest.fn().mockReturnValue(query(user)),
    findByIdAndUpdate: jest.fn().mockReturnValue(query(user)),
  };
  const membershipModel = {
    findOne: jest.fn().mockReturnValue(query(membership)),
    findOneAndUpdate: jest.fn().mockImplementation((_filter, update) =>
      query({
        ...(membership ?? {}),
        ...update.$set,
        user_id: userId,
        tier_id: tierId,
      }),
    ),
  };
  const tierModel = overrides.tierModel ?? {
    findById: jest
      .fn()
      .mockReturnValue(query({ _id: tierId, is_active: true })),
  };
  const permit = {
    _id: new Types.ObjectId(),
    app_user_id: appUserId,
    slot: 1,
    status: 'activated',
    user_id: userId,
  };
  const permitModel = {
    countDocuments: jest.fn().mockReturnValue(query(99)),
    findOne: jest.fn().mockReturnValue(query(permit)),
    findOneAndUpdate: jest
      .fn()
      .mockImplementation((_filter, update) =>
        query({ ...permit, ...update.$set }),
      ),
  };
  const questModel = {
    countDocuments: jest.fn().mockReturnValue(query(0)),
  };
  const questTransactions = {
    durableJournalRequired: jest.fn().mockResolvedValue(true),
    enabled: true,
  };
  const provider = {
    getEntitlement: jest.fn().mockResolvedValue({
      environment: 'production',
      expiresAt: new Date('2026-09-09T12:00:00.000Z'),
      isActive: true,
      originalAppUserId: appUserId,
      originalPurchaseAt: new Date('2026-08-09T12:00:00.000Z'),
      managementUrl: 'https://play.google.com/store/account/subscriptions',
      productId: 'gogopass_monthly_thb',
      providerObservedAt: now,
      purchasedAt: new Date('2026-08-09T12:00:00.000Z'),
      status: 'active',
      store: 'play_store',
      willRenew: true,
    }),
    ...overrides.provider,
  } as RevenueCatEntitlementProvider & { getEntitlement: jest.Mock };
  const options: RevenueCatOptions = {
    acceptedEnvironment: 'production',
    apiBaseUrl: 'https://api.revenuecat.com/v1',
    apiKey: 'test-only',
    enabled: true,
    entitlementId: 'gogopass',
    productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
    pilotUserIds: [userId.toHexString()],
    purchaseOpensAt: null,
    restoreBehavior: 'keep_original',
    tierId: tierId.toHexString(),
    webhookAuthorization: 'Bearer test-only',
    webhookHmacSecret: 'test-only',
    ...overrides.options,
  };
  const indexReadiness = {
    assertReady: jest.fn().mockResolvedValue(undefined),
  };

  return {
    indexReadiness,
    membershipModel,
    options,
    permitModel,
    provider,
    questModel,
    questTransactions,
    service: new CustomerEntitlementService(
      // #6404 Part 6: the stand-ins behind the real adapter, so every
      // expectation on a model call checks what the adapter sends.
      new MongoCustomerEntitlementAdapter(
        userModel as never,
        tierModel as never,
        membershipModel as never,
        permitModel as never,
        questModel as never,
      ),
      questTransactions as never,
      provider,
      options,
      indexReadiness as never,
    ),
    tierModel,
    userModel,
  };
}

describe('CustomerEntitlementService', () => {
  it('keeps a local subscription-management receipt available while provider mutation is disabled', async () => {
    const managementUrl = 'https://play.google.com/store/account/subscriptions';
    const { indexReadiness, provider, service } = makeService({
      membership: {
        end_date: new Date('2026-09-01T00:00:00.000Z'),
        provider_management_url: managementUrl,
        provider_status: 'active',
        source: 'revenuecat',
        start_date: new Date('2026-08-01T00:00:00.000Z'),
        status: 'active',
        tier_id: tierId,
        user_id: userId,
      },
      options: { enabled: false },
    });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      enabled: false,
      managementUrl,
      status: 'disabled',
    });
    expect(indexReadiness.assertReady).not.toHaveBeenCalled();
    expect(provider.getEntitlement).not.toHaveBeenCalled();
  });

  it('returns the local active projection and pilot guardrail without a provider call', async () => {
    const { provider, service } = makeService();

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );
    expect(status).toMatchObject({
      appUserId,
      currentPeriodEnd: '2026-09-01T00:00:00.000Z',
      enabled: true,
      entitlementId: 'gogopass',
      benefits: expect.objectContaining({ active: true }),
      isActive: true,
      status: 'active',
      enrollment: {
        enrollmentOpen: true,
        maxMembers: 100,
      },
    });
    if (!('enrollment' in status)) {
      throw new Error('Expected an enabled GoGoPass status.');
    }
    expect(status.enrollment).not.toHaveProperty('projectedLiabilityThb');
    expect(provider.getEntitlement).not.toHaveBeenCalled();
  });

  it('keeps the paid subscription active while marking stale benefits unavailable', async () => {
    const { service } = makeService({
      membership: {
        _id: new Types.ObjectId(),
        user_id: userId,
        tier_id: tierId,
        source: 'revenuecat',
        status: 'active',
        provider_entitlement_id: 'gogopass',
        provider_status: 'active',
        provider_product_id: 'gogopass_monthly_thb',
        provider_environment: 'production',
        start_date: new Date('2026-08-01T00:00:00.000Z'),
        end_date: new Date('2026-09-01T00:00:00.000Z'),
        last_verified_at: new Date('2026-08-08T11:59:59.000Z'),
      },
    });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      benefits: expect.objectContaining({ active: false }),
      isActive: true,
      status: 'active',
    });
  });

  it('reports a purchase-started seat as reconciliation pending instead of reopening checkout', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        purchase_started_at: now,
        reservation_attempt_id: purchaseAttemptId,
        slot: 1,
        status: 'purchase_started',
        user_id: userId,
      }),
    );

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      isActive: false,
      purchaseBlockedReason: 'purchase_reconciliation_pending',
    });
  });

  it('blocks an authenticated account that is outside the configured 100-member pilot cohort', async () => {
    const { permitModel, service } = makeService({
      membership: null,
      options: { pilotUserIds: [new Types.ObjectId().toHexString()] },
    });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      enrollment: { enrollmentOpen: false },
      purchaseBlockedReason: 'pilot_not_invited',
    });
    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PILOT_NOT_INVITED' }),
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('atomically reserves one of the fixed pilot slots before opening a store purchase', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(query(null));
    permitModel.findOneAndUpdate.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        reservation_attempt_id: purchaseAttemptId,
        reserved_until: new Date('2026-08-10T12:00:00.000Z'),
        slot: 1,
        status: 'reserved',
        user_id: userId,
      }),
    );

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).resolves.toMatchObject({
      permit: {
        attemptId: purchaseAttemptId,
        expiresAt: '2026-08-10T12:00:00.000Z',
        status: 'reserved',
      },
    });
    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ slot: 1, $or: expect.any(Array) }),
      expect.objectContaining({
        $set: expect.objectContaining({
          app_user_id: appUserId,
          reservation_attempt_id: purchaseAttemptId,
          status: 'reserved',
          user_id: userId,
        }),
        $setOnInsert: { slot: 1 },
      }),
      expect.objectContaining({
        returnDocument: 'after',
        runValidators: true,
        upsert: true,
      }),
    );
  });

  it('rejects a second device while another purchase attempt owns the live reservation', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        reservation_attempt_id: purchaseAttemptId,
        reserved_until: new Date('2026-08-10T12:00:00.000Z'),
        slot: 1,
        status: 'reserved',
        user_id: userId,
      }),
    );

    await expect(
      service.reserveEnrollment(
        userId.toHexString(),
        'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
        now,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PERMIT_CONFLICT' }),
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('returns the same purchase-started permit idempotently without scanning all slots', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        purchase_started_at: now,
        reservation_attempt_id: purchaseAttemptId,
        slot: 1,
        status: 'purchase_started',
        user_id: userId,
      }),
    );

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).resolves.toEqual({
      permit: {
        attemptId: purchaseAttemptId,
        status: 'purchase_started',
      },
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects a different attempt against purchase-started without scanning all slots', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        purchase_started_at: now,
        reservation_attempt_id: purchaseAttemptId,
        slot: 1,
        status: 'purchase_started',
        user_id: userId,
      }),
    );

    await expect(
      service.reserveEnrollment(
        userId.toHexString(),
        'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
        now,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PERMIT_CONFLICT' }),
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('recycles an expired reservation that never crossed the purchase-start fence', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        reservation_attempt_id: purchaseAttemptId,
        reserved_until: new Date('2026-08-09T11:00:00.000Z'),
        slot: 1,
        status: 'reserved',
        user_id: userId,
      }),
    );

    await expect(
      service.reserveEnrollment(
        userId.toHexString(),
        'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
        now,
      ),
    ).resolves.toMatchObject({
      permit: {
        attemptId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
        status: 'reserved',
      },
    });
    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: expect.arrayContaining([
          { status: 'reserved', reserved_until: { $lte: now } },
        ]),
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('returns a distinct stable code when every pilot slot is committed', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(query(null));
    permitModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PILOT_FULL' }),
    });
  });

  it('releases only a pre-store reservation owned by the cancelling purchase attempt', async () => {
    const { permitModel, service } = makeService({ membership: null });

    await service.releaseEnrollment(userId.toHexString(), purchaseAttemptId);

    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        reservation_attempt_id: purchaseAttemptId,
        status: 'reserved',
        user_id: userId,
      },
      expect.objectContaining({
        $set: { status: 'available' },
        $unset: expect.objectContaining({ reservation_attempt_id: '' }),
      }),
      { returnDocument: 'before', runValidators: true },
    );
  });

  it('releases a pre-store reservation without creating a RevenueCat identity while billing is disabled', async () => {
    const { permitModel, service, userModel } = makeService({
      membership: null,
      options: { enabled: false },
    });
    userModel.findById.mockReturnValueOnce(query({ _id: userId }));

    await service.releaseEnrollment(userId.toHexString(), purchaseAttemptId);

    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: userId }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('atomically fences a live reservation before any store purchase starts', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOneAndUpdate.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        purchase_started_at: now,
        reservation_attempt_id: purchaseAttemptId,
        slot: 1,
        status: 'purchase_started',
        user_id: userId,
      }),
    );

    await expect(
      service.startEnrollmentPurchase(
        userId.toHexString(),
        purchaseAttemptId,
        now,
      ),
    ).resolves.toEqual({
      permit: {
        attemptId: purchaseAttemptId,
        status: 'purchase_started',
      },
    });
    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        app_user_id: appUserId,
        reservation_attempt_id: purchaseAttemptId,
        reserved_until: { $gt: now },
        status: 'reserved',
        user_id: userId,
      },
      {
        $set: { purchase_started_at: now, status: 'purchase_started' },
        $unset: { reserved_until: '' },
      },
      { returnDocument: 'after', runValidators: true },
    );
  });

  it('refuses to project a newly active purchase without a live or activated pilot permit', async () => {
    const { membershipModel, permitModel, service } = makeService({
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));
    permitModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(
      service.sync(userId.toHexString(), now),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('blocks the pre-charge path when a manual membership owns the account row', async () => {
    const { service } = makeService({
      membership: {
        _id: new Types.ObjectId(),
        end_date: new Date('2026-09-01T00:00:00.000Z'),
        source: 'admin',
        start_date: new Date('2026-08-01T00:00:00.000Z'),
        status: 'active',
        tier_id: tierId,
        user_id: userId,
      },
    });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      isActive: false,
      purchaseBlockedReason: 'manual_membership_conflict',
    });
    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('blocks purchase before store checkout when the configured tier is inactive', async () => {
    const { service, tierModel } = makeService({ membership: null });
    tierModel.findById.mockReturnValueOnce(
      query({ _id: tierId, is_active: false }),
    );

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      isActive: false,
      purchaseBlockedReason: 'tier_unavailable',
    });
  });

  it('blocks enrollment before the configured purchase open instant', async () => {
    const opensAt = new Date('2026-09-01T00:00:00+07:00');
    const { permitModel, service } = makeService({
      membership: null,
      options: { purchaseOpensAt: opensAt },
    });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      enrollment: { enrollmentOpen: false },
      purchaseBlockedReason: 'purchase_not_open',
      purchaseOpensAt: '2026-08-31T17:00:00.000Z',
    });
    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PURCHASE_NOT_OPEN' }),
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('opens enrollment at the configured purchase open instant', async () => {
    const opensAt = new Date('2026-09-01T00:00:00+07:00');
    const openNow = new Date('2026-08-31T17:00:00.000Z');
    const { service } = makeService({
      membership: null,
      options: { purchaseOpensAt: opensAt },
    });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), openNow),
    ).resolves.toMatchObject({
      enrollment: { enrollmentOpen: true },
      purchaseOpensAt: '2026-08-31T17:00:00.000Z',
    });
  });

  it('blocks enrollment while an active Quest uses a ranking path that omits the bonus ledger', async () => {
    const { questModel, service } = makeService({ membership: null });
    questModel.countDocuments.mockReturnValue(query(1));

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      enrollment: { enrollmentOpen: false },
      purchaseBlockedReason: 'quest_incompatible',
    });
    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('audits every published Quest that can run in the future before opening enrollment', async () => {
    const { questModel, service } = makeService({ membership: null });

    await service.getSubscriptionStatus(userId.toHexString(), now);

    expect(questModel.countDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        publication_status: { $ne: 'draft' },
        status: { $ne: 'close' },
        end_date: { $gte: now },
      }),
    );
    expect(questModel.countDocuments).toHaveBeenCalledWith(
      expect.not.objectContaining({ start_date: expect.anything() }),
    );
    expect(questModel.countDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: expect.arrayContaining([
          {
            tasks: {
              $elemMatch: expect.objectContaining({
                $or: [{ points: { $gt: 0 } }, { extra_point: { $gt: 0 } }],
                task_type: 'brand_purchase',
              }),
            },
          },
        ]),
      }),
    );
  });

  it('blocks enrollment until the task-v2 durable journal fence is verifiably active', async () => {
    const { questTransactions, service } = makeService({ membership: null });
    questTransactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('fetches provider truth and upserts a provider-managed membership', async () => {
    const { membershipModel, provider, service, userModel } = makeService({
      membership: null,
    });

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({
      enabled: true,
      isActive: true,
      status: 'active',
      productId: 'gogopass_monthly_thb',
    });
    expect(provider.getEntitlement).toHaveBeenCalledWith(appUserId);
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        benefits_terminated_at: { $exists: false },
        user_id: userId,
        source: 'revenuecat',
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          source: 'revenuecat',
          provider_app_user_id: appUserId,
          provider_environment: 'production',
          provider_management_url:
            'https://play.google.com/store/account/subscriptions',
          provider_status: 'active',
          status: 'active',
        }),
      }),
      { returnDocument: 'after', runValidators: true, upsert: true },
    );
    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: userId,
        anonymized_at: null,
        deletion_requested_at: null,
        disabled: { $ne: true },
        revenuecat_app_user_id: appUserId,
      },
      { $set: { membership_tier: 'gogopass' } },
    );
  });

  it('activates the original purchase-started seat when provider truth arrives later', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(query(null));

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({
      isActive: true,
    });
    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        app_user_id: appUserId,
        status: 'purchase_started',
        user_id: userId,
      },
      expect.objectContaining({
        $set: { activated_at: now, status: 'activated' },
      }),
      { returnDocument: 'after', runValidators: true },
    );
  });

  it('cannot overwrite an account-deletion membership tombstone with delayed provider truth', async () => {
    const tombstone = {
      benefits_terminated_at: new Date('2026-08-09T11:30:00.000Z'),
      end_date: new Date('2026-08-09T11:30:00.000Z'),
      provider_status: 'account_deleted',
      source: 'revenuecat',
      start_date: new Date('2026-08-01T00:00:00.000Z'),
      status: 'expired',
      tier_id: tierId,
      user_id: userId,
    };
    const { membershipModel, service, userModel } = makeService({
      membership: tombstone,
    });
    membershipModel.findOneAndUpdate.mockReturnValueOnce(query(null));

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({
      isActive: false,
      status: 'expired',
    });
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        benefits_terminated_at: { $exists: false },
      }),
      expect.objectContaining({
        $set: expect.objectContaining({ provider_app_user_id: appUserId }),
      }),
      expect.anything(),
    );
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalledWith(
      expect.anything(),
      { $set: { membership_tier: 'gogopass' } },
    );
  });

  it('preserves the entitlement span start across a continuous renewal', async () => {
    const { membershipModel, service } = makeService();

    await service.sync(userId.toHexString(), now);

    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: userId, source: 'revenuecat' }),
      expect.objectContaining({
        $set: expect.objectContaining({
          start_date: new Date('2026-08-01T00:00:00.000Z'),
          tier_assignment_started_at: expect.any(Date),
        }),
      }),
      { returnDocument: 'after', runValidators: true, upsert: true },
    );
  });

  it('refuses sandbox truth in a production environment before mutating membership', async () => {
    const { membershipModel, provider, service } = makeService({
      membership: null,
    });
    provider.getEntitlement.mockResolvedValueOnce({
      environment: 'sandbox',
      expiresAt: new Date('2026-09-09T12:00:00.000Z'),
      isActive: true,
      originalAppUserId: appUserId,
      productId: 'gogopass_monthly_thb',
      providerObservedAt: now,
      managementUrl: 'https://play.google.com/store/account/subscriptions',
      status: 'active',
    });

    await expect(
      service.sync(userId.toHexString(), now),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('projects provider expiry at its real timestamp and removes the cosmetic user tier', async () => {
    const { membershipModel, provider, service, userModel } = makeService();
    const providerExpiry = new Date('2026-08-08T12:00:00.000Z');
    provider.getEntitlement.mockResolvedValueOnce({
      environment: 'production',
      expiresAt: providerExpiry,
      isActive: false,
      originalAppUserId: appUserId,
      productId: 'gogopass_monthly_thb',
      providerObservedAt: now,
      status: 'expired',
      store: 'play_store',
      willRenew: false,
    });

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({
      isActive: false,
      status: 'expired',
    });
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: userId, source: 'revenuecat' }),
      expect.objectContaining({
        $set: expect.objectContaining({
          end_date: providerExpiry,
          provider_status: 'expired',
          status: 'expired',
        }),
      }),
      { returnDocument: 'after', runValidators: true },
    );
    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: userId,
        anonymized_at: null,
        deletion_requested_at: null,
        disabled: { $ne: true },
        revenuecat_app_user_id: appUserId,
      }),
      { $unset: { membership_tier: '' } },
    );
  });

  it('clears a stale cosmetic tier when provider truth has no entitlement row', async () => {
    const { provider, service, userModel } = makeService({ membership: null });
    provider.getEntitlement.mockResolvedValueOnce({
      isActive: false,
      originalAppUserId: appUserId,
      providerObservedAt: now,
      status: 'none',
    });

    await service.sync(userId.toHexString(), now);

    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: userId,
        anonymized_at: null,
        deletion_requested_at: null,
        disabled: { $ne: true },
        revenuecat_app_user_id: appUserId,
      }),
      { $unset: { membership_tier: '' } },
    );
  });

  it('records bounded provider-negative evidence for a purchase-started permit', async () => {
    const { permitModel, provider, service } = makeService({
      membership: null,
    });
    provider.getEntitlement.mockResolvedValueOnce({
      isActive: false,
      originalAppUserId: appUserId,
      providerObservedAt: now,
      status: 'none',
    });
    permitModel.findOneAndUpdate
      .mockReturnValueOnce(query(null))
      .mockReturnValueOnce(
        query({ app_user_id: appUserId, status: 'purchase_started' }),
      );

    await service.sync(userId.toHexString(), now);

    expect(permitModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        app_user_id: appUserId,
        status: 'purchase_started',
        user_id: userId,
      }),
      {
        $inc: { provider_inactive_observations: 1 },
        $set: {
          last_provider_inactive_at: now,
          last_provider_status: 'none',
        },
      },
      { returnDocument: 'after', runValidators: true },
    );
  });

  it('releases a 72-hour purchase attempt only after eleven prior provider-negative observations plus a fresh final check', async () => {
    const startedAt = new Date('2026-08-06T00:00:00.000Z');
    const reconciliationNow = new Date('2026-08-10T12:00:00.000Z');
    const { permitModel, provider, service } = makeService({
      membership: null,
    });
    provider.getEntitlement.mockResolvedValueOnce({
      isActive: false,
      originalAppUserId: appUserId,
      providerObservedAt: reconciliationNow,
      status: 'none',
    });
    permitModel.findOneAndUpdate.mockReturnValueOnce(
      query({
        app_user_id: appUserId,
        provider_inactive_observations: 11,
        purchase_started_at: startedAt,
        status: 'purchase_started',
      }),
    );

    await service.sync(userId.toHexString(), reconciliationNow);

    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        app_user_id: appUserId,
        last_provider_inactive_at: {
          $lte: new Date('2026-08-10T11:30:00.000Z'),
        },
        provider_inactive_observations: { $gte: 11 },
        purchase_started_at: { $lte: new Date('2026-08-07T12:00:00.000Z') },
        status: 'purchase_started',
        user_id: userId,
      }),
      expect.objectContaining({
        $set: { status: 'available' },
        $push: {
          reconciliation_history: {
            $each: [
              {
                action: 'released_after_provider_inactive',
                at: reconciliationNow,
                eligible_after: new Date('2026-08-07T12:00:00.000Z'),
                inactive_observations: 12,
                provider_status: 'none',
              },
            ],
            $slice: -20,
          },
        },
      }),
      { returnDocument: 'before', runValidators: true },
    );
    expect(permitModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it('reconciles a charged purchase-started seat during deletion grace without rehydrating membership', async () => {
    const deletionRequestedAt = new Date('2026-08-09T11:00:00.000Z');
    const { membershipModel, permitModel, provider, service, userModel } =
      makeService({ membership: null });
    permitModel.findOne.mockReturnValueOnce(
      query({
        _id: new Types.ObjectId(),
        app_user_id: appUserId,
        status: 'purchase_started',
        user_id: userId,
      }),
    );
    userModel.findById.mockReturnValueOnce(
      query({
        _id: userId,
        deletion_requested_at: deletionRequestedAt,
        revenuecat_app_user_id: appUserId,
      }),
    );
    provider.getEntitlement.mockResolvedValueOnce({
      environment: 'production',
      expiresAt: new Date('2026-09-09T12:00:00.000Z'),
      isActive: true,
      originalAppUserId: appUserId,
      productId: 'gogopass_monthly_thb',
      providerObservedAt: now,
      purchasedAt: now,
      status: 'active',
    });

    await service.reconcilePurchaseStartedAppUserId(appUserId, now);

    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        app_user_id: appUserId,
        status: 'purchase_started',
        user_id: userId,
      },
      expect.objectContaining({
        $set: { activated_at: now, status: 'activated' },
      }),
      { returnDocument: 'after', runValidators: true },
    );
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    {
      environment: 'sandbox' as const,
      productId: 'gogopass_monthly_thb',
    },
    {
      environment: 'production' as const,
      productId: 'unapproved_product',
    },
  ])(
    'does not activate a deletion-grace seat for $environment/$productId provider truth',
    async ({ environment, productId }) => {
      const { permitModel, provider, service, userModel } = makeService({
        membership: null,
      });
      permitModel.findOne.mockReturnValueOnce(
        query({
          app_user_id: appUserId,
          status: 'purchase_started',
          user_id: userId,
        }),
      );
      userModel.findById.mockReturnValueOnce(
        query({
          _id: userId,
          deletion_requested_at: now,
          revenuecat_app_user_id: appUserId,
        }),
      );
      provider.getEntitlement.mockResolvedValueOnce({
        environment,
        expiresAt: new Date('2026-09-09T12:00:00.000Z'),
        isActive: true,
        originalAppUserId: appUserId,
        productId,
        providerObservedAt: now,
        purchasedAt: now,
        status: 'active',
      });

      await expect(
        service.reconcilePurchaseStartedAppUserId(appUserId, now),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('turns a concurrent manual-membership insert into a conflict instead of taking ownership', async () => {
    const { membershipModel, service, userModel } = makeService({
      membership: null,
    });
    const duplicate = Object.assign(new Error('duplicate user membership'), {
      code: 11000,
    });
    const failedUpsert = query(null);
    failedUpsert.exec.mockRejectedValueOnce(duplicate);
    membershipModel.findOneAndUpdate.mockReturnValueOnce(failedUpsert);
    membershipModel.findOne
      .mockReturnValueOnce(query(null))
      .mockReturnValueOnce(
        query({
          _id: new Types.ObjectId(),
          end_date: new Date('2026-09-01T00:00:00.000Z'),
          source: 'admin',
          start_date: new Date('2026-08-01T00:00:00.000Z'),
          status: 'active',
          tier_id: tierId,
          user_id: userId,
        }),
      );

    await expect(
      service.sync(userId.toHexString(), now),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalledWith(userId, {
      $set: { membership_tier: 'gogopass' },
    });
  });

  it('reconciles provider truth for every known identity in a transfer event', async () => {
    const destinationUserId = new Types.ObjectId('65f0c0ffee1234567890abcf');
    const destinationAppUserId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const { provider, service, userModel } = makeService();
    userModel.find.mockReturnValueOnce(
      query([
        { _id: userId, revenuecat_app_user_id: appUserId },
        {
          _id: destinationUserId,
          revenuecat_app_user_id: destinationAppUserId,
        },
      ]),
    );

    await expect(
      service.syncByAppUserIds([appUserId, destinationAppUserId], now),
    ).resolves.toHaveLength(2);
    expect(provider.getEntitlement).toHaveBeenCalledTimes(2);
    expect(userModel.find).toHaveBeenCalledWith({
      anonymized_at: null,
      deletion_requested_at: null,
      disabled: { $ne: true },
      revenuecat_app_user_id: { $in: [appUserId, destinationAppUserId] },
    });
    expect(provider.getEntitlement).toHaveBeenNthCalledWith(1, appUserId);
    expect(provider.getEntitlement).toHaveBeenNthCalledWith(
      2,
      destinationAppUserId,
    );
  });

  it('does not let an expired sandbox snapshot revoke a production projection', async () => {
    const { membershipModel, provider, service, userModel } = makeService();
    provider.getEntitlement.mockResolvedValueOnce({
      environment: 'sandbox',
      expiresAt: new Date('2026-08-08T12:00:00.000Z'),
      isActive: false,
      originalAppUserId: appUserId,
      productId: 'gogopass_monthly_thb',
      providerObservedAt: now,
      status: 'expired',
    });

    await expect(
      service.sync(userId.toHexString(), now),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalledWith(userId, {
      $unset: { membership_tier: '' },
    });
  });

  it('does not let an older provider observation overwrite a newer active projection', async () => {
    const newerObservedAt = new Date('2026-08-09T11:30:00.000Z');
    const olderObservedAt = new Date('2026-08-09T11:00:00.000Z');
    const winner = {
      _id: new Types.ObjectId(),
      user_id: userId,
      tier_id: tierId,
      source: 'revenuecat',
      status: 'active',
      provider_entitlement_id: 'gogopass',
      provider_status: 'active',
      provider_product_id: 'gogopass_monthly_thb',
      provider_environment: 'production',
      provider_observed_at: newerObservedAt,
      start_date: new Date('2026-08-01T00:00:00.000Z'),
      end_date: new Date('2026-10-01T00:00:00.000Z'),
      last_verified_at: newerObservedAt,
    };
    const initial = {
      ...winner,
      provider_observed_at: new Date('2026-08-09T10:00:00.000Z'),
    };
    const { membershipModel, provider, service, userModel } = makeService({
      membership: initial,
    });
    provider.getEntitlement.mockResolvedValueOnce({
      environment: 'production',
      expiresAt: new Date('2026-08-08T12:00:00.000Z'),
      isActive: false,
      originalAppUserId: appUserId,
      productId: 'gogopass_monthly_thb',
      providerObservedAt: olderObservedAt,
      status: 'expired',
    });
    membershipModel.findOne
      .mockReturnValueOnce(query(initial))
      .mockReturnValueOnce(query(winner));
    membershipModel.findOneAndUpdate.mockReturnValueOnce(query(null));

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({
      isActive: true,
      currentPeriodEnd: '2026-10-01T00:00:00.000Z',
    });
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: [
          { provider_observed_at: { $exists: false } },
          { provider_observed_at: { $lte: olderObservedAt } },
        ],
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalledWith(userId, {
      $unset: { membership_tier: '' },
    });
  });

  it('starts a non-continuous resubscription at the latest purchase, not the first-ever purchase', async () => {
    const { membershipModel, provider, service } = makeService({
      membership: {
        _id: new Types.ObjectId(),
        user_id: userId,
        tier_id: tierId,
        source: 'revenuecat',
        status: 'expired',
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_monthly_thb',
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2026-02-01T00:00:00.000Z'),
      },
    });
    const latestPurchase = new Date('2026-08-09T12:00:00.000Z');
    provider.getEntitlement.mockResolvedValueOnce({
      environment: 'production',
      expiresAt: new Date('2026-09-09T12:00:00.000Z'),
      isActive: true,
      originalAppUserId: appUserId,
      originalPurchaseAt: new Date('2026-01-01T00:00:00.000Z'),
      productId: 'gogopass_monthly_thb',
      purchasedAt: latestPurchase,
      providerObservedAt: now,
      status: 'active',
    });

    await service.sync(userId.toHexString(), now);

    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: userId, source: 'revenuecat' }),
      expect.objectContaining({
        $set: expect.objectContaining({ start_date: latestPurchase }),
      }),
      { returnDocument: 'after', runValidators: true, upsert: true },
    );
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: userId, source: 'revenuecat' }),
      expect.objectContaining({
        $set: expect.objectContaining({
          provider_entitlement_periods: [
            expect.objectContaining({
              end_date: new Date('2026-02-01T00:00:00.000Z'),
              start_date: new Date('2026-01-01T00:00:00.000Z'),
            }),
            expect.objectContaining({
              end_date: new Date('2026-09-09T12:00:00.000Z'),
              start_date: latestPurchase,
            }),
          ],
        }),
      }),
      { returnDocument: 'after', runValidators: true, upsert: true },
    );
  });

  it('does not bridge an unpaid lapse when the stale local row still says active', async () => {
    const staleActivePeriod = {
      _id: new Types.ObjectId(),
      user_id: userId,
      tier_id: tierId,
      source: 'revenuecat',
      status: 'active',
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_product_id: 'gogopass_monthly_thb',
      start_date: new Date('2026-01-01T00:00:00.000Z'),
      end_date: new Date('2026-02-01T00:00:00.000Z'),
    };
    const { membershipModel, provider, service } = makeService({
      membership: staleActivePeriod,
    });
    const latestPurchase = new Date('2026-08-09T12:00:00.000Z');
    provider.getEntitlement.mockResolvedValueOnce({
      environment: 'production',
      expiresAt: new Date('2026-09-09T12:00:00.000Z'),
      isActive: true,
      originalAppUserId: appUserId,
      originalPurchaseAt: staleActivePeriod.start_date,
      productId: 'gogopass_monthly_thb',
      purchasedAt: latestPurchase,
      providerObservedAt: now,
      status: 'active',
    });

    await service.sync(userId.toHexString(), now);

    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: userId, source: 'revenuecat' }),
      expect.objectContaining({
        $set: expect.objectContaining({
          start_date: latestPurchase,
          provider_entitlement_periods: [
            expect.objectContaining({
              end_date: staleActivePeriod.end_date,
              start_date: staleActivePeriod.start_date,
            }),
            expect.objectContaining({
              end_date: new Date('2026-09-09T12:00:00.000Z'),
              start_date: latestPurchase,
            }),
          ],
        }),
      }),
      { returnDocument: 'after', runValidators: true, upsert: true },
    );
  });
});

/**
 * #5535: the admin tier save and the entitlement sync read one tier row. The
 * save refuses Off on the tier RevenueCat maps (founder, 4 Nov 2026, batch 4
 * item 8), so the sync keeps answering an active member; with that tier Off,
 * every sync answers 503.
 */
describe('the tier RevenueCat maps after a refused Off (#5535)', () => {
  /** One tier row: the admin save writes it, the entitlement sync reads it. */
  function sharedTier(isActive: boolean) {
    const row: Record<string, unknown> = {
      _id: tierId,
      name: 'GoGoPass Plus',
      is_active: isActive,
    };
    // #3960: the admin save reads and writes in its own transaction.
    const session = {
      withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const model = {
      db: { startSession: jest.fn().mockResolvedValue(session) },
      findById: jest.fn(() => query({ ...row })),
      findByIdAndUpdate: jest.fn(
        (_id: unknown, update: { $set: Record<string, unknown> }) => {
          Object.assign(row, update.$set);
          return query({ ...row });
        },
      ),
    };
    return { model, row };
  }

  it('refuses the admin save, so sync still answers an active member', async () => {
    const tier = sharedTier(true);
    const { options, service } = makeService({ tierModel: tier.model });
    const admin = new MembershipService(
      new MongoMembershipAdapter({} as never, tier.model as never, {} as never),
      { append: jest.fn(), appendRequired: jest.fn() } as never,
      options,
      new MongoTransactionAdapter(tier.model.db as never),
    );

    const refused = await admin
      .updateTier(tierId.toHexString(), { is_active: false } as never, {
        id: '65f0c0ffee1234567890abd1',
        label: 'ops',
      })
      .catch((caught: unknown) => caught);

    expect(refused).toBeInstanceOf(ConflictException);
    expect((refused as ConflictException).getResponse()).toEqual({
      code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
    });
    expect(tier.row.is_active).toBe(true);
    const readsBefore = tier.model.findById.mock.calls.length;
    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({ isActive: true });
    // The sync read the row the refused save left, not a tier of its own.
    expect(tier.model.findById.mock.calls.length).toBeGreaterThan(readsBefore);
  });

  it('answers 503 for that member while the tier is Off, which the refusal prevents', async () => {
    const tier = sharedTier(false);
    const { service } = makeService({ tierModel: tier.model });

    const outcome = await service
      .sync(userId.toHexString(), now)
      .catch((caught: unknown) => caught);

    expect(outcome).toBeInstanceOf(ServiceUnavailableException);
    expect((outcome as ServiceUnavailableException).message).toBe(
      'Membership tier is not configured for enrollment.',
    );
  });
});
