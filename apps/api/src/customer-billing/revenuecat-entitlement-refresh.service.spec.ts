import mongoose, { Types } from 'mongoose';
import type { RevenueCatOptions } from './revenuecat.types';
import { MembershipSchema } from 'src/admin/membership/schemas/membership.schema';
import { MongoRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.mongo.adapter';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';

function query<T>(value: T) {
  const chain = {
    exec: jest.fn().mockResolvedValue(value),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    sort: jest.fn(),
  };
  chain.lean.mockReturnValue(chain);
  chain.limit.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  chain.sort.mockReturnValue(chain);
  return chain;
}

function noPendingPermits() {
  return { find: jest.fn().mockReturnValue(query([])) };
}

const options: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'secret',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: ['annual', 'monthly'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: '65f0c0ffee1234567890abce',
  webhookAuthorization: 'authorization',
  webhookHmacSecret: 'a'.repeat(64),
};

describe('RevenueCatEntitlementRefreshService', () => {
  const now = new Date('2026-08-10T12:00:00.000Z');

  it('refreshes bounded stale subscribers independently', async () => {
    const membershipModel = {
      find: jest
        .fn()
        .mockReturnValue(
          query([
            { provider_app_user_id: 'app-user-1' },
            { provider_app_user_id: 'app-user-2' },
          ]),
        ),
    };
    const entitlements = {
      reconcilePurchaseStartedAppUserId: jest.fn().mockResolvedValue({}),
      syncByAppUserIds: jest
        .fn()
        .mockResolvedValueOnce([{}])
        .mockRejectedValueOnce(new Error('provider unavailable')),
    };
    const service = new RevenueCatEntitlementRefreshService(
      new MongoRevenueCatEntitlementRefreshAdapter(
        membershipModel as never,
        noPendingPermits() as never,
      ),
      entitlements as never,
      options,
    );

    await expect(service.runRefresh(now)).resolves.toEqual({
      failed: 1,
      scanned: 2,
      succeeded: 1,
    });
    expect(entitlements.syncByAppUserIds).toHaveBeenNthCalledWith(
      1,
      ['app-user-1'],
      now,
    );
    expect(entitlements.syncByAppUserIds).toHaveBeenNthCalledWith(
      2,
      ['app-user-2'],
      now,
    );
  });

  it('fairly selects every stale exact pilot identity, including inactive and expired memberships', async () => {
    const candidateQuery = query([
      { provider_app_user_id: 'expired-user', status: 'expired' },
      { provider_app_user_id: 'inactive-user', status: 'cancelled' },
    ]);
    const membershipModel = {
      find: jest.fn().mockReturnValue(candidateQuery),
    };
    const entitlements = {
      reconcilePurchaseStartedAppUserId: jest.fn().mockResolvedValue({}),
      syncByAppUserIds: jest.fn().mockResolvedValue([{}]),
    };
    const service = new RevenueCatEntitlementRefreshService(
      new MongoRevenueCatEntitlementRefreshAdapter(
        membershipModel as never,
        noPendingPermits() as never,
      ),
      entitlements as never,
      options,
    );

    await expect(service.runRefresh(now)).resolves.toEqual({
      failed: 0,
      scanned: 2,
      succeeded: 2,
    });
    expect(membershipModel.find).toHaveBeenCalledWith({
      $or: [
        { last_verified_at: { $exists: false } },
        { last_verified_at: null },
        {
          last_verified_at: {
            $lt: new Date(now.getTime() - 6 * 60 * 60 * 1000),
          },
        },
      ],
      provider_app_user_id: { $type: 'string', $ne: '' },
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_product_id: { $in: ['annual', 'monthly'] },
      source: 'revenuecat',
      tier_id: options.tierId,
    });
    expect(candidateQuery.sort).toHaveBeenCalledWith({
      last_verified_at: 1,
      _id: 1,
    });
    expect(candidateQuery.limit).toHaveBeenCalledWith(100);
  });

  it('reconciles purchase-started permits even before a Membership projection exists', async () => {
    const membershipModel = {
      find: jest
        .fn()
        .mockReturnValue(query([{ provider_app_user_id: 'existing-user' }])),
    };
    const permitQuery = query([
      { app_user_id: 'pending-user', status: 'purchase_started' },
      { app_user_id: 'existing-user', status: 'purchase_started' },
    ]);
    const permitModel = { find: jest.fn().mockReturnValue(permitQuery) };
    const entitlements = {
      reconcilePurchaseStartedAppUserId: jest.fn().mockResolvedValue({}),
      syncByAppUserIds: jest.fn().mockResolvedValue([{}]),
    };
    const service = new RevenueCatEntitlementRefreshService(
      new MongoRevenueCatEntitlementRefreshAdapter(
        membershipModel as never,
        permitModel as never,
      ),
      entitlements as never,
      options,
    );

    await expect(service.runRefresh(now)).resolves.toEqual({
      failed: 0,
      scanned: 2,
      succeeded: 2,
    });
    expect(permitModel.find).toHaveBeenCalledWith({
      app_user_id: { $type: 'string', $ne: '' },
      status: 'purchase_started',
    });
    expect(permitQuery.sort).toHaveBeenCalledWith({
      purchase_started_at: 1,
      _id: 1,
    });
    expect(permitQuery.limit).toHaveBeenCalledWith(100);
    expect(entitlements.reconcilePurchaseStartedAppUserId).toHaveBeenCalledWith(
      'pending-user',
      now,
    );
    expect(entitlements.reconcilePurchaseStartedAppUserId).toHaveBeenCalledWith(
      'existing-user',
      now,
    );
    expect(entitlements.syncByAppUserIds).not.toHaveBeenCalled();
  });

  it('declares the compound index used by the fair refresh scan', () => {
    expect(MembershipSchema.indexes()).toEqual(
      expect.arrayContaining([
        [
          {
            source: 1,
            provider_environment: 1,
            provider_entitlement_id: 1,
            provider_product_id: 1,
            last_verified_at: 1,
            _id: 1,
          },
          expect.objectContaining({
            name: 'gogopass_revenuecat_refresh',
            partialFilterExpression: {
              source: 'revenuecat',
              provider_app_user_id: { $type: 'string' },
            },
          }),
        ],
      ]),
    );
  });

  it('names the existing one-membership-per-user invariant explicitly', () => {
    expect(MembershipSchema.indexes()).toEqual(
      expect.arrayContaining([
        [
          { user_id: 1 },
          expect.objectContaining({
            name: 'uniq_membership_user_id',
            unique: true,
          }),
        ],
      ]),
    );
  });

  it('leaves membership index creation to the controlled GoGoPass migration', () => {
    expect(MembershipSchema.get('autoIndex')).toBe(false);
  });

  it('casts the scan tier filter to the configured tier ObjectId on the Membership schema (#2867)', async () => {
    const membershipModel = { find: jest.fn().mockReturnValue(query([])) };
    const service = new RevenueCatEntitlementRefreshService(
      new MongoRevenueCatEntitlementRefreshAdapter(
        membershipModel as never,
        noPendingPermits() as never,
      ),
      {
        reconcilePurchaseStartedAppUserId: jest.fn(),
        syncByAppUserIds: jest.fn(),
      } as never,
      options,
    );

    await expect(service.runRefresh(now)).resolves.toEqual({
      failed: 0,
      scanned: 0,
      succeeded: 0,
    });

    const [scan] = membershipModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    const model = (mongoose.models.RefreshScanCastSpec ??
      mongoose.model(
        'RefreshScanCastSpec',
        MembershipSchema,
        'memberships',
      )) as unknown as mongoose.Model<Record<string, unknown>>;
    const cast = model.find(scan).cast(model) as Record<string, unknown>;
    expect(cast.tier_id).toBeInstanceOf(Types.ObjectId);
    expect(String(cast.tier_id)).toBe(options.tierId);
  });

  it('skips provider and database work when the integration is disabled', async () => {
    const membershipModel = { find: jest.fn() };
    const entitlements = {
      reconcilePurchaseStartedAppUserId: jest.fn(),
      syncByAppUserIds: jest.fn(),
    };
    const service = new RevenueCatEntitlementRefreshService(
      new MongoRevenueCatEntitlementRefreshAdapter(
        membershipModel as never,
        noPendingPermits() as never,
      ),
      entitlements as never,
      { ...options, enabled: false },
    );

    await expect(service.runRefresh(now)).resolves.toEqual({
      failed: 0,
      scanned: 0,
      succeeded: 0,
    });
    expect(membershipModel.find).not.toHaveBeenCalled();
    expect(entitlements.syncByAppUserIds).not.toHaveBeenCalled();
  });

  it('does not overlap two refresh runs in one process', async () => {
    let resolveFind: (value: unknown[]) => void = () => undefined;
    const pending = new Promise<unknown[]>((resolve) => {
      resolveFind = resolve;
    });
    const membershipModel = {
      find: jest.fn().mockReturnValue(query(pending) as never),
    };
    const service = new RevenueCatEntitlementRefreshService(
      new MongoRevenueCatEntitlementRefreshAdapter(
        membershipModel as never,
        noPendingPermits() as never,
      ),
      {
        reconcilePurchaseStartedAppUserId: jest.fn(),
        syncByAppUserIds: jest.fn(),
      } as never,
      options,
    );

    const first = service.runRefresh(now);
    await expect(service.runRefresh(now)).resolves.toEqual({
      failed: 0,
      scanned: 0,
      skipped: 'already_running',
      succeeded: 0,
    });
    resolveFind([]);
    await first;
  });
});
