import {
  ConflictException,
  ForbiddenException,
  type Provider,
  ServiceUnavailableException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { isGoGoPassSubscriptionStatus } from '@gogocash/contracts';
import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import { User } from 'src/user/schemas/user.schema';
import { CustomerEntitlementService } from './customer-entitlement.service';
import {
  GOGOPASS_ADMISSION_OPTIONS,
  type GoGoPassAdmissionOptions,
} from './gogopass-admission';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { GoGoPassEnrollmentPermit } from './schemas/gogopass-enrollment-permit.schema';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
  type RevenueCatEntitlementProvider,
  type RevenueCatOptions,
} from './revenuecat.types';

function query<T>(result: T) {
  const chain = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    select: jest.fn(),
  };
  chain.lean.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  return chain;
}

const userId = new Types.ObjectId('65f0c0ffee1234567890abcd');
const tierId = new Types.ObjectId('65f0c0ffee1234567890abce');
const appUserId = '11111111-2222-4333-8444-555555555555';
const purchaseAttemptId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const now = new Date('2026-08-09T12:00:00.000Z');

function makeService(
  overrides: {
    admission?: Partial<GoGoPassAdmissionOptions>;
    membership?: Record<string, unknown> | null;
    provider?: Partial<RevenueCatEntitlementProvider>;
    options?: Partial<RevenueCatOptions>;
    user?: Record<string, unknown>;
  } = {},
) {
  const user = {
    _id: userId,
    revenuecat_app_user_id: appUserId,
    ...overrides.user,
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
  // Raw collections the service reaches through `membershipModel.db`: the
  // public-admission purchase attempt lock, the trial waiver claims and the
  // billing ledger (refund count). Defaults: nothing recorded.
  const collections = {
    attempts: {
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 0 }),
      findOne: jest.fn().mockResolvedValue(null),
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(
          async (
            filter: { _id: unknown },
            update: { $set: Record<string, unknown> },
          ) => ({ _id: filter._id, ...update.$set }),
        ),
    },
    claims: { findOne: jest.fn().mockResolvedValue(null) },
    ledger: { countDocuments: jest.fn().mockResolvedValue(0) },
  };
  const db = {
    collection: jest.fn((name: string) => {
      if (name === 'gogopass_purchase_attempts') return collections.attempts;
      if (name === 'gogopass_trial_waiver_claims') return collections.claims;
      if (name === 'gogopass_billing_events') return collections.ledger;
      throw new Error(`unexpected collection ${name}`);
    }),
  };
  const membershipModel = {
    db,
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
  const tierModel = {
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
  // Pilot mode with the sales switch unset: exactly the pre-A2 production
  // configuration, so every pilot test below runs against unchanged rules.
  const admission: GoGoPassAdmissionOptions = {
    publicAdmissionEnabled: false,
    salesOpen: null,
    ...overrides.admission,
  };

  return {
    collections,
    indexReadiness,
    membershipModel,
    permitModel,
    provider,
    questModel,
    questTransactions,
    service: new CustomerEntitlementService(
      userModel as never,
      tierModel as never,
      membershipModel as never,
      permitModel as never,
      questModel as never,
      questTransactions as never,
      provider,
      options,
      indexReadiness as never,
      admission,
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
      // Restates the partial index filter so the lookup is indexed.
      revenuecat_app_user_id: {
        $gt: '',
        $in: [appUserId, destinationAppUserId],
        $type: 'string',
      },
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

// A1 contract: the status DTO is the shared @gogocash/contracts shape. Every
// case below also runs the payload through the customer app's own guard, so a
// field the API emits but the app would reject is a red build here.
describe('CustomerEntitlementService GoGoPass status contract', () => {
  const activeTrialMembership = {
    _id: new Types.ObjectId(),
    user_id: userId,
    tier_id: tierId,
    source: 'revenuecat',
    status: 'active',
    provider_entitlement_id: 'gogopass',
    provider_status: 'active',
    provider_product_id: 'gogopass_monthly_thb',
    provider_store: 'app_store',
    provider_environment: 'production',
    provider_period_type: 'TRIAL',
    will_renew: true,
    start_date: new Date('2026-08-01T00:00:00.000Z'),
    end_date: new Date('2026-09-01T00:00:00.000Z'),
    last_verified_at: new Date('2026-08-09T11:00:00.000Z'),
    provider_observed_at: new Date('2026-08-09T11:00:00.000Z'),
  };

  it('given an uninvited account > then enrollment.reason is not the capacity lie and admissionReason names the real blocker', async () => {
    const { service } = makeService({
      membership: null,
      options: { pilotUserIds: [new Types.ObjectId().toHexString()] },
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).toMatchObject({
      admissionReason: 'pilot_not_invited',
      purchaseBlockedReason: 'pilot_not_invited',
    });
    expect(status.enrollment).toEqual({
      enrollmentOpen: false,
      maxMembers: 100,
    });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it('given every pilot seat committed > then capacity is the reason on both the legacy and the new field', async () => {
    const { permitModel, service } = makeService({ membership: null });
    permitModel.countDocuments.mockReturnValueOnce(query(100));
    permitModel.findOne.mockReturnValueOnce(query(null));

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).toMatchObject({
      admissionReason: 'pilot_capacity_reached',
      enrollment: {
        enrollmentOpen: false,
        maxMembers: 100,
        reason: 'pilot_capacity_reached',
      },
      purchaseBlockedReason: 'pilot_capacity_reached',
    });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it('given an open, unblocked account > then no admission reason is emitted', async () => {
    const { service } = makeService({ membership: null });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).not.toHaveProperty('admissionReason');
    expect(status).not.toHaveProperty('purchaseBlockedReason');
    expect(status.enrollment).toEqual({
      enrollmentOpen: true,
      maxMembers: 100,
    });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it('given an active App Store trial > then periodType, store, willRenew, billingIssue and an allowed planChange are projected', async () => {
    const { service } = makeService({ membership: activeTrialMembership });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).toMatchObject({
      billingIssue: false,
      isActive: true,
      periodType: 'trial',
      planChange: { allowed: true },
      store: 'app_store',
      willRenew: true,
    });
    expect(status.planChange).toEqual({ allowed: true });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it.each(['billing_issue', 'grace_period'])(
    'given an active membership in %s > then billingIssue is true and plan change waits for the payment fix',
    async (providerStatus) => {
      const { service } = makeService({
        membership: {
          ...activeTrialMembership,
          provider_period_type: 'normal',
          provider_status: providerStatus,
          provider_store: 'play_store',
        },
      });

      const status = await service.getSubscriptionStatus(
        userId.toHexString(),
        now,
      );

      expect(status).toMatchObject({
        billingIssue: true,
        isActive: true,
        periodType: 'normal',
        planChange: { allowed: false },
        status: providerStatus,
      });
      expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
    },
  );

  it('given a store-deferred downgrade to an allowlisted product > then planChange reports it and blocks a second change', async () => {
    const { service } = makeService({
      membership: {
        ...activeTrialMembership,
        provider_pending_change_at: new Date('2026-09-01T00:00:00.000Z'),
        provider_pending_product_id: 'gogopass_monthly_thb',
        provider_period_type: 'normal',
        provider_product_id: 'gogopass_annual_thb',
        provider_store: 'play_store',
      },
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status.planChange).toEqual({
      allowed: false,
      effectiveAt: '2026-09-01T00:00:00.000Z',
      pendingProductId: 'gogopass_monthly_thb',
    });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it.each([
    [
      'a non-allowlisted product',
      'gogopass_pro_thb',
      '2026-09-01T00:00:00.000Z',
    ],
    ['the current product', 'gogopass_monthly_thb', '2026-09-01T00:00:00.000Z'],
    [
      'a past effective date',
      'gogopass_annual_thb',
      '2026-08-01T00:00:00.000Z',
    ],
  ])(
    'given a pending change to %s > then it is ignored rather than shown',
    async (_label, pendingProductId, effectiveAt) => {
      const { service } = makeService({
        membership: {
          ...activeTrialMembership,
          provider_pending_change_at: new Date(effectiveAt),
          provider_pending_product_id: pendingProductId,
        },
      });

      const status = await service.getSubscriptionStatus(
        userId.toHexString(),
        now,
      );

      expect(status.planChange).toEqual({ allowed: true });
    },
  );

  it.each([
    ['promotional', 'promotional'],
    ['an unknown store', 'amazon'],
  ])(
    'given %s > then the member cannot self-serve a plan change',
    async (_label, store) => {
      const { service } = makeService({
        membership: { ...activeTrialMembership, provider_store: store },
      });

      const status = await service.getSubscriptionStatus(
        userId.toHexString(),
        now,
      );

      expect(status).toMatchObject({ planChange: { allowed: false }, store });
    },
  );

  it('given an expired membership > then trial and plan-change fields are withheld but billingIssue is explicit', async () => {
    const { service } = makeService({
      membership: {
        ...activeTrialMembership,
        end_date: new Date('2026-08-01T00:00:00.000Z'),
        provider_status: 'billing_issue',
        status: 'expired',
        will_renew: false,
      },
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).toMatchObject({
      billingIssue: false,
      isActive: false,
      status: 'expired',
      willRenew: false,
    });
    expect(status).not.toHaveProperty('periodType');
    expect(status).not.toHaveProperty('planChange');
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it('given an unknown stored period type or a null renewal flag > then neither reaches the wire', async () => {
    const { service } = makeService({
      membership: {
        ...activeTrialMembership,
        provider_period_type: 'lifetime',
        will_renew: null,
      },
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).not.toHaveProperty('periodType');
    expect(status).not.toHaveProperty('willRenew');
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it('given no membership at all > then no membership-derived contract fields are invented', async () => {
    const { service } = makeService({ membership: null });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    for (const field of [
      'billingIssue',
      'periodType',
      'planChange',
      'store',
      'willRenew',
    ]) {
      expect(status).not.toHaveProperty(field);
    }
  });
});

describe('CustomerEntitlementService public admission and record-always', () => {
  const outsidePilot = { pilotUserIds: [new Types.ObjectId().toHexString()] };
  const publicOpen = { publicAdmissionEnabled: true, salesOpen: true };

  it('given public admission > when a verified purchase arrives with no permit > then it is projected without a pilot seat', async () => {
    const { membershipModel, permitModel, service, userModel } = makeService({
      admission: publicOpen,
      membership: null,
      options: outsidePilot,
    });
    permitModel.findOne.mockReturnValue(query(null));
    permitModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({ isActive: true, status: 'active' });
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'revenuecat', user_id: userId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          provider_product_id: 'gogopass_monthly_thb',
          source: 'revenuecat',
          status: 'active',
        }),
      }),
      { returnDocument: 'after', runValidators: true, upsert: true },
    );
    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: userId }),
      { $set: { membership_tier: 'gogopass' } },
    );
  });

  it('given public admission > when a pilot-era purchase-started permit exists > then projection still activates it', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValueOnce(query(null));

    await service.sync(userId.toHexString(), now);

    expect(permitModel.findOneAndUpdate).toHaveBeenCalledWith(
      { app_user_id: appUserId, status: 'purchase_started', user_id: userId },
      expect.objectContaining({
        $set: { activated_at: now, status: 'activated' },
      }),
      { returnDocument: 'after', runValidators: true },
    );
  });

  it.each([
    { salesOpen: false, tierActive: true },
    { salesOpen: null, tierActive: false },
  ])(
    'given public admission with salesOpen=$salesOpen and tierActive=$tierActive > then a verified purchase is still recorded',
    async ({ salesOpen, tierActive }) => {
      const { membershipModel, permitModel, service, tierModel } = makeService({
        admission: { publicAdmissionEnabled: true, salesOpen },
        membership: null,
      });
      permitModel.findOne.mockReturnValue(query(null));
      permitModel.findOneAndUpdate.mockReturnValue(query(null));
      tierModel.findById.mockReturnValue(
        query({ _id: tierId, is_active: tierActive }),
      );

      await expect(
        service.sync(userId.toHexString(), now),
      ).resolves.toMatchObject({ isActive: true });
      expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'active' }),
        }),
        expect.objectContaining({ upsert: true }),
      );
    },
  );

  it('given public admission and sales open > when an account outside the pilot cohort reads status > then it is admitted without a seat count', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
      options: outsidePilot,
    });
    permitModel.findOne.mockReturnValueOnce(query(null));

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).not.toHaveProperty('admissionReason');
    expect(status).not.toHaveProperty('purchaseBlockedReason');
    expect(status.enrollment).toEqual({ enrollmentOpen: true, maxMembers: 0 });
    expect(permitModel.countDocuments).not.toHaveBeenCalled();
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it('given public admission with GOGOPASS_SALES_OPEN unset > then sales are closed on status and before the store sheet', async () => {
    const { permitModel, service } = makeService({
      admission: { publicAdmissionEnabled: true, salesOpen: null },
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );
    expect(status).toMatchObject({
      admissionReason: 'sales_closed',
      enrollment: { enrollmentOpen: false, maxMembers: 0 },
      purchaseBlockedReason: 'tier_unavailable',
    });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);

    for (const attempt of [
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
      service.startEnrollmentPurchase(
        userId.toHexString(),
        purchaseAttemptId,
        now,
      ),
    ]) {
      const error = await attempt.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(error).toMatchObject({
        response: expect.objectContaining({
          admissionReason: 'sales_closed',
          code: 'GOGOPASS_SALES_CLOSED',
        }),
      });
    }
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given public admission > when the account settles outside Thailand > then not_in_region blocks status and reserve', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
      user: { market: 'VN' },
    });
    permitModel.findOne.mockReturnValue(query(null));

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      admissionReason: 'not_in_region',
      enrollment: { enrollmentOpen: false },
      purchaseBlockedReason: 'tier_unavailable',
    });
    const error = await service
      .reserveEnrollment(userId.toHexString(), purchaseAttemptId, now)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error).toMatchObject({
      response: expect.objectContaining({
        admissionReason: 'not_in_region',
        code: 'GOGOPASS_NOT_IN_REGION',
      }),
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given public admission > when the account row predates the market field > then it is a Thai account', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
      user: { market: undefined },
    });
    permitModel.findOne.mockReturnValueOnce(query(null));

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({ enrollment: { enrollmentOpen: true } });
  });

  it('given public admission > when a published Quest would not get the boost > then sales stay open and quests are not scanned', async () => {
    const { permitModel, questModel, questTransactions, service } = makeService(
      { admission: publicOpen, membership: null },
    );
    questModel.countDocuments.mockReturnValue(query(1));
    questTransactions.durableJournalRequired.mockResolvedValue(false);
    permitModel.findOne.mockReturnValue(query(null));

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );
    expect(status).not.toHaveProperty('admissionReason');
    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).resolves.toMatchObject({ permit: { status: 'reserved' } });
    expect(questModel.countDocuments).not.toHaveBeenCalled();
    expect(questTransactions.durableJournalRequired).not.toHaveBeenCalled();
  });

  it('given public admission > when reserving > then the attempt id is echoed without taking a pilot seat', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
      options: outsidePilot,
    });
    permitModel.findOne.mockReturnValue(query(null));

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).resolves.toEqual({
      permit: {
        attemptId: purchaseAttemptId,
        expiresAt: '2026-08-10T12:00:00.000Z',
        status: 'reserved',
      },
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given public admission > when the purchase starts > then the echoed attempt is fenced without a seat', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
      options: outsidePilot,
    });
    permitModel.findOne.mockReturnValue(query(null));
    permitModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(
      service.startEnrollmentPurchase(
        userId.toHexString(),
        purchaseAttemptId,
        now,
      ),
    ).resolves.toEqual({
      permit: { attemptId: purchaseAttemptId, status: 'purchase_started' },
    });
  });

  it('given public admission > when another device owns a live pilot-era reservation > then reserve and start are still refused', async () => {
    const otherAttemptId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(
      query({
        app_user_id: appUserId,
        reservation_attempt_id: purchaseAttemptId,
        reserved_until: new Date('2026-08-10T12:00:00.000Z'),
        slot: 1,
        status: 'reserved',
        user_id: userId,
      }),
    );
    permitModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(
      service.reserveEnrollment(userId.toHexString(), otherAttemptId, now),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PERMIT_CONFLICT' }),
    });
    await expect(
      service.startEnrollmentPurchase(
        userId.toHexString(),
        otherAttemptId,
        now,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PERMIT_CONFLICT' }),
    });
  });

  it('given public admission > when an active member reserves > then activated is returned and the store sheet is never fenced open', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      options: outsidePilot,
    });
    permitModel.findOne.mockReturnValue(query(null));

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).resolves.toEqual({ permit: { status: 'activated' } });
    const error = await service
      .startEnrollmentPurchase(userId.toHexString(), purchaseAttemptId, now)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    expect(error).toMatchObject({
      response: expect.objectContaining({
        admissionReason: 'already_active_other_store',
        code: 'GOGOPASS_ALREADY_ACTIVE',
      }),
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given public admission > when an active member reads status > then no admission reason is invented for them', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      options: outsidePilot,
    });
    permitModel.findOne.mockReturnValueOnce(query(null));

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).toMatchObject({ isActive: true });
    expect(status).not.toHaveProperty('admissionReason');
  });

  it('given public admission > when a pilot purchase is still reconciling > then status keeps it pending', async () => {
    const { permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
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
      admissionReason: 'purchase_reconciliation_pending',
      purchaseBlockedReason: 'purchase_reconciliation_pending',
    });
  });
});

describe('CustomerEntitlementService pilot mode additions', () => {
  it('given pilot mode with GOGOPASS_SALES_OPEN explicitly false > then the kill switch closes pilot sales too', async () => {
    const { permitModel, service } = makeService({
      admission: { publicAdmissionEnabled: false, salesOpen: false },
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      admissionReason: 'sales_closed',
      enrollment: { enrollmentOpen: false, maxMembers: 100 },
      purchaseBlockedReason: 'tier_unavailable',
    });
    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_SALES_CLOSED' }),
    });
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given pilot mode with sales explicitly closed > when a pilot purchase-started seat verifies > then it is still honoured', async () => {
    const { membershipModel, service } = makeService({
      admission: { publicAdmissionEnabled: false, salesOpen: false },
      membership: null,
    });

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({ isActive: true });
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalled();
  });

  it('given pilot mode > when an already recorded RevenueCat membership renews without a permit > then the renewal is recorded (rollback from public admission never strands a payer)', async () => {
    const { membershipModel, permitModel, service } = makeService();
    permitModel.findOne.mockReturnValue(query(null));
    permitModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({ isActive: true });
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'active' }),
      }),
      expect.objectContaining({ upsert: true }),
    );
  });
});

describe('CustomerEntitlementService multi-identity sync', () => {
  it('reconciles every identity even when one provider pull fails, then reports the failure', async () => {
    const destinationUserId = new Types.ObjectId('65f0c0ffee1234567890abcf');
    const destinationAppUserId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const { membershipModel, provider, service, userModel } = makeService();
    userModel.find.mockReturnValueOnce(
      query([
        { _id: userId, revenuecat_app_user_id: appUserId },
        {
          _id: destinationUserId,
          revenuecat_app_user_id: destinationAppUserId,
        },
      ]),
    );
    let releaseDestination!: () => void;
    provider.getEntitlement
      .mockRejectedValueOnce(
        new ServiceUnavailableException('Membership verification failed.'),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseDestination = () =>
              resolve({
                environment: 'production',
                expiresAt: new Date('2026-09-09T12:00:00.000Z'),
                isActive: true,
                originalAppUserId: destinationAppUserId,
                productId: 'gogopass_monthly_thb',
                providerObservedAt: now,
                purchasedAt: new Date('2026-08-09T12:00:00.000Z'),
                status: 'active',
                store: 'play_store',
                willRenew: true,
              });
          }),
      );

    let settled = false;
    const outcome = service
      .syncByAppUserIds([appUserId, destinationAppUserId], now)
      .then(
        () => 'resolved',
        (error: unknown) => error,
      )
      .finally(() => {
        settled = true;
      });
    await new Promise((resolve) => setImmediate(resolve));
    // Promise.all would already have rejected here and abandoned the
    // destination identity mid-projection.
    expect(settled).toBe(false);

    releaseDestination();
    await expect(outcome).resolves.toBeInstanceOf(ServiceUnavailableException);
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: destinationUserId }),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('CustomerEntitlementService admission wiring', () => {
  const flagNames = [
    'GOGOPASS_PUBLIC_ADMISSION_ENABLED',
    'GOGOPASS_SALES_OPEN',
  ] as const;
  let savedFlags: Record<string, string | undefined>;

  beforeEach(() => {
    savedFlags = Object.fromEntries(
      flagNames.map((name) => [name, process.env[name]]),
    );
  });
  afterEach(() => {
    for (const name of flagNames) {
      if (savedFlags[name] === undefined) delete process.env[name];
      else process.env[name] = savedFlags[name];
    }
  });

  async function compile(extraProviders: Provider[] = []) {
    const moduleRef = await Test.createTestingModule({
      providers: [
        CustomerEntitlementService,
        ...[
          User.name,
          MembershipTier.name,
          Membership.name,
          GoGoPassEnrollmentPermit.name,
          Quest.name,
        ].map((name) => ({ provide: getModelToken(name), useValue: {} })),
        { provide: QuestTaskTransactionService, useValue: {} },
        { provide: REVENUECAT_ENTITLEMENT_PROVIDER, useValue: {} },
        { provide: REVENUECAT_OPTIONS, useValue: {} },
        { provide: GoGoPassIndexReadinessService, useValue: {} },
        ...extraProviders,
      ],
    }).compile();
    return (
      moduleRef.get(CustomerEntitlementService) as unknown as {
        admission: GoGoPassAdmissionOptions;
      }
    ).admission;
  }

  it('boots without a registered admission provider and fails closed to pilot mode', async () => {
    for (const name of flagNames) delete process.env[name];

    await expect(compile()).resolves.toEqual({
      publicAdmissionEnabled: false,
      salesOpen: null,
    });
  });

  it('reads the environment flags when no provider is registered', async () => {
    process.env.GOGOPASS_PUBLIC_ADMISSION_ENABLED = 'true';
    process.env.GOGOPASS_SALES_OPEN = '0';

    await expect(compile()).resolves.toEqual({
      publicAdmissionEnabled: true,
      salesOpen: false,
    });
  });

  it('prefers a registered admission provider over the environment', async () => {
    process.env.GOGOPASS_PUBLIC_ADMISSION_ENABLED = 'false';
    const registered = { publicAdmissionEnabled: true, salesOpen: true };

    await expect(
      compile([{ provide: GOGOPASS_ADMISSION_OPTIONS, useValue: registered }]),
    ).resolves.toEqual(registered);
  });
});

describe('CustomerEntitlementService App Review sandbox', () => {
  // Owner decision 8: sandbox is recorded on a production API only for an
  // allowlisted review account, shows active, and never pays a money benefit.
  const reviewer = { reviewSandboxUserIds: [userId.toHexString()] };
  const sandboxSnapshot = {
    environment: 'sandbox' as const,
    expiresAt: new Date('2026-08-09T12:05:00.000Z'),
    isActive: true,
    managementUrl: 'https://apps.apple.com/account/subscriptions',
    originalAppUserId: appUserId,
    originalPurchaseAt: now,
    productId: 'gogopass_monthly_thb',
    providerObservedAt: now,
    purchasedAt: now,
    status: 'active' as const,
    store: 'app_store',
    willRenew: true,
  };
  const reviewerSandboxRow = {
    _id: new Types.ObjectId(),
    end_date: new Date('2026-08-09T12:05:00.000Z'),
    last_verified_at: now,
    provider_entitlement_id: 'gogopass',
    provider_environment: 'sandbox',
    provider_observed_at: now,
    provider_product_id: 'gogopass_monthly_thb',
    provider_status: 'active',
    provider_store: 'app_store',
    source: 'revenuecat',
    start_date: new Date('2026-08-09T11:55:00.000Z'),
    status: 'active',
    tier_id: tierId,
    user_id: userId,
    will_renew: true,
  };

  it('given the allowlisted review account > when its sandbox purchase verifies > then it is recorded tagged sandbox and shows active with money benefits off', async () => {
    const { membershipModel, provider, service, userModel } = makeService({
      membership: null,
      options: reviewer,
    });
    provider.getEntitlement.mockResolvedValueOnce(sandboxSnapshot);

    const status = await service.sync(userId.toHexString(), now);

    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
    expect(status).toMatchObject({
      benefits: expect.objectContaining({ active: false }),
      isActive: true,
      productId: 'gogopass_monthly_thb',
      status: 'active',
      store: 'app_store',
    });
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'revenuecat', user_id: userId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          provider_entitlement_periods: [
            expect.objectContaining({ environment: 'sandbox' }),
          ],
          provider_environment: 'sandbox',
          source: 'revenuecat',
          status: 'active',
        }),
      }),
      { returnDocument: 'after', runValidators: true, upsert: true },
    );
    // No cosmetic member tier either: badges and campaign audiences never
    // treat the review account as a paying member.
    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: userId }),
      { $unset: { membership_tier: '' } },
    );
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalledWith(
      expect.anything(),
      { $set: { membership_tier: 'gogopass' } },
    );
  });

  it('given the same purchase in production truth > then benefits are active (control: sandbox alone turns them off)', async () => {
    const { provider, service } = makeService({
      membership: null,
      options: reviewer,
    });
    provider.getEntitlement.mockResolvedValueOnce({
      ...sandboxSnapshot,
      environment: 'production',
    });

    await expect(
      service.sync(userId.toHexString(), now),
    ).resolves.toMatchObject({
      benefits: expect.objectContaining({ active: true }),
      isActive: true,
    });
  });

  it('given an account that is not allowlisted > when sandbox truth arrives > then it is still refused before any write', async () => {
    const { membershipModel, provider, service, userModel } = makeService({
      membership: null,
      options: { reviewSandboxUserIds: [new Types.ObjectId().toHexString()] },
    });
    provider.getEntitlement.mockResolvedValueOnce(sandboxSnapshot);

    await expect(
      service.sync(userId.toHexString(), now),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given the review account > when a sandbox purchase is for a product outside the allowlist > then it is refused', async () => {
    const { membershipModel, provider, service } = makeService({
      membership: null,
      options: reviewer,
    });
    provider.getEntitlement.mockResolvedValueOnce({
      ...sandboxSnapshot,
      productId: 'unapproved_product',
    });

    await expect(
      service.sync(userId.toHexString(), now),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    { isActive: true, status: 'active' as const },
    { isActive: false, status: 'expired' as const },
  ])(
    'given the review account holds production truth > when a sandbox snapshot (isActive=$isActive) arrives > then sandbox never replaces it',
    async ({ isActive, status }) => {
      const { membershipModel, provider, service, userModel } = makeService({
        options: reviewer,
      });
      provider.getEntitlement.mockResolvedValueOnce({
        ...sandboxSnapshot,
        isActive,
        status,
      });

      await expect(
        service.sync(userId.toHexString(), now),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('given the review account with a live sandbox row > when it reads status > then it is active with money benefits off', async () => {
    const { service } = makeService({
      membership: reviewerSandboxRow,
      options: reviewer,
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
    expect(status).toMatchObject({
      benefits: expect.objectContaining({ active: false }),
      isActive: true,
      status: 'active',
    });
  });

  it('given a sandbox row for an account that is no longer allowlisted > when it reads status > then it is not shown as active', async () => {
    const { service } = makeService({ membership: reviewerSandboxRow });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      benefits: expect.objectContaining({ active: false }),
      isActive: false,
    });
  });

  it('given the review account is active in sandbox > when it tries to buy again under public admission > then reserve says activated and start is refused', async () => {
    const { permitModel, service } = makeService({
      admission: { publicAdmissionEnabled: true, salesOpen: true },
      membership: reviewerSandboxRow,
      options: reviewer,
    });
    permitModel.findOne.mockReturnValue(query(null));

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).resolves.toEqual({ permit: { status: 'activated' } });
    const error = await service
      .startEnrollmentPurchase(userId.toHexString(), purchaseAttemptId, now)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    expect(error).toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_ALREADY_ACTIVE' }),
    });
  });

  it('given pilot mode > when the review account purchase-started seat verifies in sandbox > then reconciliation records it', async () => {
    const { membershipModel, permitModel, provider, service } = makeService({
      membership: null,
      options: reviewer,
    });
    permitModel.findOne.mockReturnValueOnce(
      query({
        _id: new Types.ObjectId(),
        app_user_id: appUserId,
        status: 'purchase_started',
        user_id: userId,
      }),
    );
    provider.getEntitlement.mockResolvedValueOnce(sandboxSnapshot);

    await service.reconcilePurchaseStartedAppUserId(appUserId, now);

    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'revenuecat', user_id: userId }),
      expect.objectContaining({
        $set: expect.objectContaining({ provider_environment: 'sandbox' }),
      }),
      expect.objectContaining({ upsert: true }),
    );
  });

  it('given a webhook for the review account > when identities are reconciled > then its sandbox purchase is recorded', async () => {
    const { membershipModel, provider, service } = makeService({
      membership: null,
      options: reviewer,
    });
    provider.getEntitlement.mockResolvedValueOnce(sandboxSnapshot);

    await expect(service.syncByAppUserIds([appUserId], now)).resolves.toEqual([
      expect.objectContaining({ isActive: true }),
    ]);
    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({ provider_environment: 'sandbox' }),
      }),
      expect.anything(),
    );
  });
});

describe('CustomerEntitlementService period and plan-change persistence (G1)', () => {
  const trialSnapshot = {
    environment: 'production' as const,
    expiresAt: new Date('2026-09-09T12:00:00.000Z'),
    isActive: true,
    managementUrl: 'https://apps.apple.com/account/subscriptions',
    originalAppUserId: appUserId,
    originalPurchaseAt: new Date('2026-08-09T12:00:00.000Z'),
    periodType: 'trial' as const,
    productId: 'gogopass_monthly_thb',
    providerObservedAt: now,
    purchasedAt: new Date('2026-08-09T12:00:00.000Z'),
    status: 'active' as const,
    store: 'app_store',
    willRenew: true,
  };

  function lastProjectionUpdate(membershipModel: {
    findOneAndUpdate: jest.Mock;
  }) {
    const calls = membershipModel.findOneAndUpdate.mock.calls;
    return calls[calls.length - 1][1] as {
      $set: Record<string, unknown>;
      $unset?: Record<string, unknown>;
    };
  }

  it('given a trial snapshot > when it is projected > then provider_period_type is persisted on the membership', async () => {
    const { membershipModel, service } = makeService({
      membership: null,
      provider: { getEntitlement: jest.fn().mockResolvedValue(trialSnapshot) },
    });

    const status = await service.sync(userId.toHexString(), now);

    expect(lastProjectionUpdate(membershipModel).$set).toMatchObject({
      provider_period_type: 'trial',
    });
    expect(status).toMatchObject({ isActive: true, periodType: 'trial' });
  });

  it('given a stored trial period > when the snapshot no longer reports a period > then the stale value is unset, never kept', async () => {
    const { membershipModel, service } = makeService({
      membership: {
        _id: new Types.ObjectId(),
        end_date: new Date('2026-09-09T12:00:00.000Z'),
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_observed_at: new Date('2026-08-09T11:00:00.000Z'),
        provider_period_type: 'trial',
        provider_product_id: 'gogopass_monthly_thb',
        source: 'revenuecat',
        start_date: new Date('2026-08-09T12:00:00.000Z'),
        status: 'active',
        tier_id: tierId,
        user_id: userId,
      },
    });

    await service.sync(userId.toHexString(), now);

    const update = lastProjectionUpdate(membershipModel);
    expect(update.$set).not.toHaveProperty('provider_period_type');
    expect(update.$unset).toMatchObject({ provider_period_type: '' });
  });

  it('given a trial that converts to paid > then the snapshot hash changes', async () => {
    const trial = makeService({
      membership: null,
      provider: { getEntitlement: jest.fn().mockResolvedValue(trialSnapshot) },
    });
    const paid = makeService({
      membership: null,
      provider: {
        getEntitlement: jest
          .fn()
          .mockResolvedValue({ ...trialSnapshot, periodType: 'normal' }),
      },
    });

    await trial.service.sync(userId.toHexString(), now);
    await paid.service.sync(userId.toHexString(), now);

    expect(
      lastProjectionUpdate(trial.membershipModel).$set.provider_snapshot_sha256,
    ).not.toEqual(
      lastProjectionUpdate(paid.membershipModel).$set.provider_snapshot_sha256,
    );
  });

  it('given a PRODUCT_CHANGE to monthly while the pull still shows annual > then the deferred change is stored at the current period end and reaches the status', async () => {
    const { membershipModel, service } = makeService({
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          periodType: 'normal',
          productId: 'gogopass_annual_thb',
          store: 'play_store',
        }),
      },
    });

    const [status] = await service.syncByAppUserIds([appUserId], now, {
      productChange: {
        fromProductId: 'gogopass_annual_thb',
        toProductId: 'gogopass_monthly_thb',
      },
    });

    expect(lastProjectionUpdate(membershipModel).$set).toMatchObject({
      provider_pending_change_at: new Date('2026-09-09T12:00:00.000Z'),
      provider_pending_product_id: 'gogopass_monthly_thb',
    });
    expect(status.planChange).toEqual({
      allowed: false,
      effectiveAt: '2026-09-09T12:00:00.000Z',
      pendingProductId: 'gogopass_monthly_thb',
    });
  });

  it('given a PRODUCT_CHANGE whose pull is older than the row a newer pull already wrote > then the deferred change is still stored on that row', async () => {
    const newerRow = {
      _id: new Types.ObjectId(),
      end_date: new Date('2026-09-09T12:00:00.000Z'),
      last_verified_at: now,
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_observed_at: now,
      provider_product_id: 'gogopass_annual_thb',
      provider_status: 'active',
      provider_store: 'play_store',
      source: 'revenuecat',
      start_date: new Date('2026-08-09T12:00:00.000Z'),
      status: 'active',
      tier_id: tierId,
      user_id: userId,
      will_renew: true,
    };
    const { membershipModel, service } = makeService({
      membership: newerRow,
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          periodType: 'normal',
          productId: 'gogopass_annual_thb',
          providerObservedAt: new Date(now.getTime() - 60_000),
          store: 'play_store',
        }),
      },
    });

    const [status] = await service.syncByAppUserIds([appUserId], now, {
      productChange: {
        fromProductId: 'gogopass_annual_thb',
        toProductId: 'gogopass_monthly_thb',
      },
    });

    const calls = membershipModel.findOneAndUpdate.mock.calls;
    const [filter, update] = calls[calls.length - 1] as [
      Record<string, unknown>,
      { $set: Record<string, unknown> },
    ];
    // Fenced on the row as read, so a projection that moves it wins.
    expect(filter).toMatchObject({
      _id: newerRow._id,
      provider_observed_at: now,
      provider_product_id: 'gogopass_annual_thb',
    });
    expect(update.$set).toEqual({
      provider_pending_change_at: new Date('2026-09-09T12:00:00.000Z'),
      provider_pending_product_id: 'gogopass_monthly_thb',
    });
    expect(status.planChange).toEqual({
      allowed: false,
      effectiveAt: '2026-09-09T12:00:00.000Z',
      pendingProductId: 'gogopass_monthly_thb',
    });
  });

  it('given a PRODUCT_CHANGE whose projection loses the write race to a newer pull > then the deferred change is stored on the row that won', async () => {
    const row = {
      _id: new Types.ObjectId(),
      end_date: new Date('2026-09-09T12:00:00.000Z'),
      last_verified_at: new Date(now.getTime() - 60_000),
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_observed_at: new Date(now.getTime() - 60_000),
      provider_product_id: 'gogopass_annual_thb',
      provider_status: 'active',
      provider_store: 'play_store',
      source: 'revenuecat',
      start_date: new Date('2026-08-09T12:00:00.000Z'),
      status: 'active',
      tier_id: tierId,
      user_id: userId,
      will_renew: true,
    };
    const winner = {
      ...row,
      last_verified_at: new Date(now.getTime() + 1_000),
      provider_observed_at: new Date(now.getTime() + 1_000),
    };
    const { membershipModel, service } = makeService({
      membership: row,
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          periodType: 'normal',
          productId: 'gogopass_annual_thb',
          store: 'play_store',
        }),
      },
    });
    membershipModel.findOne
      .mockReturnValueOnce(query(row))
      .mockReturnValueOnce(query(winner));
    // The fenced projection write matches nothing: a newer pull won.
    membershipModel.findOneAndUpdate.mockReturnValueOnce(query(null));

    const [status] = await service.syncByAppUserIds([appUserId], now, {
      productChange: {
        fromProductId: 'gogopass_annual_thb',
        toProductId: 'gogopass_monthly_thb',
      },
    });

    const calls = membershipModel.findOneAndUpdate.mock.calls;
    const [filter, update] = calls[calls.length - 1] as [
      Record<string, unknown>,
      { $set: Record<string, unknown> },
    ];
    expect(filter).toMatchObject({
      _id: row._id,
      provider_observed_at: winner.provider_observed_at,
    });
    expect(update.$set).toEqual({
      provider_pending_change_at: new Date('2026-09-09T12:00:00.000Z'),
      provider_pending_product_id: 'gogopass_monthly_thb',
    });
    expect(status.planChange).toMatchObject({
      pendingProductId: 'gogopass_monthly_thb',
    });
  });

  it.each([
    ['a product outside the allowlist', 'gogopass_pro_thb', undefined],
    ['the product already in effect', 'gogopass_annual_thb', undefined],
    [
      'an old product that is not the one in effect',
      'gogopass_monthly_thb',
      'gogopass_legacy_thb',
    ],
  ])(
    'given a PRODUCT_CHANGE to %s > then no pending change is stored',
    async (_label, toProductId, fromProductId) => {
      const { membershipModel, service } = makeService({
        provider: {
          getEntitlement: jest.fn().mockResolvedValue({
            ...trialSnapshot,
            productId: 'gogopass_annual_thb',
          }),
        },
      });

      await service.syncByAppUserIds([appUserId], now, {
        productChange: {
          ...(fromProductId ? { fromProductId } : {}),
          toProductId,
        },
      });

      expect(lastProjectionUpdate(membershipModel).$set).not.toHaveProperty(
        'provider_pending_product_id',
      );
    },
  );

  const pendingDowngrade = {
    _id: new Types.ObjectId(),
    end_date: new Date('2026-09-09T12:00:00.000Z'),
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_observed_at: new Date('2026-08-09T11:00:00.000Z'),
    provider_pending_change_at: new Date('2026-09-09T12:00:00.000Z'),
    provider_pending_product_id: 'gogopass_monthly_thb',
    provider_product_id: 'gogopass_annual_thb',
    source: 'revenuecat',
    start_date: new Date('2026-08-09T12:00:00.000Z'),
    status: 'active',
    tier_id: tierId,
    user_id: userId,
  };

  it('given a stored pending downgrade > when the pull shows the new product in effect > then the pending change is cleared', async () => {
    const { membershipModel, service } = makeService({
      membership: pendingDowngrade,
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          expiresAt: new Date('2026-10-09T12:00:00.000Z'),
          periodType: 'normal',
          purchasedAt: new Date('2026-09-09T12:00:00.000Z'),
        }),
      },
    });

    await service.sync(userId.toHexString(), now);

    expect(lastProjectionUpdate(membershipModel).$unset).toMatchObject({
      provider_pending_change_at: '',
      provider_pending_product_id: '',
    });
  });

  it('given a stored pending downgrade > when an unrelated refresh keeps the old product renewing > then the pending change is kept', async () => {
    const { membershipModel, service } = makeService({
      membership: pendingDowngrade,
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          periodType: 'normal',
          productId: 'gogopass_annual_thb',
        }),
      },
    });

    await service.sync(userId.toHexString(), now);

    const update = lastProjectionUpdate(membershipModel);
    expect(update.$unset ?? {}).not.toHaveProperty(
      'provider_pending_product_id',
    );
  });

  it('given a stored pending downgrade > when the member cancels auto-renew > then the pending change is cleared', async () => {
    const { membershipModel, service } = makeService({
      membership: pendingDowngrade,
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          periodType: 'normal',
          productId: 'gogopass_annual_thb',
          status: 'cancelled',
          willRenew: false,
        }),
      },
    });

    await service.sync(userId.toHexString(), now);

    expect(lastProjectionUpdate(membershipModel).$unset).toMatchObject({
      provider_pending_product_id: '',
    });
  });

  it('given a stored pending downgrade > when the membership expires > then the pending change is cleared', async () => {
    const { membershipModel, service } = makeService({
      membership: pendingDowngrade,
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          expiresAt: new Date('2026-08-09T11:59:00.000Z'),
          isActive: false,
          productId: 'gogopass_annual_thb',
          status: 'expired',
        }),
      },
    });

    await service.sync(userId.toHexString(), now);

    expect(lastProjectionUpdate(membershipModel).$unset).toMatchObject({
      provider_pending_change_at: '',
      provider_pending_product_id: '',
    });
  });

  it('given a continuing membership > when a plan switch reports a new original purchase date > then the benefit anchor keeps the recorded one and the periods split at the switch', async () => {
    const recordedAnchor = new Date('2026-08-01T00:00:00.000Z');
    const { membershipModel, service } = makeService({
      membership: {
        _id: new Types.ObjectId(),
        end_date: new Date('2026-09-01T00:00:00.000Z'),
        original_purchase_at: recordedAnchor,
        provider_entitlement_id: 'gogopass',
        provider_entitlement_periods: [
          {
            end_date: new Date('2026-09-01T00:00:00.000Z'),
            entitlement_id: 'gogopass',
            environment: 'production',
            product_id: 'gogopass_monthly_thb',
            start_date: recordedAnchor,
            tier_id: tierId,
          },
        ],
        provider_environment: 'production',
        provider_observed_at: new Date('2026-08-09T11:00:00.000Z'),
        provider_product_id: 'gogopass_monthly_thb',
        source: 'revenuecat',
        start_date: recordedAnchor,
        status: 'active',
        tier_id: tierId,
        user_id: userId,
      },
      provider: {
        getEntitlement: jest.fn().mockResolvedValue({
          ...trialSnapshot,
          expiresAt: new Date('2027-08-09T12:00:00.000Z'),
          originalPurchaseAt: new Date('2026-08-09T12:00:00.000Z'),
          periodType: 'normal',
          productId: 'gogopass_annual_thb',
          purchasedAt: new Date('2026-08-09T12:00:00.000Z'),
        }),
      },
    });

    await service.sync(userId.toHexString(), now);

    const { $set } = lastProjectionUpdate(membershipModel);
    expect($set.original_purchase_at).toEqual(recordedAnchor);
    expect($set.provider_entitlement_periods).toEqual([
      expect.objectContaining({
        end_date: new Date('2026-08-09T12:00:00.000Z'),
        product_id: 'gogopass_monthly_thb',
        start_date: recordedAnchor,
      }),
      expect.objectContaining({
        end_date: new Date('2027-08-09T12:00:00.000Z'),
        product_id: 'gogopass_annual_thb',
        start_date: new Date('2026-08-09T12:00:00.000Z'),
      }),
    ]);
  });
});

describe('CustomerEntitlementService public admission purchase attempt lock (G1)', () => {
  const publicOpen = { publicAdmissionEnabled: true, salesOpen: true };
  const otherAttemptId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';

  it('given public admission > when reserving > then one attempt per account is persisted without a pilot seat', async () => {
    const { collections, permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).resolves.toEqual({
      permit: {
        attemptId: purchaseAttemptId,
        expiresAt: '2026-08-10T12:00:00.000Z',
        status: 'reserved',
      },
    });
    expect(collections.attempts.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: userId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          app_user_id: appUserId,
          reservation_attempt_id: purchaseAttemptId,
          reserved_until: new Date('2026-08-10T12:00:00.000Z'),
          status: 'reserved',
        }),
      }),
      expect.objectContaining({ upsert: true }),
    );
    expect(permitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given public admission and a live attempt from another device > then reserve and start are refused with the permit conflict', async () => {
    const { collections, permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));
    collections.attempts.findOne.mockResolvedValue({
      _id: userId,
      app_user_id: appUserId,
      purchase_started_at: new Date('2026-08-09T11:00:00.000Z'),
      reservation_attempt_id: purchaseAttemptId,
      status: 'purchase_started',
    });

    for (const attempt of [
      service.reserveEnrollment(userId.toHexString(), otherAttemptId, now),
      service.startEnrollmentPurchase(
        userId.toHexString(),
        otherAttemptId,
        now,
      ),
    ]) {
      const error = await attempt.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error).toMatchObject({
        response: expect.objectContaining({
          code: 'GOGOPASS_PERMIT_CONFLICT',
        }),
      });
    }
    expect(collections.attempts.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given public admission > when the reserving device starts > then its attempt moves to purchase_started', async () => {
    const { collections, permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));
    collections.attempts.findOne.mockResolvedValue({
      _id: userId,
      app_user_id: appUserId,
      reservation_attempt_id: purchaseAttemptId,
      reserved_until: new Date('2026-08-10T12:00:00.000Z'),
      status: 'reserved',
    });

    await expect(
      service.startEnrollmentPurchase(
        userId.toHexString(),
        purchaseAttemptId,
        now,
      ),
    ).resolves.toEqual({
      permit: { attemptId: purchaseAttemptId, status: 'purchase_started' },
    });
    expect(collections.attempts.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: userId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          purchase_started_at: now,
          reservation_attempt_id: purchaseAttemptId,
          status: 'purchase_started',
        }),
      }),
      expect.objectContaining({ upsert: true }),
    );
  });

  it('given public admission and a concurrent insert by another device > when the upsert collides > then the loser is refused', async () => {
    const { collections, permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));
    collections.attempts.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        _id: userId,
        app_user_id: appUserId,
        reservation_attempt_id: otherAttemptId,
        reserved_until: new Date('2026-08-10T12:00:00.000Z'),
        status: 'reserved',
      });
    collections.attempts.findOneAndUpdate.mockRejectedValueOnce(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
    );

    await expect(
      service.reserveEnrollment(userId.toHexString(), purchaseAttemptId, now),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_PERMIT_CONFLICT' }),
    });
  });

  it('given public admission and a started purchase > when status is read > then it projects purchase_reconciliation_pending', async () => {
    const { collections, permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));
    collections.attempts.findOne.mockResolvedValue({
      _id: userId,
      app_user_id: appUserId,
      purchase_started_at: new Date('2026-08-09T11:00:00.000Z'),
      reservation_attempt_id: purchaseAttemptId,
      status: 'purchase_started',
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).toMatchObject({
      admissionReason: 'purchase_reconciliation_pending',
      purchaseBlockedReason: 'purchase_reconciliation_pending',
    });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
  });

  it('given public admission and a started purchase older than 72 hours > then it no longer blocks another device', async () => {
    const { collections, permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));
    collections.attempts.findOne.mockResolvedValue({
      _id: userId,
      app_user_id: appUserId,
      purchase_started_at: new Date('2026-08-06T11:59:00.000Z'),
      reservation_attempt_id: purchaseAttemptId,
      status: 'purchase_started',
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );
    expect(status).not.toHaveProperty('admissionReason');
    await expect(
      service.reserveEnrollment(userId.toHexString(), otherAttemptId, now),
    ).resolves.toMatchObject({
      permit: { attemptId: otherAttemptId, status: 'reserved' },
    });
  });

  it('given public admission > when the purchase is recorded > then the attempt lock is removed', async () => {
    const { collections, permitModel, service } = makeService({
      admission: publicOpen,
      membership: null,
    });
    permitModel.findOne.mockReturnValue(query(null));
    permitModel.findOneAndUpdate.mockReturnValue(query(null));

    await service.sync(userId.toHexString(), now);

    expect(collections.attempts.deleteOne).toHaveBeenCalledWith({
      _id: userId,
    });
  });

  it('given pilot mode > then the public attempt collection is never touched', async () => {
    const { collections, service } = makeService({ membership: null });

    await service.getSubscriptionStatus(userId.toHexString(), now);
    await service.sync(userId.toHexString(), now);

    expect(collections.attempts.findOne).not.toHaveBeenCalled();
    expect(collections.attempts.deleteOne).not.toHaveBeenCalled();
  });
});

describe('CustomerEntitlementService trialFeeWaiverAllowance (G1)', () => {
  const trialEnv = {
    GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
    GOGOPASS_PAYOUT_FINGERPRINT_SECRET: 'k'.repeat(32),
  };
  const saved: Record<string, string | undefined> = {};
  const activeTrial = {
    _id: new Types.ObjectId(),
    end_date: new Date('2026-09-01T00:00:00.000Z'),
    last_verified_at: new Date('2026-08-09T11:00:00.000Z'),
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_observed_at: new Date('2026-08-09T11:00:00.000Z'),
    provider_period_type: 'trial',
    provider_product_id: 'gogopass_monthly_thb',
    provider_status: 'active',
    provider_store: 'app_store',
    source: 'revenuecat',
    start_date: new Date('2026-08-01T00:00:00.000Z'),
    status: 'active',
    tier_id: tierId,
    user_id: userId,
    will_renew: true,
  };

  beforeEach(() => {
    for (const [key, value] of Object.entries(trialEnv)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
  });
  afterEach(() => {
    for (const key of Object.keys(trialEnv)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('given an active trial the policy still grants > then the status carries allowance 1 and passes the shared guard', async () => {
    const { collections, service } = makeService({ membership: activeTrial });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).toMatchObject({
      periodType: 'trial',
      trialFeeWaiverAllowance: 1,
    });
    expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
    expect(collections.claims.findOne).toHaveBeenCalledWith(
      { _id: { $in: [`member:${userId.toHexString()}`] } },
      { projection: { _id: 1 } },
    );
  });

  it('given the trial waiver was already used > then the allowance is 0', async () => {
    const { collections, service } = makeService({ membership: activeTrial });
    collections.claims.findOne.mockResolvedValue({ _id: 'member:x' });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({ trialFeeWaiverAllowance: 0 });
  });

  it('given two refunds on the ledger > then trial benefits are barred and the allowance is 0', async () => {
    const { collections, service } = makeService({ membership: activeTrial });
    collections.ledger.countDocuments.mockImplementation(
      async (filter: { event_type: string }) =>
        filter.event_type === 'refund' ? 2 : 0,
    );

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({ trialFeeWaiverAllowance: 0 });
  });

  it('given the billing ledger is off > then the allowance fails closed to 0 without reading claims', async () => {
    delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
    const { collections, service } = makeService({ membership: activeTrial });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({ trialFeeWaiverAllowance: 0 });
    expect(collections.claims.findOne).not.toHaveBeenCalled();
  });

  it('given a paid period > then no allowance is sent', async () => {
    const { service } = makeService({
      membership: { ...activeTrial, provider_period_type: 'normal' },
    });

    const status = await service.getSubscriptionStatus(
      userId.toHexString(),
      now,
    );

    expect(status).not.toHaveProperty('trialFeeWaiverAllowance');
  });

  it('given stale verification (benefits inactive) during a trial > then the allowance is 0', async () => {
    const { service } = makeService({
      membership: {
        ...activeTrial,
        last_verified_at: new Date('2026-08-07T11:00:00.000Z'),
      },
    });

    await expect(
      service.getSubscriptionStatus(userId.toHexString(), now),
    ).resolves.toMatchObject({
      benefits: expect.objectContaining({ active: false }),
      periodType: 'trial',
      trialFeeWaiverAllowance: 0,
    });
  });

  /*
   * Verify-review finding: `benefits.active` said true for a trial the trial
   * policy grants nothing, so the app announced "Your GoGoPass benefits are
   * ready." It now follows the same resolver as the boosts and the waiver.
   */
  describe('benefits.active follows the trial policy', () => {
    it.each([
      [
        'two net refunds',
        (collections: ReturnType<typeof makeService>['collections']) =>
          collections.ledger.countDocuments.mockImplementation(
            async (filter: { event_type: string }) =>
              filter.event_type === 'refund' ? 2 : 0,
          ),
      ],
      [
        'the billing ledger off',
        () => delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED,
      ],
      [
        '`limited` without the fingerprint key',
        () => delete process.env.GOGOPASS_PAYOUT_FINGERPRINT_SECRET,
      ],
    ])(
      'given a trial with %s > then benefits are off and no waiver is offered',
      async (_label, arrange) => {
        const { collections, service } = makeService({
          membership: activeTrial,
        });
        arrange(collections);

        const status = await service.getSubscriptionStatus(
          userId.toHexString(),
          now,
        );

        expect(status).toMatchObject({
          benefits: expect.objectContaining({ active: false }),
          isActive: true,
          periodType: 'trial',
          trialFeeWaiverAllowance: 0,
        });
        expect(isGoGoPassSubscriptionStatus(status)).toBe(true);
      },
    );

    it('given a trial the policy grants > then benefits are on, reading the trial context once', async () => {
      const { collections, service } = makeService({ membership: activeTrial });

      await expect(
        service.getSubscriptionStatus(userId.toHexString(), now),
      ).resolves.toMatchObject({
        benefits: expect.objectContaining({ active: true }),
        trialFeeWaiverAllowance: 1,
      });
      // One context: the refund and reversal counts, then one claim read.
      expect(collections.ledger.countDocuments).toHaveBeenCalledTimes(2);
      expect(collections.claims.findOne).toHaveBeenCalledTimes(1);
    });

    it('given the trial waiver was already used > then the boosts keep benefits on with no waiver left', async () => {
      const { collections, service } = makeService({ membership: activeTrial });
      collections.claims.findOne.mockResolvedValue({ _id: 'member:x' });

      await expect(
        service.getSubscriptionStatus(userId.toHexString(), now),
      ).resolves.toMatchObject({
        benefits: expect.objectContaining({ active: true }),
        trialFeeWaiverAllowance: 0,
      });
    });

    it('given policy `full` without the fingerprint key > then trial benefits are on', async () => {
      delete process.env.GOGOPASS_PAYOUT_FINGERPRINT_SECRET;
      const previous = process.env.GOGOPASS_TRIAL_BENEFIT_POLICY;
      process.env.GOGOPASS_TRIAL_BENEFIT_POLICY = 'full';
      try {
        const { service } = makeService({ membership: activeTrial });

        await expect(
          service.getSubscriptionStatus(userId.toHexString(), now),
        ).resolves.toMatchObject({
          benefits: expect.objectContaining({ active: true }),
          trialFeeWaiverAllowance: 2,
        });
      } finally {
        if (previous === undefined) {
          delete process.env.GOGOPASS_TRIAL_BENEFIT_POLICY;
        } else {
          process.env.GOGOPASS_TRIAL_BENEFIT_POLICY = previous;
        }
      }
    });

    it('given a paid period > then benefits stay on without reading any trial fact', async () => {
      const { collections, service } = makeService({
        membership: { ...activeTrial, provider_period_type: 'normal' },
      });
      collections.ledger.countDocuments.mockResolvedValue(5);

      await expect(
        service.getSubscriptionStatus(userId.toHexString(), now),
      ).resolves.toMatchObject({
        benefits: expect.objectContaining({ active: true }),
      });
      expect(collections.ledger.countDocuments).not.toHaveBeenCalled();
      expect(collections.claims.findOne).not.toHaveBeenCalled();
    });
  });
});
