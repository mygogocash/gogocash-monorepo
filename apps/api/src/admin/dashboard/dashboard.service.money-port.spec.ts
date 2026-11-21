import { Logger } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type { DashboardMembersPort } from './dashboard-members.port';
import type {
  ConversionInsights,
  DashboardMoneyPort,
} from './dashboard-money.port';
import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import { dashboardRange } from './dashboard-range';
import { DashboardService } from './dashboard.service';

/**
 * #6402 Part 11: `DashboardService` on a stub `DashboardMoneyPort`, in CI.
 * The money reads keep their places in the service's lists, so a read that
 * cannot even be built stops the list where main's array stopped (nothing
 * after it is built); each read gets its own window, date and markets; and
 * every catch around the Fee Structure, share and bank-details reads keeps
 * its answer and its one warning, whether the read rejects or throws at once.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const SHARE = { share: true } as const;

const FACETS: ConversionInsights = {
  currentTotals: [
    { _id: null, count: 1, totalPayout: 10, totalSaleAmount: 100 },
  ],
  priorTotals: [],
  byStatus: [{ _id: 'approved', count: 1 }],
  currencyBreakdown: [{ _id: 'THB', conversions: 1, gmv: 100, payout: 10 }],
  priorCurrencyBreakdown: [],
  topOfferCurrencies: [],
  networkCurrencies: [],
  dataQuality: [],
  topOffers: [],
  networkBreakdown: [],
  timeSeries: [],
};

type MoneyMethod = keyof DashboardMoneyPort;

function stubMoney() {
  const money = {
    walletFee: jest.fn(() => Promise.resolve({ system: 30, max_cap: 400 })),
    conversionTotals: jest.fn(() =>
      Promise.resolve([
        { _id: null, count: 3, totalPayout: 30.5, totalSaleAmount: 300 },
      ]),
    ),
    conversionInsights: jest.fn(() => Promise.resolve([FACETS])),
    withdrawalsByStatus: jest.fn(() =>
      Promise.resolve([
        {
          _id: 'pending',
          count: 2,
          totalAmount: 50,
          netAmount: 45,
          feeAmount: 5,
          oldestAt: NOW,
          newestAt: NOW,
          pendingUnder24h: 2,
          pending24To48h: 0,
          pendingOver48h: 0,
        },
      ]),
    ),
    awaitingPayoutDetails: jest.fn(() =>
      Promise.resolve([{ _id: 'THB', count: 2, minor: 123 }]),
    ),
    currencyShare: jest.fn(() =>
      Promise.resolve([
        {
          _id: { period: 'current', currency: 'THB' },
          commission: 1000,
          memberCashback: 700,
        },
      ]),
    ),
  };
  return money as typeof money & Record<MoneyMethod, jest.Mock>;
}

function stubMembers() {
  const answer = (value: unknown) => jest.fn(() => Promise.resolve(value));
  return {
    countMembers: answer(1),
    countMyCashbackAccounts: answer(2),
    countMembersForInsights: answer(3),
    countMyCashbackAccountsForInsights: answer(4),
    countMembersJoinedBy: answer(5),
    countMyCashbackAccountsJoinedBy: answer(6),
    countMembersJoinedIn: answer(7),
    countMyCashbackAccountsJoinedIn: answer(8),
    countMembersWithNoJoinDate: answer(0),
    countMembersJoinedAfter: answer(0),
    memberMix: answer([{ timeSeries: [], providers: [], countries: [] }]),
    countMembersJoinedInPeriodBefore: answer(9),
    growthActivity: jest.fn(() => Promise.reject(new Error('not read'))),
  };
}

function serviceOn(money: ReturnType<typeof stubMoney>) {
  const members = stubMembers();
  const models = {
    quest: { aggregate: jest.fn(() => Promise.resolve([{}])) },
    deeplink: { aggregate: jest.fn(() => Promise.resolve([{}])) },
    offer: { aggregate: jest.fn(() => Promise.resolve([{}])) },
    favoriteOffer: { aggregate: jest.fn(() => Promise.resolve([])) },
    point: { aggregate: jest.fn(() => Promise.resolve([{}])) },
  };
  // The growth block is cached, so its reads stay out of these tests.
  const cache = {
    get: jest.fn(() => Promise.resolve({ cached: 'growth block' })),
    set: jest.fn(() => Promise.resolve(undefined)),
  };
  const service = new DashboardService(
    members as unknown as DashboardMembersPort,
    money as unknown as DashboardMoneyPort,
    new MongoDashboardEngagementAdapter(
      models.quest as never,
      models.deeplink as never,
      models.offer as never,
      models.favoriteOffer as never,
      models.point as never,
    ),
    cache as never,
  );
  return { service, members, models };
}

/** Makes one money read throw at once, as an aggregate that cannot be built. */
function cannotBuild(money: ReturnType<typeof stubMoney>, method: MoneyMethod) {
  const error = new Error(`${method} cannot be built`);
  money[method].mockImplementation(() => {
    throw error;
  });
  return error;
}

/** Makes one money read fail as a store does: rejected, or thrown at once. */
const failing = {
  rejects: (money: ReturnType<typeof stubMoney>, method: MoneyMethod) =>
    money[method].mockImplementation(() =>
      Promise.reject(new Error('mongo down')),
    ),
  'throws at once': (
    money: ReturnType<typeof stubMoney>,
    method: MoneyMethod,
  ) =>
    money[method].mockImplementation(() => {
      throw new Error('mongo down');
    }),
};
const HOW = Object.keys(failing) as Array<keyof typeof failing>;

describe('DashboardService on DashboardMoneyPort (#6402 Part 11)', () => {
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

  describe('getSummary', () => {
    it('reads the totals and the withdrawals of the admin markets at now, and answers them', async () => {
      const money = stubMoney();
      const { service } = serviceOn(money);
      const answer = await service.getSummary(TH);
      expect(money.conversionTotals.mock.calls).toEqual([[['TH']]]);
      expect(money.withdrawalsByStatus.mock.calls).toEqual([[NOW, ['TH']]]);
      expect(answer).toMatchObject({
        currency: 'THB',
        conversionCount: 3,
        conversionTotalPayout: 30.5,
        conversionTotalSaleAmount: 300,
        withdrawByStatus: { pending: { count: 2, total: 50 } },
      });
    });

    it('rejects when the totals cannot be built, and builds no withdrawal read', async () => {
      const money = stubMoney();
      const error = cannotBuild(money, 'conversionTotals');
      const { service } = serviceOn(money);
      await expect(service.getSummary(HQ_ACCESS)).rejects.toBe(error);
      expect(money.withdrawalsByStatus).not.toHaveBeenCalled();
    });

    it.each(['conversionTotals', 'withdrawalsByStatus'] as const)(
      'rejects when %s fails',
      async (method) => {
        const money = stubMoney();
        failing.rejects(money, method);
        const { service } = serviceOn(money);
        await expect(service.getSummary(HQ_ACCESS)).rejects.toThrow(
          'mongo down',
        );
      },
    );
  });

  describe('getInsights', () => {
    it('gives each money read its window, date and markets', async () => {
      const money = stubMoney();
      const { service } = serviceOn(money);
      const range = 'custom:2026-11-01:2026-11-05';
      const window = dashboardRange(range, NOW);
      expect(window.current.to).not.toEqual(NOW);
      await service.getInsights(range, TH, undefined, SHARE);
      expect(money.conversionInsights.mock.calls).toEqual([[window, ['TH']]]);
      expect(money.withdrawalsByStatus.mock.calls).toEqual([[NOW, ['TH']]]);
      expect(money.awaitingPayoutDetails.mock.calls).toEqual([[['TH']]]);
      expect(money.walletFee.mock.calls).toEqual([[]]);
      expect(money.currencyShare.mock.calls).toEqual([
        [window, ['TH'], { system: 30, max_cap: 400 }],
      ]);
    });

    it('reads the market asked for', async () => {
      const money = stubMoney();
      const { service } = serviceOn(money);
      await service.getInsights('all', HQ_ACCESS, 'vn');
      expect(money.conversionInsights.mock.calls[0][1]).toEqual(['VN']);
      expect(money.withdrawalsByStatus.mock.calls[0][1]).toEqual(['VN']);
      expect(money.awaitingPayoutDetails.mock.calls).toEqual([[['VN']]]);
    });

    it('rejects when the conversion facets cannot be built, and builds nothing after them', async () => {
      const money = stubMoney();
      const error = cannotBuild(money, 'conversionInsights');
      const { service, members, models } = serviceOn(money);
      await expect(
        service.getInsights('30d', HQ_ACCESS, undefined, SHARE),
      ).rejects.toBe(error);
      expect(members.memberMix).toHaveBeenCalledTimes(1);
      expect(money.withdrawalsByStatus).not.toHaveBeenCalled();
      for (const model of Object.values(models)) {
        expect(model.aggregate).not.toHaveBeenCalled();
      }
      expect(members.countMembersJoinedInPeriodBefore).not.toHaveBeenCalled();
      expect(money.walletFee).not.toHaveBeenCalled();
      expect(money.awaitingPayoutDetails).not.toHaveBeenCalled();
    });

    it('rejects when the withdrawal read cannot be built, after the facets and before the catalogue reads', async () => {
      const money = stubMoney();
      const error = cannotBuild(money, 'withdrawalsByStatus');
      const { service, models } = serviceOn(money);
      await expect(service.getInsights('30d', HQ_ACCESS)).rejects.toBe(error);
      expect(money.conversionInsights).toHaveBeenCalledTimes(1);
      expect(models.quest.aggregate).not.toHaveBeenCalled();
      expect(money.awaitingPayoutDetails).not.toHaveBeenCalled();
    });

    it.each(['conversionInsights', 'withdrawalsByStatus'] as const)(
      'rejects when %s fails',
      async (method) => {
        const money = stubMoney();
        failing.rejects(money, method);
        const { service } = serviceOn(money);
        await expect(service.getInsights('30d', HQ_ACCESS)).rejects.toThrow(
          'mongo down',
        );
      },
    );

    it('answers the money rows where main answered them', async () => {
      const money = stubMoney();
      const { service } = serviceOn(money);
      const answer = await service.getInsights('30d', HQ_ACCESS);
      expect(answer.currencyBreakdown).toEqual([
        { currency: 'THB', conversions: 1, gmv: 100, payout: 10 },
      ]);
      expect(answer.withdrawQueue).toMatchObject({
        pendingAgeBuckets: { under24h: 2, from24To48h: 0, over48h: 0 },
        pendingGross: 50,
        pendingNet: 45,
      });
      expect(answer.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'THB', count: 2, total: 1.23 },
      ]);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('the bank-details money', () => {
    it.each(HOW)(
      'is left out with one warning when its read %s, and the rest answers',
      async (how) => {
        const money = stubMoney();
        failing[how](money, 'awaitingPayoutDetails');
        const { service } = serviceOn(money);
        const answer = await service.getInsights('30d', HQ_ACCESS);
        expect(answer.awaitingPayoutDetailsByCurrency).toBeNull();
        expect(answer.currencyBreakdown).toHaveLength(1);
        expect(warn.mock.calls).toEqual([
          ['Bank-details money left out: its read failed (Error)'],
        ]);
      },
    );

    it("names the store's code when its read hits the time limit", async () => {
      const money = stubMoney();
      money.awaitingPayoutDetails.mockImplementation(() =>
        Promise.reject(
          Object.assign(new Error('operation exceeded time limit'), {
            codeName: 'MaxTimeMSExpired',
          }),
        ),
      );
      const { service } = serviceOn(money);
      const answer = await service.getInsights('30d', HQ_ACCESS);
      expect(answer.awaitingPayoutDetailsByCurrency).toBeNull();
      expect(warn.mock.calls).toEqual([
        [
          'Bank-details money left out: its read failed (Error MaxTimeMSExpired)',
        ],
      ]);
    });

    it('is left out with one warning when its read answers rows that are not whole', async () => {
      const money = stubMoney();
      money.awaitingPayoutDetails.mockImplementation(() =>
        Promise.resolve([{ _id: 'THB', count: 1.5, minor: 100 }]),
      );
      const { service } = serviceOn(money);
      const answer = await service.getInsights('30d', HQ_ACCESS);
      expect(answer.awaitingPayoutDetailsByCurrency).toBeNull();
      expect(warn.mock.calls).toEqual([
        [
          'Bank-details money left out: its read answered rows that are not whole requests and satang',
        ],
      ]);
    });
  });

  describe("GoGoCash's share", () => {
    it('reads neither the Fee Structure nor the share unless asked', async () => {
      const money = stubMoney();
      const { service } = serviceOn(money);
      const answer = await service.getInsights('30d', HQ_ACCESS);
      expect(money.walletFee).not.toHaveBeenCalled();
      expect(money.currencyShare).not.toHaveBeenCalled();
      expect(answer.currencyBreakdown[0]).not.toHaveProperty('gogocashShare');
    });

    it('rides on each line when the Fee Structure and the share are read', async () => {
      const money = stubMoney();
      const { service } = serviceOn(money);
      const answer = await service.getInsights(
        '30d',
        HQ_ACCESS,
        undefined,
        SHARE,
      );
      expect(answer.currencyBreakdown).toEqual([
        {
          currency: 'THB',
          conversions: 1,
          gmv: 100,
          payout: 10,
          memberCashback: 7,
          gogocashShare: 3,
        },
      ]);
      expect(warn).not.toHaveBeenCalled();
    });

    it.each(HOW)(
      'is left out with one warning when the Fee Structure read %s, and no share read is sent',
      async (how) => {
        const money = stubMoney();
        failing[how](money, 'walletFee');
        const { service } = serviceOn(money);
        const answer = await service.getInsights(
          '30d',
          HQ_ACCESS,
          undefined,
          SHARE,
        );
        expect(answer.currencyBreakdown[0]).not.toHaveProperty('gogocashShare');
        expect(money.currencyShare).not.toHaveBeenCalled();
        expect(warn.mock.calls).toEqual([
          ["GoGoCash's share left out: the Fee Structure read failed (Error)"],
        ]);
      },
    );

    it('is left out with no warning and no share read when the store keeps no Fee Structure', async () => {
      const money = stubMoney();
      money.walletFee.mockImplementation(() => Promise.resolve(undefined));
      const { service } = serviceOn(money);
      const answer = await service.getInsights(
        '30d',
        HQ_ACCESS,
        undefined,
        SHARE,
      );
      expect(answer.currencyBreakdown[0]).not.toHaveProperty('gogocashShare');
      expect(money.currencyShare).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      [
        'none is stored',
        null,
        "GoGoCash's share left out: there is no Fee Structure",
      ],
      [
        'its fee is not a number',
        { system: null, max_cap: 400 },
        "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap",
      ],
      [
        'its fee is not finite',
        { system: Infinity, max_cap: 400 },
        "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap",
      ],
    ])(
      'is left out with one warning when %s, and no share read is sent',
      async (_name, stored, message) => {
        const money = stubMoney();
        money.walletFee.mockImplementation(() => Promise.resolve(stored));
        const { service } = serviceOn(money);
        await service.getInsights('30d', HQ_ACCESS, undefined, SHARE);
        expect(money.currencyShare).not.toHaveBeenCalled();
        expect(warn.mock.calls).toEqual([[message]]);
      },
    );

    it.each(HOW)(
      'is left out with one warning when the share read %s, and the rest answers',
      async (how) => {
        const money = stubMoney();
        failing[how](money, 'currencyShare');
        const { service } = serviceOn(money);
        const answer = await service.getInsights(
          '30d',
          HQ_ACCESS,
          undefined,
          SHARE,
        );
        expect(answer.currencyBreakdown).toEqual([
          { currency: 'THB', conversions: 1, gmv: 100, payout: 10 },
        ]);
        expect(warn.mock.calls).toEqual([
          ["GoGoCash's share left out: the share read failed (Error)"],
        ]);
      },
    );

    it("names the store's code when the share read hits its time limit", async () => {
      const money = stubMoney();
      money.currencyShare.mockImplementation(() =>
        Promise.reject(
          Object.assign(new Error('operation exceeded time limit'), {
            codeName: 'MaxTimeMSExpired',
          }),
        ),
      );
      const { service } = serviceOn(money);
      await service.getInsights('30d', HQ_ACCESS, undefined, SHARE);
      expect(warn.mock.calls).toEqual([
        [
          "GoGoCash's share left out: the share read failed (Error MaxTimeMSExpired)",
        ],
      ]);
    });

    it('is left out with one warning when the share read answers no list', async () => {
      const money = stubMoney();
      money.currencyShare.mockImplementation(() =>
        Promise.resolve('not a list' as never),
      );
      const { service } = serviceOn(money);
      const answer = await service.getInsights(
        '30d',
        HQ_ACCESS,
        undefined,
        SHARE,
      );
      expect(answer.currencyBreakdown[0]).not.toHaveProperty('gogocashShare');
      expect(warn.mock.calls).toEqual([
        ["GoGoCash's share left out: the share read answered no rows"],
      ]);
    });
  });
});
