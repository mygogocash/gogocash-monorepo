import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  ClickInsights,
  DashboardEngagementPort,
  RewardInsights,
} from './dashboard-engagement.port';
import type { DashboardMembersPort } from './dashboard-members.port';
import type { DashboardMoneyPort } from './dashboard-money.port';
import { dashboardRange } from './dashboard-range';
import { DashboardService } from './dashboard.service';

/**
 * #6402 Part 11b: `DashboardService` on a stub `DashboardEngagementPort`, in
 * CI. The catalogue and engagement reads keep their places in the insights
 * list, so a read that cannot even be built stops the list where main's array
 * stopped (nothing after it is built); each read gets `now` and the window
 * asked for (never the period before); a read that fails rejects the request,
 * as main's did (none of the five had a catch); and the answers land in the
 * fields main filled.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const CLICKS: ClickInsights = {
  timeSeries: [{ _id: '2026-11-14', clicks: 2 }],
  summary: [{ clicks: 2, uniqueUsers: 1, latestClickAt: NOW }],
  topOffers: [
    {
      _id: { source: 'optimise', offerId: 301, merchantId: 3 },
      clicks: 2,
      offerName: 'Display 301',
    },
  ],
};

const REWARDS: RewardInsights = {
  summary: [{ events: 3, pointsIssued: 12.75, uniqueEarners: 2 }],
  byCategory: [{ _id: 'purchase', events: 3, pointsIssued: 12.75 }],
  revoked: [{ _id: null, events: 1, points: 2.5 }],
};

type EngagementMethod = keyof DashboardEngagementPort;

function stubEngagement() {
  const engagement = {
    questCounts: jest.fn(() =>
      Promise.resolve([
        {
          total: [{ n: 4 }],
          live: [{ n: 1 }],
          scheduled: [{ n: 1 }],
          ended: [],
          overlapping: [{ n: 2 }],
        },
      ]),
    ),
    clickInsights: jest.fn(() => Promise.resolve([CLICKS])),
    catalogueHealth: jest.fn(() =>
      Promise.resolve([
        {
          health: [
            {
              _id: null,
              total: 3,
              live: 2,
              disabled: 1,
              missingBanner: 1,
              missingTrackingLink: 0,
              missingCommission: 1,
              mintableOffers: 2,
              missingMerchantDomains: 1,
            },
          ],
          sources: [{ _id: 'involve', total: 3, live: 2 }],
          categories: [{ _id: 'Food', total: 3, live: 2 }],
          media: [{ logo: 'https://img.example.invalid/l1.png' }, {}],
        },
      ]),
    ),
    topFavourites: jest.fn(() =>
      Promise.resolve([
        {
          offerId: 'd11b30000000000000000001',
          favorites: 2,
          offerName: 'Display 1',
        },
        { offerId: null, favorites: 1, offerName: 'Unknown offer' },
      ]),
    ),
    rewardInsights: jest.fn(() => Promise.resolve([REWARDS])),
  };
  return engagement as typeof engagement & Record<EngagementMethod, jest.Mock>;
}

function serviceOn(engagement: ReturnType<typeof stubEngagement>) {
  const answer = (value: unknown) => jest.fn(() => Promise.resolve(value));
  const members = {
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
  const money = {
    walletFee: jest.fn(() => Promise.resolve(null)),
    conversionInsights: answer([
      {
        currentTotals: [],
        priorTotals: [],
        byStatus: [],
        currencyBreakdown: [],
        priorCurrencyBreakdown: [],
        topOfferCurrencies: [],
        networkCurrencies: [],
        dataQuality: [],
        topOffers: [],
        networkBreakdown: [],
        timeSeries: [],
      },
    ]),
    withdrawalsByStatus: answer([]),
    awaitingPayoutDetails: answer([]),
    currencyShare: answer([]),
  };
  // The growth block is cached, so its reads stay out of these tests.
  const cache = {
    get: jest.fn(() => Promise.resolve({ cached: 'growth block' })),
    set: jest.fn(() => Promise.resolve(undefined)),
  };
  const service = new DashboardService(
    members as unknown as DashboardMembersPort,
    money as unknown as DashboardMoneyPort,
    engagement as unknown as DashboardEngagementPort,
    cache as never,
  );
  return { service, members, money };
}

/** Makes one read throw at once, as an aggregate that cannot be built. */
function cannotBuild(
  engagement: ReturnType<typeof stubEngagement>,
  method: EngagementMethod,
) {
  const error = new Error(`${method} cannot be built`);
  engagement[method].mockImplementation(() => {
    throw error;
  });
  return error;
}

/** The five reads in the order the insights list holds them. */
const IN_ORDER: EngagementMethod[] = [
  'questCounts',
  'clickInsights',
  'catalogueHealth',
  'topFavourites',
  'rewardInsights',
];

describe('DashboardService on DashboardEngagementPort (#6402 Part 11b)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives each read now and the window asked for, never the period before', async () => {
    const engagement = stubEngagement();
    const { service } = serviceOn(engagement);
    const range = 'custom:2026-11-01:2026-11-05';
    const window = dashboardRange(range, NOW);
    expect(window.current.to).not.toEqual(NOW);
    await service.getInsights(range, TH);
    expect(engagement.questCounts.mock.calls).toEqual([[NOW, window.current]]);
    expect(engagement.clickInsights.mock.calls).toEqual([[window.current]]);
    expect(engagement.catalogueHealth.mock.calls).toEqual([[]]);
    expect(engagement.topFavourites.mock.calls).toEqual([[window.current]]);
    expect(engagement.rewardInsights.mock.calls).toEqual([[window.current]]);
  });

  it.each(IN_ORDER.map((method, at) => [method, at] as const))(
    'rejects when %s cannot be built, after the reads before it and before the reads after it',
    async (method, at) => {
      const engagement = stubEngagement();
      const error = cannotBuild(engagement, method);
      const { service, members, money } = serviceOn(engagement);
      await expect(service.getInsights('30d', HQ_ACCESS)).rejects.toBe(error);
      for (const before of IN_ORDER.slice(0, at)) {
        expect([before, engagement[before].mock.calls.length]).toEqual([
          before,
          1,
        ]);
      }
      for (const after of IN_ORDER.slice(at + 1)) {
        expect(engagement[after]).not.toHaveBeenCalled();
      }
      // The money reads before the five are built; the reads after are not.
      expect(money.withdrawalsByStatus).toHaveBeenCalledTimes(1);
      expect(members.countMembersJoinedInPeriodBefore).not.toHaveBeenCalled();
      expect(money.awaitingPayoutDetails).not.toHaveBeenCalled();
    },
  );

  it.each(IN_ORDER)('rejects when %s fails', async (method) => {
    const engagement = stubEngagement();
    engagement[method].mockImplementation(() =>
      Promise.reject(new Error('mongo down')),
    );
    const { service } = serviceOn(engagement);
    await expect(service.getInsights('30d', HQ_ACCESS)).rejects.toThrow(
      'mongo down',
    );
  });

  it('answers the five reads where main answered them', async () => {
    const engagement = stubEngagement();
    const { service } = serviceOn(engagement);
    const answer = await service.getInsights('30d', HQ_ACCESS);
    expect(answer.quests).toMatchObject({
      totalQuests: 4,
      liveNow: 1,
      scheduled: 1,
      ended: 0,
      overlappingSelectedRange: 2,
    });
    expect(answer.intent).toEqual({
      clicks: 2,
      uniqueClickers: 1,
      latestClickAt: NOW.toISOString(),
      topClickedOffers: [
        {
          offerId: 301,
          merchantId: 3,
          networkId: 'optimise',
          offerName: 'Display 301',
          clicks: 2,
        },
      ],
      topFavoritedOffers: [
        {
          offerId: 'd11b30000000000000000001',
          offerName: 'Display 1',
          favorites: 2,
        },
        { offerId: '', offerName: 'Unknown offer', favorites: 1 },
      ],
    });
    expect(answer.catalogHealth).toEqual({
      totalOffers: 3,
      liveOffers: 2,
      disabledOffers: 1,
      missingLogo: 1,
      missingBanner: 1,
      missingTrackingLink: 0,
      missingCommission: 1,
      mintableOffers: 2,
      missingMerchantDomains: 1,
      sources: [{ source: 'involve', total: 3, live: 2 }],
      categories: [{ category: 'Food', total: 3, live: 2 }],
    });
    expect(answer.rewards).toEqual({
      events: 3,
      pointsIssued: 12.75,
      uniqueEarners: 2,
      revokedEvents: 1,
      pointsRevoked: 2.5,
      byCategory: [{ category: 'purchase', events: 3, pointsIssued: 12.75 }],
    });
    expect(answer.statistics.day.series[0]).toEqual({
      name: 'Clicks',
      data: [2],
    });
  });
});
