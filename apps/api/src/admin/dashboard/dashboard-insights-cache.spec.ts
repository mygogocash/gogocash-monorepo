import { ForbiddenException } from '@nestjs/common';

import {
  DASHBOARD_INSIGHTS_CACHE_TTL_MS,
  DashboardInsightsCache,
  resolveDashboardCacheTtlMs,
} from './dashboard-insights-cache';
import { DashboardService } from './dashboard.service';
import type { DashboardEngagementPort } from './dashboard-engagement.port';
import type { DashboardMembersPort } from './dashboard-members.port';
import type { DashboardMoneyPort } from './dashboard-money.port';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';

describe('DashboardInsightsCache', () => {
  it('returns cached value until TTL expires and recomputes after expiry', async () => {
    let clock = 1_000;
    const cache = new DashboardInsightsCache<number>({
      ttlMs: 30_000,
      now: () => clock,
    });
    const compute = jest
      .fn<Promise<number>, []>()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2);

    await expect(cache.getOrCompute('k', compute)).resolves.toBe(1);
    clock += 15_000;
    await expect(cache.getOrCompute('k', compute)).resolves.toBe(1);
    expect(compute).toHaveBeenCalledTimes(1);

    clock += 15_000;
    await expect(cache.getOrCompute('k', compute)).resolves.toBe(2);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('coalesces concurrent callers into a single in-flight computation', async () => {
    let resolveFlight!: (value: string) => void;
    const compute = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFlight = resolve;
        }),
    );
    const cache = new DashboardInsightsCache<string>({ ttlMs: 30_000 });

    const first = cache.getOrCompute('shared', compute);
    const second = cache.getOrCompute('shared', compute);
    expect(compute).toHaveBeenCalledTimes(1);

    resolveFlight('ok');
    await expect(Promise.all([first, second])).resolves.toEqual(['ok', 'ok']);
  });

  it('does not cache rejected computations and clears in-flight state', async () => {
    const compute = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new Error('db_down'))
      .mockResolvedValueOnce('recovered');
    const cache = new DashboardInsightsCache<string>({ ttlMs: 30_000 });

    await expect(cache.getOrCompute('k', compute)).rejects.toThrow('db_down');
    await expect(cache.getOrCompute('k', compute)).resolves.toBe('recovered');
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest key when maxEntries is exceeded', async () => {
    const cache = new DashboardInsightsCache<number>({
      ttlMs: 30_000,
      maxEntries: 2,
    });
    const compute = jest.fn(async (n: number) => n);

    await cache.getOrCompute('a', () => compute(1));
    await cache.getOrCompute('b', () => compute(2));
    await cache.getOrCompute('c', () => compute(3));

    // 'a' was evicted; 'b' and 'c' stay cached.
    await cache.getOrCompute('b', () => compute(20));
    await cache.getOrCompute('c', () => compute(30));
    expect(compute).toHaveBeenCalledTimes(3);

    await expect(cache.getOrCompute('a', () => compute(10))).resolves.toBe(10);
    expect(compute).toHaveBeenCalledTimes(4);
  });

  it('does not clobber a newer flight or cache stale data when clear() runs mid-flight', async () => {
    let resolveFirst!: (value: string) => void;
    let resolveSecond!: (value: string) => void;
    const cache = new DashboardInsightsCache<string>({ ttlMs: 30_000 });

    const first = cache.getOrCompute(
      'k',
      () =>
        new Promise<string>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    cache.clear();
    const second = cache.getOrCompute(
      'k',
      () =>
        new Promise<string>((resolve) => {
          resolveSecond = resolve;
        }),
    );

    resolveFirst('stale');
    await expect(first).resolves.toBe('stale');

    resolveSecond('fresh');
    await expect(second).resolves.toBe('fresh');

    const thirdCompute = jest.fn(async () => 'recomputed');
    await expect(cache.getOrCompute('k', thirdCompute)).resolves.toBe('fresh');
    expect(thirdCompute).not.toHaveBeenCalled();
  });

  it('disables caching when NODE_ENV is test', () => {
    expect(
      resolveDashboardCacheTtlMs(DASHBOARD_INSIGHTS_CACHE_TTL_MS, {
        NODE_ENV: 'test',
      }),
    ).toBe(0);
    expect(
      resolveDashboardCacheTtlMs(DASHBOARD_INSIGHTS_CACHE_TTL_MS, {
        NODE_ENV: 'production',
      }),
    ).toBe(DASHBOARD_INSIGHTS_CACHE_TTL_MS);
  });
});

describe('DashboardService insights and MyCashback caching', () => {
  function buildService() {
    const members: jest.Mocked<DashboardMembersPort> = {
      countMembers: jest.fn().mockResolvedValue(10),
      countMyCashbackAccounts: jest.fn().mockResolvedValue(1_410_613),
      countMembersForInsights: jest.fn().mockResolvedValue(10),
      countMyCashbackAccountsForInsights: jest
        .fn()
        .mockResolvedValue(1_410_613),
      countMembersJoinedBy: jest.fn().mockResolvedValue(8),
      countMyCashbackAccountsJoinedBy: jest.fn().mockResolvedValue(1_410_600),
      countMembersJoinedIn: jest.fn().mockResolvedValue(2),
      countMyCashbackAccountsJoinedIn: jest.fn().mockResolvedValue(13),
      countMembersWithNoJoinDate: jest.fn().mockResolvedValue(0),
      countMembersJoinedAfter: jest.fn().mockResolvedValue(0),
      memberMix: jest.fn().mockResolvedValue([{}]),
      countMembersJoinedInPeriodBefore: jest.fn().mockResolvedValue(1),
      growthActivity: jest.fn().mockResolvedValue({
        registeredMembers: 10,
        cohortMemberIds: [],
        activeMemberIds30d: {
          clicks: [],
          conversions: [],
          points: [],
          withdrawals: [],
        },
        shopperMemberIds30d: { clicks: [], conversions: [] },
        activeMemberIds7d: {
          clicks: [],
          conversions: [],
          points: [],
          withdrawals: [],
        },
      }),
    };
    const money: jest.Mocked<DashboardMoneyPort> = {
      conversionTotals: jest.fn().mockResolvedValue([{}]),
      conversionInsights: jest.fn().mockResolvedValue([{}]),
      withdrawalsByStatus: jest.fn().mockResolvedValue([]),
      walletFee: jest.fn().mockResolvedValue(undefined),
      currencyShare: jest.fn().mockResolvedValue([]),
      awaitingPayoutDetails: jest.fn().mockResolvedValue([]),
    };
    const engagement: jest.Mocked<DashboardEngagementPort> = {
      questCounts: jest.fn().mockResolvedValue([{}]),
      clickInsights: jest.fn().mockResolvedValue([{}]),
      catalogueHealth: jest.fn().mockResolvedValue([{}]),
      topFavourites: jest.fn().mockResolvedValue([]),
      rewardInsights: jest.fn().mockResolvedValue([{}]),
    };
    const cacheManager = {
      get: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockResolvedValue(undefined),
    };
    const service = new DashboardService(
      members,
      money,
      engagement,
      cacheManager as never,
    );
    return { service, members, money, engagement, cacheManager };
  }

  it('caches getInsights per (range, countrySet, share) and reuses MyCashback counts across markets', async () => {
    let clock = 1_700_000_000_000;
    const { service, members, money } = buildService();
    service.configureCachesForTest({
      insightsTtlMs: 30_000,
      myCashbackTtlMs: 600_000,
      now: () => clock,
    });

    await service.getInsights('30d', HQ_ACCESS);
    await service.getInsights('30d', HQ_ACCESS);
    expect(money.conversionInsights).toHaveBeenCalledTimes(1);
    expect(members.countMyCashbackAccountsForInsights).toHaveBeenCalledTimes(1);

    // Switching market misses insights cache, but still reuses MyCashback counts.
    await service.getInsights('30d', HQ_ACCESS, 'TH');
    expect(money.conversionInsights).toHaveBeenCalledTimes(2);
    expect(members.countMyCashbackAccountsForInsights).toHaveBeenCalledTimes(1);
    expect(members.countMyCashbackAccountsJoinedBy).toHaveBeenCalledTimes(1);
    expect(members.countMyCashbackAccountsJoinedIn).toHaveBeenCalledTimes(1);

    // include=share has its own cache key so base requests never serve shareless data for share=true.
    await service.getInsights('30d', HQ_ACCESS, undefined, { share: true });
    expect(money.conversionInsights).toHaveBeenCalledTimes(3);

    // After insights TTL expires (but before MyCashback TTL), insights recomputes without rescanning MyCashback.
    clock += 31_000;
    await service.getInsights('30d', HQ_ACCESS);
    expect(money.conversionInsights).toHaveBeenCalledTimes(4);
    expect(members.countMyCashbackAccountsForInsights).toHaveBeenCalledTimes(1);
  });

  it('enforces market scope 403 before touching any cached HQ snapshot', async () => {
    const { service, money } = buildService();
    service.configureCachesForTest({ insightsTtlMs: 30_000 });

    await service.getInsights('30d', HQ_ACCESS);
    expect(money.conversionInsights).toHaveBeenCalledTimes(1);

    const thOnlyAccess: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    await expect(
      service.getInsights('30d', thOnlyAccess, 'VN'),
    ).rejects.toThrow(ForbiddenException);
    expect(money.conversionInsights).toHaveBeenCalledTimes(1);
  });
});
