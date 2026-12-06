import { performance } from 'node:perf_hooks';
import { Types } from 'mongoose';

import { configureFxRatePersistence } from 'src/fx/fx-rate-persistence';
import {
  resetFxRatesCacheForTests,
  settleFxRefreshesForTests,
} from 'src/utils/helper';

import { BALANCE_READ_FX, WithdrawService } from './withdraw.service';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

/**
 * #3928 — the wallet balance must not wait on the exchange-rate site.
 *
 * `POST /withdraw/check` (wallet screen, home balance pill, iOS widget) had a
 * p99 of 10-20 s on production. Its conversions ran in sequential groups, each
 * group asked the free site again for a pair the previous group had just
 * failed to refresh, and the MyCashback balance kept a second, separate table.
 * A slow site therefore cost one full wait per group.
 *
 * These tests drive the three balance reads against a stubbed upstream that
 * answers (or fails) after UPSTREAM_DELAY_MS, and time them. They also pin the
 * exact amounts: the rates are fixed here, so any change in how the code
 * reaches a rate must leave every figure byte-identical.
 */

const UPSTREAM_DELAY_MS = 400;
const ELEVEN_MINUTES_MS = 11 * 60 * 1000;

/** One table per base, as `api.exchangerate-api.com/v4/latest/<base>` returns it. */
const TABLES: Record<string, Record<string, number>> = {
  THB: { THB: 1, USD: 0.02791, MYR: 0.1293, CNY: 0.19879 },
  USD: { USD: 1, THB: 35.837, MYR: 4.6215, CNY: 7.1245 },
  MYR: { MYR: 1, USD: 0.21649, THB: 7.7591, CNY: 1.5413 },
  CNY: { CNY: 1, USD: 0.14036, THB: 5.0302, MYR: 0.6488 },
};

/** The same tables after the site's next daily publication. */
const NEXT_TABLES: Record<string, Record<string, number>> = Object.fromEntries(
  Object.entries(TABLES).map(([base, rates]) => [
    base,
    Object.fromEntries(
      Object.entries(rates).map(([code, rate]) => [
        code,
        code === base ? 1 : rate * 1.01,
      ]),
    ),
  ]),
);

const FEE = {
  system: 10,
  max_cap: 1000,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
  minimum_withdraw_thb: 100,
  minimum_withdraw_usd: 5,
};

// Payouts sit well under max_cap so the cap cutoff (MAX_CAP_ENFORCE_FROM)
// cannot change the figures between environments.
const CONVERSIONS = [
  { currency: 'THB', payout: 1234.56, payoutNew: 1111.1, status: 'approved' },
  { currency: 'THB', payout: 78.9, payoutNew: 71.01, status: 'pending' },
  { currency: 'USD', payout: 12.34, payoutNew: 11.11, status: 'approved' },
  { currency: 'MYR', payout: 45.67, payoutNew: 41.1, status: 'approved' },
].map((row, index) => ({
  _id: new Types.ObjectId(),
  conversion_id: 9000 + index,
  currency: row.currency,
  payout: row.payout,
  payoutNew: row.payoutNew,
  conversion_status: row.status,
  offer_name: 'Shop',
  max_cap: 1000,
  datetime_conversion: new Date('2026-09-01T00:00:00Z'),
  createdAt: new Date('2026-09-01T00:00:00Z'),
}));

const GGC_WITHDRAWALS = [
  { status: 'paid', currency: 'THB', amount_total: 300.25, amount_net: 280.25 },
  { status: 'pending', currency: 'USDT', amount_total: 4.5, amount_net: 3.5 },
  { status: 'paid', currency: 'CNY', amount_total: 10.1, amount_net: 9.9 },
];

const WALLET_ADJUSTMENTS = [
  { type: 'credit', amount: 25.5, currency: 'USD' },
  { type: 'debit', amount: 40.75, currency: 'THB' },
  { type: 'credit', amount: 3.3, currency: 'MYR' },
];

const MCB_ACCOUNT_ID = new Types.ObjectId();
const MCB_BALANCE = [
  { amount: 150.75, currency: 'THB' },
  { amount: 2.25, currency: 'USD' },
];
const MCB_WITHDRAWALS = [{ status: 'paid', currency: 'THB', amount_net: 20 }];

const USER_ID = new Types.ObjectId();

function buildService(): WithdrawService {
  const user = {
    _id: USER_ID,
    market: 'TH',
    mycashback_linked_ids: [MCB_ACCOUNT_ID],
  };
  const rows = (value: unknown[]) => {
    const lean = jest.fn().mockResolvedValue(value);
    return { lean, sort: jest.fn(() => ({ lean })) };
  };
  const userModel = { findOne: jest.fn().mockResolvedValue(user) };
  const feeRateModel = {
    findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(FEE) })),
  };
  // checkWithdraw aggregates without .exec(); listCheckWithdrawNew calls it.
  const conversionModel = {
    aggregate: jest.fn(() => {
      const result = Promise.resolve(CONVERSIONS.map((row) => ({ ...row })));
      return Object.assign(result, { exec: () => result });
    }),
  };
  // The MyCashback deduction query filters by account; the GoGoCash ledger
  // query does not.
  const withdrawModel = {
    find: jest.fn((filter: { mycashback_id?: unknown }) =>
      rows(
        Array.isArray(filter?.mycashback_id) || !filter?.mycashback_id
          ? GGC_WITHDRAWALS
          : MCB_WITHDRAWALS,
      ),
    ),
  };
  const withdrawMethodModel = { find: jest.fn(() => rows([])) };
  const userMyCashbackModel = {
    find: jest.fn(() => rows([{ _id: MCB_ACCOUNT_ID, balance: MCB_BALANCE }])),
    findById: jest.fn(() => rows([])),
  };
  const walletAdjustmentModel = {
    find: jest.fn(() => rows(WALLET_ADJUSTMENTS)),
  };
  const unused = {};
  return withStandInWithdrawReads(
    new WithdrawService(
      userModel as never,
      withdrawModel as never,
      feeRateModel as never,
      unused as never, // offer
      conversionModel as never,
      unused as never, // rewardList
      unused as never, // quest
      withdrawMethodModel as never,
      userMyCashbackModel as never,
      unused as never, // withdrawFeeCoupon
      unused as never, // withdrawFeeCouponRedemption
      unused as never, // gogopassBenefitRedemption
      unused as never, // membership
      walletAdjustmentModel as never,
      unused as never, // involveService
      unused as never, // pointService
      unused as never, // connection
      unused as never, // adminActivity
      unused as never, // notifications
      unused as never, // opsAlerts
      unused as never, // revenueCatOptions
      unused as never, // gogopassIndexReadiness
      unused as never, // marketAvailability
    ),
  );
}

/** The figures a member and an operator read. */
function checkFigures(
  result: Awaited<ReturnType<WithdrawService['checkWithdraw']>>,
) {
  return {
    totalPayoutTHB: result.totalPayoutTHB,
    totalPayoutUSD: result.totalPayoutUSD,
    walletAdjustmentTHB: result.walletAdjustmentTHB,
    walletAdjustmentUSD: result.walletAdjustmentUSD,
    netAmountTHB: result.netAmountTHB,
    netAmount: result.netAmount,
    availableWithdrawMCBTHB: result.availableWithdrawMCBTHB,
    availableWithdrawMCBUSD: result.availableWithdrawMCBUSD,
    mcb: myCashbackFigures(result.MCBCashback),
  };
}

function myCashbackFigures(
  result: Awaited<ReturnType<WithdrawService['checkWithdrawMyCashback']>>,
) {
  return {
    totalMyCashbackTHB: result.totalMyCashbackTHB,
    totalMyCashbackUSD: result.totalMyCashbackUSD,
    availableTHB: result.availableTHB,
    availableUSD: result.availableUSD,
    withdrawnTHB: result.withdrawnTHB,
    withdrawnUSD: result.withdrawnUSD,
    pendingTHB: result.pendingTHB,
    pendingUSD: result.pendingUSD,
  };
}

function listFigures(
  result: Awaited<ReturnType<WithdrawService['listCheckWithdrawNew']>>,
) {
  if (!('totalsByStatusAndCurrency' in result)) {
    throw new Error('expected a full withdraw summary');
  }
  return {
    totals: result.totalsByStatusAndCurrency.map((status) => ({
      status: status.status,
      totalUSD: status.totalUSD,
      totalTHB: status.totalTHB,
      currencyBreakdown: status.currencyBreakdown,
    })),
    withdrawSumThbApproved: result.withdrawSumThbApproved,
    withdrawSumUsdApproved: result.withdrawSumUsdApproved,
    withdrawSumThbPending: result.withdrawSumThbPending,
    withdrawSumUsdPending: result.withdrawSumUsdPending,
  };
}

// Pinned from the implementation before #3928 with the TABLES above. Any FX
// refactor must reproduce them exactly: same rates, same amounts.
const EXPECTED_MCB = {
  totalMyCashbackTHB: 231.38325,
  totalMyCashbackUSD: 6.4565463068895275,
  availableTHB: 211.38325,
  availableUSD: 5.898463878114797,
  withdrawnTHB: 20,
  withdrawnUSD: 0.55808242877473,
  pendingTHB: 0,
  pendingUSD: 0,
};
const EXPECTED_CHECK = {
  totalPayoutTHB: 2174.3150193,
  totalPayoutUSD: 60.675748569999996,
  walletAdjustmentTHB: 898.6985300000001,
  walletAdjustmentUSD: 25.0770845,
  netAmountTHB: 2174.3150193,
  netAmount: 60.675748569999996,
  availableWithdrawMCBTHB: 211.38325,
  availableWithdrawMCBUSD: 5.898463878114797,
  mcb: EXPECTED_MCB,
};
const EXPECTED_LIST = {
  totals: [
    {
      status: 'approved',
      totalUSD: 51.01854,
      totalTHB: 1828.14808,
      currencyBreakdown: [
        {
          currency: 'THB',
          amount: 1111.1,
          usdAmount: 31.010800999999997,
          thbAmount: 1111.1,
        },
        {
          currency: 'USD',
          amount: 11.11,
          usdAmount: 11.11,
          thbAmount: 398.14907,
        },
        {
          currency: 'MYR',
          amount: 41.1,
          usdAmount: 8.897739,
          thbAmount: 318.89901000000003,
        },
      ],
    },
    {
      status: 'pending',
      totalUSD: 1.9818891000000003,
      totalTHB: 71.01,
      currencyBreakdown: [
        {
          currency: 'THB',
          amount: 71.01,
          usdAmount: 1.9818891000000003,
          thbAmount: 71.01,
        },
      ],
    },
  ],
  withdrawSumThbApproved: { netAmount: 330.04898000000003, count: 2 },
  withdrawSumUsdApproved: { netAmount: 9.211341500000001, count: 2 },
  withdrawSumThbPending: { netAmount: 125.42950000000002, count: 1 },
  withdrawSumUsdPending: { netAmount: 3.5, count: 1 },
};

describe('wallet balance FX latency (#3928)', () => {
  const upstream = { delayMs: 0, fail: false, answers: 0, tables: TABLES };
  /** Each upstream request, and how many answers had arrived when it was sent. */
  let requests: Array<{ base: string; answersBefore: number }>;
  let nowSpy: jest.SpyInstance<number, []> | undefined;
  const timings: Array<{ scenario: string; ms: number }> = [];

  beforeEach(() => {
    resetFxRatesCacheForTests();
    configureFxRatePersistence(null);
    upstream.delayMs = 0;
    upstream.fail = false;
    upstream.answers = 0;
    upstream.tables = TABLES;
    requests = [];
    // The site never sees the abort signal here: a failure after the delay
    // stands in for a request that timed out.
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) => {
      const base = String(url).split('/').pop() ?? '';
      requests.push({ base, answersBefore: upstream.answers });
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          upstream.answers += 1;
          const rates = upstream.tables[base];
          if (upstream.fail || !rates) {
            reject(new Error('upstream timed out'));
            return;
          }
          resolve({ ok: true, json: async () => ({ rates }) });
        }, upstream.delayMs);
      });
    }) as never);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    // A stale read refreshes in the background; let it finish inside the test.
    await settleFxRefreshesForTests();
    nowSpy?.mockRestore();
    nowSpy = undefined;
    jest.restoreAllMocks();
    configureFxRatePersistence(null);
    resetFxRatesCacheForTests();
  });

  afterAll(() => {
    // `FX_TIMINGS=1 npx jest withdraw.balance-fx` prints the measured waits.
    if (process.env.FX_TIMINGS) {
      console.table(timings);
    }
  });

  async function timed<T>(scenario: string, run: () => Promise<T>) {
    const startedAt = performance.now();
    const answersBefore = upstream.answers;
    const result = await run();
    const ms = Math.round(performance.now() - startedAt);
    timings.push({ scenario, ms });
    // Upstream answers that arrived while the call ran: zero means it never
    // waited on the site, whatever the machine's load did to the clock.
    return { result, waitedFor: upstream.answers - answersBefore };
  }

  /** True when every request went out before the first answer: one round. */
  function sentInOneRound() {
    return requests.every((request) => request.answersBefore === 0);
  }

  /** Every table fetched once and healthy, then the clock moved past the TTL. */
  async function warmThenAge(service: WithdrawService) {
    await service.checkWithdraw(USER_ID.toString());
    await service.listCheckWithdrawNew(USER_ID.toString());
    const agedNow = Date.now() + ELEVEN_MINUTES_MS;
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(agedNow);
    requests = [];
    upstream.answers = 0;
  }

  describe('exact amounts', () => {
    it('checkWithdraw > given fixed rates > then every figure matches the pinned amounts', async () => {
      const result = await buildService().checkWithdraw(USER_ID.toString());

      expect(checkFigures(result)).toStrictEqual(EXPECTED_CHECK);
    });

    it('checkWithdrawMyCashback > given fixed rates > then every figure matches the pinned amounts', async () => {
      const result = await buildService().checkWithdrawMyCashback(
        USER_ID.toString(),
      );

      expect(myCashbackFigures(result)).toStrictEqual(EXPECTED_MCB);
    });

    it('listCheckWithdrawNew > given fixed rates > then every figure matches the pinned amounts', async () => {
      const result = await buildService().listCheckWithdrawNew(
        USER_ID.toString(),
      );

      expect(listFigures(result)).toStrictEqual(EXPECTED_LIST);
    });
  });

  describe('a cold process', () => {
    it('checkWithdraw > given a healthy but slow site > then it fetches each table once, all at the same time', async () => {
      upstream.delayMs = UPSTREAM_DELAY_MS;
      const service = buildService();

      const { result } = await timed('cold, slow site', () =>
        service.checkWithdraw(USER_ID.toString()),
      );

      expect(checkFigures(result)).toStrictEqual(EXPECTED_CHECK);
      expect(requests.map((request) => request.base).sort()).toEqual([
        'CNY',
        'MYR',
        'THB',
        'USD',
      ]);
      expect(sentInOneRound()).toBe(true);
    }, 15_000);

    it('checkWithdraw > given the site failing slowly and stored tables under a day old > then it waits once and prices from the stored tables', async () => {
      upstream.delayMs = UPSTREAM_DELAY_MS;
      upstream.fail = true;
      configureFxRatePersistence({
        loadLastGood: async (base) =>
          TABLES[base]
            ? {
                rates: TABLES[base],
                fetchedAt: new Date(Date.now() - 60 * 60 * 1000),
              }
            : null,
        saveLastGood: async () => undefined,
      });
      const service = buildService();

      const { result } = await timed('cold, failing site', () =>
        service.checkWithdraw(USER_ID.toString()),
      );

      expect(checkFigures(result)).toStrictEqual(EXPECTED_CHECK);
      expect(sentInOneRound()).toBe(true);
    }, 15_000);
  });

  describe('tables older than the 10-minute refresh window', () => {
    it('checkWithdraw > given a slow site > then it answers from the tables it has without waiting', async () => {
      const service = buildService();
      await warmThenAge(service);
      upstream.delayMs = UPSTREAM_DELAY_MS;
      upstream.tables = NEXT_TABLES;

      const { result, waitedFor } = await timed('stale, slow site', () =>
        service.checkWithdraw(USER_ID.toString(), undefined, BALANCE_READ_FX),
      );

      expect(checkFigures(result)).toStrictEqual(EXPECTED_CHECK);
      expect(waitedFor).toBe(0);
    }, 15_000);

    it('checkWithdraw as a withdrawal gate > given a slow site with new rates > then it waits for them, all tables in one round', async () => {
      // No BALANCE_READ_FX: create, sign and fee preview price money and keep
      // refreshing a table past 10 minutes before using it.
      const service = buildService();
      await warmThenAge(service);
      upstream.delayMs = UPSTREAM_DELAY_MS;
      upstream.tables = NEXT_TABLES;

      const { result, waitedFor } = await timed('stale, slow site (gate)', () =>
        service.checkWithdraw(USER_ID.toString()),
      );

      expect(waitedFor).toBe(4);
      expect(sentInOneRound()).toBe(true);
      expect(result.totalPayoutUSD).not.toBe(EXPECTED_CHECK.totalPayoutUSD);
      expect(result.totalPayoutTHB).not.toBe(EXPECTED_CHECK.totalPayoutTHB);
    }, 15_000);

    it('checkWithdraw > given the site failing slowly > then it answers from the tables it has without waiting', async () => {
      const service = buildService();
      await warmThenAge(service);
      upstream.delayMs = UPSTREAM_DELAY_MS;
      upstream.fail = true;

      const { result, waitedFor } = await timed('stale, failing site', () =>
        service.checkWithdraw(USER_ID.toString(), undefined, BALANCE_READ_FX),
      );

      expect(checkFigures(result)).toStrictEqual(EXPECTED_CHECK);
      expect(waitedFor).toBe(0);
    }, 15_000);

    it('checkWithdrawMyCashback > given the site failing slowly > then it answers from the table it has without waiting', async () => {
      const service = buildService();
      await warmThenAge(service);
      upstream.delayMs = UPSTREAM_DELAY_MS;
      upstream.fail = true;

      const { result, waitedFor } = await timed(
        'stale, failing site (MyCashback)',
        () =>
          service.checkWithdrawMyCashback(
            USER_ID.toString(),
            undefined,
            undefined,
            BALANCE_READ_FX,
          ),
      );

      expect(myCashbackFigures(result)).toStrictEqual(EXPECTED_MCB);
      expect(waitedFor).toBe(0);
    }, 15_000);

    it('listCheckWithdrawNew > given the site failing slowly > then it answers from the tables it has without waiting', async () => {
      const service = buildService();
      await warmThenAge(service);
      upstream.delayMs = UPSTREAM_DELAY_MS;
      upstream.fail = true;

      const { result, waitedFor } = await timed(
        'stale, failing site (history)',
        () =>
          service.listCheckWithdrawNew(
            USER_ID.toString(),
            undefined,
            BALANCE_READ_FX,
          ),
      );

      expect(listFigures(result)).toStrictEqual(EXPECTED_LIST);
      expect(waitedFor).toBe(0);
    }, 15_000);
  });
});
