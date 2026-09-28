import { Types } from 'mongoose';
import type { GoGoPassBillingLedgerOptions } from './gogopass-billing-ledger.options';
import {
  GoGoPassReconciliationService,
  type GoGoPassReconciliationReceipt,
} from './gogopass-reconciliation.service';
import type { RevenueCatOptions } from './revenuecat.types';

const now = new Date('2026-09-26T21:20:00.000Z'); // 04:20 on 27 Sep in Bangkok
const paidAppUserId = '11111111-2222-4333-8444-555555555555';
const staleAppUserId = '66666666-7777-4888-9999-aaaaaaaaaaaa';

const revenueCatOptions: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'test-only',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: ['gogopass_annual_thb_v2', 'gogopass_monthly_thb_v2'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: '65f0c0ffee1234567890abcd',
  webhookAuthorization: 'Bearer webhook-test-only',
  webhookHmacSecret: 'hmac-test-only',
};

function chain<T>(result: T) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    sort: jest.fn(),
  };
  query.lean.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.sort.mockReturnValue(query);
  return query;
}

const activeSnapshot = {
  environment: 'production' as const,
  expiresAt: new Date('2026-10-27T00:00:00.000Z'),
  isActive: true,
  originalAppUserId: paidAppUserId,
  productId: 'gogopass_monthly_thb_v2',
  providerObservedAt: now,
  status: 'active' as const,
};
const inactiveSnapshot = {
  environment: 'production' as const,
  expiresAt: new Date('2026-09-20T00:00:00.000Z'),
  isActive: false,
  originalAppUserId: staleAppUserId,
  productId: 'gogopass_monthly_thb_v2',
  providerObservedAt: now,
  status: 'expired' as const,
};

/** A Mongoose Aggregate stand-in resolving to one `$facet` page. */
function aggregation(page: Record<string, unknown>) {
  const query = {
    exec: jest.fn().mockResolvedValue([page]),
    option: jest.fn(),
  };
  query.option.mockReturnValue(query);
  return query;
}

function count(value: number) {
  return value > 0 ? [{ count: value }] : [];
}

function makeService(
  input: {
    ineligibleMemberships?: number;
    ledgerCandidates?: string[];
    ledgerTotal?: number;
    options?: Partial<GoGoPassBillingLedgerOptions>;
    revenueCat?: Partial<RevenueCatOptions>;
    staleMemberships?: Array<Record<string, unknown>>;
    staleTotal?: number;
  } = {},
) {
  const ledgerCandidates = input.ledgerCandidates ?? [];
  const staleMemberships = input.staleMemberships ?? [];
  const ledgerModel = {
    aggregate: jest.fn().mockReturnValue(
      aggregation({
        candidates: ledgerCandidates.map((id) => ({ _id: id })),
        total: count(input.ledgerTotal ?? ledgerCandidates.length),
      }),
    ),
  };
  const membershipModel = {
    aggregate: jest.fn().mockReturnValue(
      aggregation({
        candidates: staleMemberships,
        ineligible: count(input.ineligibleMemberships ?? 0),
        total: count(input.staleTotal ?? staleMemberships.length),
      }),
    ),
    collection: { collectionName: 'memberships' },
    findOne: jest.fn().mockReturnValue(chain(null)),
  };
  const userModel = { collection: { collectionName: 'users' } };
  const entitlements = {
    syncByAppUserIds: jest.fn().mockResolvedValue([]),
  };
  const provider = {
    getEntitlement: jest.fn().mockResolvedValue(activeSnapshot),
  };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const service = new GoGoPassReconciliationService(
    ledgerModel as never,
    membershipModel as never,
    userModel as never,
    entitlements as never,
    provider as never,
    { ...revenueCatOptions, ...input.revenueCat },
    { ledgerMode: 'shadow', reconciliationEnabled: true, ...input.options },
    opsAlerts as never,
  );
  return {
    entitlements,
    ledgerModel,
    membershipModel,
    opsAlerts,
    provider,
    service,
  };
}

/** Runs once and narrows the receipt to a completed run. */
async function completedRun(service: GoGoPassReconciliationService) {
  const receipt = await service.runReconciliation(now);
  if ('skipped' in receipt && receipt.skipped !== undefined) {
    throw new Error(`reconciliation skipped: ${receipt.skipped}`);
  }
  return receipt as Extract<
    GoGoPassReconciliationReceipt,
    { paidNotMember: unknown }
  >;
}

describe('GoGoPassReconciliationService', () => {
  describe('gates', () => {
    it('does nothing while reconciliation is off', async () => {
      const { ledgerModel, membershipModel, service } = makeService({
        options: { reconciliationEnabled: false },
      });

      await expect(service.runReconciliation(now)).resolves.toMatchObject({
        skipped: 'disabled',
      });
      expect(ledgerModel.aggregate).not.toHaveBeenCalled();
      expect(membershipModel.aggregate).not.toHaveBeenCalled();
    });

    it('does nothing while RevenueCat entitlements are off', async () => {
      const { ledgerModel, service } = makeService({
        revenueCat: { enabled: false },
      });

      await expect(service.runReconciliation(now)).resolves.toMatchObject({
        skipped: 'disabled',
      });
      expect(ledgerModel.aggregate).not.toHaveBeenCalled();
    });

    it('never runs twice at once', async () => {
      const { ledgerModel, service } = makeService();
      let release: (value: unknown[]) => void = () => undefined;
      const pending = aggregation({});
      pending.exec.mockImplementation(
        () =>
          new Promise<unknown[]>((resolve) => {
            release = resolve;
          }),
      );
      ledgerModel.aggregate.mockReturnValue(pending);

      const first = service.runReconciliation(now);
      await expect(service.runReconciliation(now)).resolves.toMatchObject({
        skipped: 'already_running',
      });
      release([]);
      await expect(first).resolves.not.toHaveProperty('skipped');
    });

    it('runs on the schedule only on the single legacy-cron owner', async () => {
      const { service } = makeService();
      const run = jest
        .spyOn(service, 'runReconciliation')
        .mockResolvedValue({} as never);
      const previous = process.env.CRON_ENABLED;
      try {
        process.env.CRON_ENABLED = 'false';
        await service.reconcileOnSchedule();
        expect(run).not.toHaveBeenCalled();

        delete process.env.CRON_ENABLED;
        await service.reconcileOnSchedule();
        expect(run).toHaveBeenCalledTimes(1);
      } finally {
        if (previous === undefined) delete process.env.CRON_ENABLED;
        else process.env.CRON_ENABLED = previous;
      }
    });

    it('swallows a failed scheduled run so the scheduler keeps going', async () => {
      const { service } = makeService();
      jest
        .spyOn(service, 'runReconciliation')
        .mockRejectedValue(new Error('mongo down'));
      jest
        .spyOn(
          (service as unknown as { logger: { error: () => void } }).logger,
          'error',
        )
        .mockImplementation(() => undefined);

      await expect(service.reconcileOnSchedule()).resolves.toBeUndefined();
    });
  });

  describe('paid but not a member', () => {
    it('reads entitling ledger events whose paid period is still running', async () => {
      const { ledgerModel, service } = makeService();

      await service.runReconciliation(now);

      const [pipeline] = ledgerModel.aggregate.mock.calls[0];
      expect(pipeline[0]).toEqual({
        $match: {
          $or: [
            {
              app_user_id: { $type: 'string', $ne: '' },
              event_type: {
                $in: ['initial', 'renewal', 'product_change', 'uncancel'],
              },
              expires_at: { $gt: now },
              observed_at: { $lte: new Date(now.getTime() - 60 * 60 * 1_000) },
              product_id: {
                $in: ['gogopass_annual_thb_v2', 'gogopass_monthly_thb_v2'],
              },
            },
            { event_type: { $in: ['refund', 'refund_reversed'] } },
          ],
          environment: 'production',
        },
      });
    });

    it('drops store transactions the ledger records as refunded before grouping by account', async () => {
      const { ledgerModel, service } = makeService();

      await service.runReconciliation(now);

      const [pipeline] = ledgerModel.aggregate.mock.calls[0] as [
        Array<Record<string, any>>,
      ];
      const isEntitling = {
        $in: [
          '$event_type',
          ['initial', 'renewal', 'product_change', 'uncancel'],
        ],
      };
      expect(pipeline[1]).toEqual({
        $group: {
          _id: { store: '$store', transaction: '$store_transaction_id' },
          appUserIds: {
            $addToSet: { $cond: [isEntitling, '$app_user_id', null] },
          },
          latestObservedAt: {
            $max: { $cond: [isEntitling, '$observed_at', null] },
          },
          refunds: {
            $sum: { $cond: [{ $eq: ['$event_type', 'refund'] }, 1, 0] },
          },
          reversals: {
            $sum: {
              $cond: [{ $eq: ['$event_type', 'refund_reversed'] }, 1, 0],
            },
          },
        },
      });
      expect(pipeline[2]).toEqual({
        $match: {
          $expr: { $lte: ['$refunds', '$reversals'] },
          latestObservedAt: { $ne: null },
        },
      });
      expect(pipeline.slice(3, 6)).toEqual([
        { $unwind: '$appUserIds' },
        { $match: { appUserIds: { $type: 'string', $ne: '' } } },
        {
          $group: {
            _id: '$appUserIds',
            latestObservedAt: { $max: '$latestObservedAt' },
          },
        },
      ]);
      // Both exclusions come before the per-run budget.
      const facetAt = pipeline.findIndex((stage) => '$facet' in stage);
      expect(facetAt).toBeGreaterThan(5);
    });

    it('drops accounts that already hold an active membership inside the query, before the batch limit', async () => {
      const { ledgerModel, service } = makeService();

      await service.runReconciliation(now);

      const [pipeline] = ledgerModel.aggregate.mock.calls[0] as [
        Array<Record<string, any>>,
      ];
      const lookupAt = pipeline.findIndex((stage) => '$lookup' in stage);
      expect(pipeline[lookupAt].$lookup).toEqual({
        as: 'activeMembership',
        from: 'memberships',
        let: { appUserId: { $toLower: '$_id' } },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ['$provider_app_user_id', '$$appUserId'] },
              end_date: { $gt: now },
              source: 'revenuecat',
              status: 'active',
            },
          },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
      });
      expect(pipeline[lookupAt + 1]).toEqual({
        $match: { activeMembership: { $size: 0 } },
      });
      const facet = pipeline[lookupAt + 2].$facet;
      expect(facet.candidates).toEqual([
        { $sort: { latestObservedAt: -1, _id: 1 } },
        { $limit: 200 },
        { $project: { _id: 1 } },
      ]);
      expect(facet.total).toEqual([{ $count: 'count' }]);
    });

    it('bounds the candidate query in time', async () => {
      const { ledgerModel, membershipModel, service } = makeService();

      await service.runReconciliation(now);

      for (const model of [ledgerModel, membershipModel]) {
        expect(
          model.aggregate.mock.results[0].value.option,
        ).toHaveBeenCalledWith({ allowDiskUse: true, maxTimeMS: 120_000 });
      }
    });

    it('reports candidates past the budget as deferred and warns', async () => {
      const { service } = makeService({
        ledgerCandidates: [paidAppUserId],
        ledgerTotal: 7,
      });
      const warn = jest
        .spyOn(
          (service as unknown as { logger: { warn: () => void } }).logger,
          'warn',
        )
        .mockImplementation(() => undefined);

      const receipt = await completedRun(service);

      expect(receipt.paidNotMember).toMatchObject({ checked: 1, deferred: 6 });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('paid_deferred=6'),
      );
    });

    it('leaves a paid member who already has an active membership alone', async () => {
      const { entitlements, membershipModel, opsAlerts, provider, service } =
        makeService({ ledgerCandidates: [paidAppUserId] });
      membershipModel.findOne.mockReturnValue(chain({ _id: 'm1' }));

      const receipt = await completedRun(service);

      expect(membershipModel.findOne).toHaveBeenCalledWith({
        end_date: { $gt: now },
        provider_app_user_id: paidAppUserId,
        source: 'revenuecat',
        status: 'active',
      });
      expect(provider.getEntitlement).not.toHaveBeenCalled();
      expect(entitlements.syncByAppUserIds).not.toHaveBeenCalled();
      expect(receipt.paidNotMember).toEqual({
        checked: 1,
        deferred: 0,
        healed: 0,
        superseded: 0,
        unresolved: 0,
      });
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('auto-syncs a store-active purchase with no membership and raises the P1 alert', async () => {
      const { entitlements, membershipModel, opsAlerts, service } = makeService(
        { ledgerCandidates: [paidAppUserId] },
      );
      membershipModel.findOne
        .mockReturnValueOnce(chain(null))
        .mockReturnValueOnce(chain({ _id: 'm1' }));

      const receipt = await completedRun(service);

      expect(entitlements.syncByAppUserIds).toHaveBeenCalledWith(
        [paidAppUserId],
        now,
      );
      expect(receipt.paidNotMember).toMatchObject({ healed: 1, unresolved: 0 });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.gogopass.paid_not_member',
        occurrenceId: 'gogopass-reconciliation:paid_not_member:2026-09-27',
        batchSize: 1,
        vars: {
          count: '1',
          healed: '1',
          occurredAt: now.toISOString(),
          unresolved: '0',
        },
      });
    });

    it('counts a purchase the sync still cannot project as unresolved', async () => {
      const { entitlements, opsAlerts, service } = makeService({
        ledgerCandidates: [paidAppUserId],
      });
      entitlements.syncByAppUserIds.mockRejectedValue(
        new Error('A valid GoGoPass pilot enrollment permit is required.'),
      );

      const receipt = await completedRun(service);

      expect(receipt.paidNotMember).toMatchObject({ healed: 0, unresolved: 1 });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.gogopass.paid_not_member',
          vars: expect.objectContaining({ unresolved: '1' }),
        }),
      );
    });

    it('treats a store that no longer reports the purchase active as superseded, not an incident', async () => {
      const { entitlements, opsAlerts, provider, service } = makeService({
        ledgerCandidates: [paidAppUserId],
      });
      provider.getEntitlement.mockResolvedValue(inactiveSnapshot);

      const receipt = await completedRun(service);

      expect(entitlements.syncByAppUserIds).not.toHaveBeenCalled();
      expect(receipt.paidNotMember).toMatchObject({
        superseded: 1,
        unresolved: 0,
      });
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('counts an unreachable store as unresolved', async () => {
      const { provider, service } = makeService({
        ledgerCandidates: [paidAppUserId],
      });
      provider.getEntitlement.mockRejectedValue(new Error('timeout'));

      const receipt = await completedRun(service);

      expect(receipt.paidNotMember).toMatchObject({ unresolved: 1 });
    });

    it('never puts an app user id into the alert or the log', async () => {
      const { opsAlerts, service } = makeService({
        ledgerCandidates: [paidAppUserId],
      });
      const log = jest
        .spyOn(
          (service as unknown as { logger: { log: () => void } }).logger,
          'log',
        )
        .mockImplementation(() => undefined);

      await service.runReconciliation(now);

      expect(JSON.stringify(opsAlerts.dispatch.mock.calls)).not.toContain(
        paidAppUserId,
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain(paidAppUserId);
    });
  });

  describe('member but not paid', () => {
    const staleMembership = {
      _id: new Types.ObjectId(),
      provider_app_user_id: staleAppUserId,
    };

    it('reads active memberships not verified for more than 24 hours', async () => {
      const { membershipModel, service } = makeService();

      await service.runReconciliation(now);

      const [pipeline] = membershipModel.aggregate.mock.calls[0];
      expect(pipeline[0]).toEqual({
        $match: {
          $or: [
            { last_verified_at: { $exists: false } },
            { last_verified_at: null },
            {
              last_verified_at: {
                $lt: new Date(now.getTime() - 24 * 60 * 60 * 1_000),
              },
            },
          ],
          provider_app_user_id: { $type: 'string', $ne: '' },
          source: 'revenuecat',
          status: 'active',
        },
      });
    });

    it('skips accounts the sync never touches, with the same filter as the sync, before the batch limit', async () => {
      const { membershipModel, service } = makeService();

      await service.runReconciliation(now);

      const [pipeline] = membershipModel.aggregate.mock.calls[0] as [
        Array<Record<string, any>>,
      ];
      expect(pipeline[1].$lookup).toEqual({
        as: 'eligibleUser',
        from: 'users',
        let: { userId: '$user_id' },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ['$_id', '$$userId'] },
              anonymized_at: null,
              deletion_requested_at: null,
              disabled: { $ne: true },
            },
          },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
      });
      const facet = pipeline[2].$facet;
      expect(facet.candidates).toEqual([
        { $match: { eligibleUser: { $ne: [] } } },
        { $sort: { last_verified_at: 1, _id: 1 } },
        { $limit: 200 },
        { $project: { _id: 1, provider_app_user_id: 1 } },
      ]);
      expect(facet.ineligible).toEqual([
        { $match: { eligibleUser: { $size: 0 } } },
        { $count: 'count' },
      ]);
    });

    it('counts ineligible rows without re-checking or alerting on them', async () => {
      const { opsAlerts, provider, service } = makeService({
        ineligibleMemberships: 3,
      });

      const receipt = await completedRun(service);

      expect(receipt.memberNotPaid).toEqual({
        deferred: 0,
        expired: 0,
        ineligible: 3,
        refreshed: 0,
        scanned: 0,
        unresolved: 0,
      });
      expect(provider.getEntitlement).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('expires a membership the store says has ended and raises the alert', async () => {
      const { entitlements, membershipModel, opsAlerts, provider, service } =
        makeService({ staleMemberships: [staleMembership] });
      provider.getEntitlement.mockResolvedValue(inactiveSnapshot);
      membershipModel.findOne.mockReturnValue(
        chain({ end_date: inactiveSnapshot.expiresAt, status: 'expired' }),
      );

      const receipt = await completedRun(service);

      expect(entitlements.syncByAppUserIds).toHaveBeenCalledWith(
        [staleAppUserId],
        now,
      );
      expect(membershipModel.findOne).toHaveBeenCalledWith({
        _id: staleMembership._id,
      });
      expect(receipt.memberNotPaid).toEqual({
        deferred: 0,
        expired: 1,
        ineligible: 0,
        refreshed: 0,
        scanned: 1,
        unresolved: 0,
      });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.gogopass.member_not_paid',
        occurrenceId: 'gogopass-reconciliation:member_not_paid:2026-09-27',
        batchSize: 1,
        vars: {
          count: '1',
          occurredAt: now.toISOString(),
          unresolved: '0',
        },
      });
    });

    it('refreshes a stale membership the store still reports active, without an alert', async () => {
      const { entitlements, membershipModel, opsAlerts, service } = makeService(
        {
          staleMemberships: [staleMembership],
        },
      );
      membershipModel.findOne.mockReturnValue(
        chain({
          end_date: new Date('2026-10-27T00:00:00.000Z'),
          last_verified_at: now,
          status: 'active',
        }),
      );

      const receipt = await completedRun(service);

      expect(entitlements.syncByAppUserIds).toHaveBeenCalledWith(
        [staleAppUserId],
        now,
      );
      expect(receipt.memberNotPaid).toMatchObject({
        expired: 0,
        refreshed: 1,
        unresolved: 0,
      });
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('does not count a store-active membership as refreshed when the sync could not verify it', async () => {
      const { membershipModel, opsAlerts, service } = makeService({
        staleMemberships: [staleMembership],
      });
      // For example a disabled account: the sync matches no user and writes nothing.
      membershipModel.findOne.mockReturnValue(
        chain({
          end_date: new Date('2026-10-27T00:00:00.000Z'),
          last_verified_at: new Date('2026-09-20T00:00:00.000Z'),
          status: 'active',
        }),
      );

      const receipt = await completedRun(service);

      expect(receipt.memberNotPaid).toMatchObject({
        refreshed: 0,
        unresolved: 1,
      });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'ops.gogopass.member_not_paid' }),
      );
    });

    it('reports a membership it could not verify or expire as unresolved', async () => {
      const { membershipModel, opsAlerts, provider, service } = makeService({
        staleMemberships: [
          staleMembership,
          { ...staleMembership, _id: new Types.ObjectId() },
        ],
      });
      provider.getEntitlement
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce(inactiveSnapshot);
      membershipModel.findOne.mockReturnValue(
        chain({
          end_date: new Date('2026-10-01T00:00:00.000Z'),
          status: 'active',
        }),
      );

      const receipt = await completedRun(service);

      expect(receipt.memberNotPaid).toMatchObject({
        expired: 0,
        unresolved: 2,
      });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.gogopass.member_not_paid',
          vars: expect.objectContaining({ count: '0', unresolved: '2' }),
        }),
      );
    });
  });
});
