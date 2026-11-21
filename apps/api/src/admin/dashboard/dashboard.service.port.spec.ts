import { Logger } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  DashboardGrowthActivity,
  DashboardMembersPort,
} from './dashboard-members.port';
import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import { MongoDashboardMoneyAdapter } from './dashboard-money.mongo.adapter';
import { dashboardRange } from './dashboard-range';
import { DashboardService } from './dashboard.service';
import { growthTruthWindows } from './growth-truth';

/**
 * #6402 Part 10: `DashboardService` on a stub `DashboardMembersPort`, in CI.
 * The member reads keep their places in the service's lists, so a read that
 * cannot even be built stops the list where main's array stopped (nothing
 * after it is built); the growth block's catch keeps its answer and its
 * warning; and each read gets its own window, date and markets.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const GROWTH: DashboardGrowthActivity = {
  registeredMembers: 3,
  cohortMemberIds: [],
  activeMemberIds30d: [['a'], [], [], []],
  shopperMemberIds30d: [['a'], []],
  activeMemberIds7d: [[], [], [], []],
};

/** The list reads of `getInsights`, in the order the service builds them. */
const INSIGHTS_LIST = [
  'countMembersForInsights',
  'countMyCashbackAccountsForInsights',
  'countMembersJoinedBy',
  'countMyCashbackAccountsJoinedBy',
  'countMembersJoinedIn',
  'countMyCashbackAccountsJoinedIn',
  'countMembersWithNoJoinDate',
  'countMembersJoinedAfter',
  'memberMix',
] as const;

type PortMethod = keyof DashboardMembersPort;

function stubPort() {
  const port = {
    countMembers: jest.fn(() => Promise.resolve(1)),
    countMyCashbackAccounts: jest.fn(() => Promise.resolve(2)),
    countMembersForInsights: jest.fn(() => Promise.resolve(3)),
    countMyCashbackAccountsForInsights: jest.fn(() => Promise.resolve(4)),
    countMembersJoinedBy: jest.fn(() => Promise.resolve(5)),
    countMyCashbackAccountsJoinedBy: jest.fn(() => Promise.resolve(6)),
    countMembersJoinedIn: jest.fn(() => Promise.resolve(7)),
    countMyCashbackAccountsJoinedIn: jest.fn(() => Promise.resolve(8)),
    countMembersWithNoJoinDate: jest.fn(() => Promise.resolve(0)),
    countMembersJoinedAfter: jest.fn(() => Promise.resolve(0)),
    memberMix: jest.fn(() =>
      Promise.resolve([{ timeSeries: [], providers: [], countries: [] }]),
    ),
    countMembersJoinedInPeriodBefore: jest.fn(() => Promise.resolve(9)),
    growthActivity: jest.fn(() => Promise.resolve(GROWTH)),
  };
  return port as typeof port & Record<PortMethod, jest.Mock>;
}

function serviceOn(port: ReturnType<typeof stubPort>, cached?: unknown) {
  const models = {
    conversion: { aggregate: jest.fn(() => Promise.resolve([{}])) },
    withdraw: { aggregate: jest.fn(() => Promise.resolve([])) },
    quest: { aggregate: jest.fn(() => Promise.resolve([{}])) },
    deeplink: { aggregate: jest.fn(() => Promise.resolve([{}])) },
    offer: { aggregate: jest.fn(() => Promise.resolve([{}])) },
    favoriteOffer: { aggregate: jest.fn(() => Promise.resolve([])) },
    point: { aggregate: jest.fn(() => Promise.resolve([{}])) },
  };
  const cache = {
    get: jest.fn(() => Promise.resolve(cached)),
    set: jest.fn(() => Promise.resolve(undefined)),
  };
  const service = new DashboardService(
    port as unknown as DashboardMembersPort,
    new MongoDashboardMoneyAdapter(
      models.conversion as never,
      models.withdraw as never,
    ),
    new MongoDashboardEngagementAdapter(
      models.quest as never,
      models.deeplink as never,
      models.offer as never,
      models.favoriteOffer as never,
      models.point as never,
    ),
    cache as never,
  );
  return { service, models, cache };
}

/** Makes one port read throw at once, as a query that cannot be built. */
function cannotBuild(port: ReturnType<typeof stubPort>, method: PortMethod) {
  const error = new Error(`${method} cannot be built`);
  port[method].mockImplementation(() => {
    throw error;
  });
  return error;
}

describe('DashboardService on DashboardMembersPort (#6402 Part 10)', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(NOW);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    jest.useRealTimers();
  });

  describe('getStats', () => {
    it('counts the admin markets members and every MyCashback account', async () => {
      const port = stubPort();
      const { service } = serviceOn(port);
      await expect(service.getStats(TH)).resolves.toEqual({
        gogocashUsers: 1,
        mycashbackUsers: 2,
      });
      expect(port.countMembers.mock.calls).toEqual([[['TH']]]);
      expect(port.countMyCashbackAccounts.mock.calls).toEqual([[]]);
    });

    it('rejects when the member count cannot be built, and builds no account count', async () => {
      const port = stubPort();
      const error = cannotBuild(port, 'countMembers');
      const { service } = serviceOn(port);
      await expect(service.getStats(HQ_ACCESS)).rejects.toBe(error);
      expect(port.countMyCashbackAccounts).not.toHaveBeenCalled();
    });

    it('rejects when the account count cannot be built', async () => {
      const port = stubPort();
      const error = cannotBuild(port, 'countMyCashbackAccounts');
      const { service } = serviceOn(port);
      await expect(service.getStats(HQ_ACCESS)).rejects.toBe(error);
    });
  });

  describe('getInsights', () => {
    it('gives each member read its window, date and markets', async () => {
      const port = stubPort();
      const { service } = serviceOn(port);
      const window = dashboardRange('30d', NOW);
      await service.getInsights('30d', TH);
      const prior = window.prior!;
      expect(
        Object.fromEntries(
          INSIGHTS_LIST.map((method) => [method, port[method].mock.calls]),
        ),
      ).toEqual({
        countMembersForInsights: [[['TH']]],
        countMyCashbackAccountsForInsights: [[]],
        countMembersJoinedBy: [[prior.to, ['TH']]],
        countMyCashbackAccountsJoinedBy: [[prior.to]],
        countMembersJoinedIn: [[window.current, ['TH']]],
        countMyCashbackAccountsJoinedIn: [[window.current]],
        countMembersWithNoJoinDate: [[['TH']]],
        countMembersJoinedAfter: [[NOW, ['TH']]],
        memberMix: [[window.current, ['TH']]],
      });
      expect(port.countMembersJoinedInPeriodBefore.mock.calls).toEqual([
        [prior, ['TH']],
      ]);
      expect(port.growthActivity.mock.calls).toEqual([
        [growthTruthWindows(NOW)],
      ]);
    });

    it('counts join dates to come from now, not from the end of a custom window', async () => {
      const port = stubPort();
      const { service } = serviceOn(port);
      const range = 'custom:2026-11-01:2026-11-05';
      const window = dashboardRange(range, NOW);
      expect(window.current.to).not.toEqual(NOW);
      await service.getInsights(range, HQ_ACCESS);
      expect(port.countMembersJoinedAfter.mock.calls).toEqual([[NOW, 'all']]);
      expect(port.countMembersJoinedIn.mock.calls).toEqual([
        [window.current, 'all'],
      ]);
      expect(port.memberMix.mock.calls).toEqual([[window.current, 'all']]);
      expect(port.countMembersJoinedInPeriodBefore.mock.calls).toEqual([
        [window.prior, 'all'],
      ]);
    });

    it('reads the market asked for, and sends no period-before read for the All range', async () => {
      const port = stubPort();
      const { service } = serviceOn(port);
      await service.getInsights('all', HQ_ACCESS, 'vn');
      expect(port.countMembersForInsights.mock.calls).toEqual([[['VN']]]);
      expect(port.countMembersJoinedBy).not.toHaveBeenCalled();
      expect(port.countMyCashbackAccountsJoinedBy).not.toHaveBeenCalled();
      expect(port.countMembersJoinedInPeriodBefore).not.toHaveBeenCalled();
    });

    it('answers each count where main answered it', async () => {
      const port = stubPort();
      const { service } = serviceOn(port, { cached: 'growth block' });
      const answer = await service.getInsights('30d', HQ_ACCESS);
      expect(answer).toMatchObject({
        growth_truth: { cached: 'growth block' },
      });
      expect(JSON.stringify(answer)).toContain('"newGoGoCashUsers":7');
      expect(JSON.stringify(answer)).toContain('"newMyCashbackReach":8');
      expect(port.growthActivity).not.toHaveBeenCalled();
    });

    it.each(INSIGHTS_LIST.map((method, place) => [method, place] as const))(
      'rejects when %s cannot be built, and builds nothing after it',
      async (method, place) => {
        const port = stubPort();
        const error = cannotBuild(port, method);
        const { service, models } = serviceOn(port, { cached: true });
        await expect(service.getInsights('30d', HQ_ACCESS)).rejects.toBe(error);
        for (const later of INSIGHTS_LIST.slice(place + 1)) {
          expect([later, port[later].mock.calls.length]).toEqual([later, 0]);
        }
        expect(port.countMembersJoinedInPeriodBefore).not.toHaveBeenCalled();
        expect(models.conversion.aggregate).not.toHaveBeenCalled();
      },
    );

    it('rejects when the period-before count cannot be built, after the reads before it and before the share and bank-details reads', async () => {
      const port = stubPort();
      const error = cannotBuild(port, 'countMembersJoinedInPeriodBefore');
      const { service, models } = serviceOn(port, { cached: true });
      await expect(service.getInsights('30d', HQ_ACCESS)).rejects.toBe(error);
      expect(models.point.aggregate).toHaveBeenCalledTimes(1);
      // The withdrawal queue only: the bank-details read comes after.
      expect(models.withdraw.aggregate).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'rejects',
        (port: ReturnType<typeof stubPort>) =>
          port.growthActivity.mockImplementation(() =>
            Promise.reject(new Error('mongo down')),
          ),
      ],
      [
        'throws at once',
        (port: ReturnType<typeof stubPort>) =>
          port.growthActivity.mockImplementation(() => {
            throw new Error('mongo down');
          }),
      ],
    ])(
      'leaves the growth block out and warns when its read %s',
      async (_how, fail) => {
        const port = stubPort();
        fail(port);
        const { service, cache } = serviceOn(port);
        const answer = await service.getInsights('30d', HQ_ACCESS);
        expect(answer.growth_truth).toBeUndefined();
        expect(warn.mock.calls).toEqual([
          [
            'growth_truth computation failed; omitting block: Error: mongo down',
          ],
        ]);
        expect(cache.set).not.toHaveBeenCalled();
      },
    );

    it('builds the growth block from the port answer and caches it', async () => {
      const port = stubPort();
      const { service, cache } = serviceOn(port);
      const answer = await service.getInsights('30d', HQ_ACCESS);
      expect(answer.growth_truth).toMatchObject({
        registered_users: 3,
        mau: 1,
        monthly_shoppers: 1,
        d30_retention: { cohort_size: 0, retained: null },
      });
      expect(cache.set).toHaveBeenCalledTimes(1);
    });
  });
});
