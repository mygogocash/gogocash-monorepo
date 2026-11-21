import mongoose, { Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { cutMoneyToMinor } from 'src/withdraw/cut-money';
import { ConversionSchema } from 'src/withdraw/schemas/conversion.schema';
import { FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoDashboardMembersAdapter } from './dashboard-members.mongo.adapter';
import { MongoDashboardEngagementAdapter } from './dashboard-engagement.mongo.adapter';
import { MongoDashboardMoneyAdapter } from './dashboard-money.mongo.adapter';
import { DashboardService } from './dashboard.service';

/*
 * #4366 review round 1 (L5): GoGoCash's share on a real MongoDB. The unit
 * spec runs the share stages through an offline evaluator; this runs the
 * service's own two conversion reads (the main read and the bounded share
 * read, with its `maxTimeMS`) on seeded orders, and checks that each period
 * line's `payout` = `memberCashback` + `gogocashShare` to the satang, that
 * one member's cashback is what that member's wallet pipeline shows for the
 * same orders, and that an order no wallet holds adds no cashback.
 *
 * Review round 2 (L1): the share is read only for `include=share`; without
 * it the lines carry no share and only the main conversion read is sent.
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI
 * to a loopback mongodb:// URI to run it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * 19:00 on 15/10/2026 in Bangkok (#5540). Only Date is frozen, so the windows
 * are known instants: 30d runs from 00:00 on 16/09, and the period before
 * from 00:00 on 17/08 to 19:00 on 15/09. The driver's timers run as usual.
 */
const NOW = new Date('2026-10-15T12:00:00.000Z');
/** 30d's first instant at NOW: 00:00 on 16/09 in Bangkok. */
const WINDOW_START = new Date('2026-09-15T17:00:00.000Z');
const FEE = { system: 30, max_cap: 1000 };
// Mirrors FINANCIAL_INCLUDED_STATUSES in dashboard.service.ts (#5503).
const FINANCIAL = ['approved', 'pending', 'paid', 'yet to consume'];
/** What the controller passes for `include=share`. */
const SHARE = { share: true } as const;

describeLocalMongo("GoGoCash's share on a real MongoDB (#4366)", () => {
  const databaseName = `gogocash_dashboard_share_${process.pid}_${Date.now()}`;
  const memberA = new Types.ObjectId();
  const memberB = new Types.ObjectId();
  const savedEnv = {
    cutoff: process.env.MAX_CAP_ENFORCE_FROM,
    lock: process.env.CASHBACK_LOCK_ENABLED,
    upsize: process.env.UPSIZE_MAX_CAP_ENFORCE_FROM,
  };
  let connection: Connection;
  let service: DashboardService;

  beforeAll(async () => {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    // The wallet's defaults, whatever the shell running this has set.
    delete process.env.MAX_CAP_ENFORCE_FROM;
    delete process.env.CASHBACK_LOCK_ENABLED;
    delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
    await connection.collection('feerates').insertOne({ ...FEE });
    await connection.collection('offers').insertMany([
      { offer_id: 101, source: 'involve', max_cap: 50 },
      // Same id on another network: the join follows the order's source.
      { offer_id: 101, source: 'optimise', max_cap: 5 },
      // A legacy offer with no source reads as involve; a cap of 0 is Off.
      { offer_id: 202, max_cap: 0 },
    ]);
    // A field set to undefined is left off the stored order.
    const order = (fields: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries({
          currency: 'THB',
          conversion_status: 'approved',
          offer_id: 101,
          source: 'involve',
          offer_name: 'Shop',
          datetime_conversion: daysAgo(2),
          ...fields,
        }).filter(([, value]) => value !== undefined),
      );
    await connection.collection('conversions').insertMany([
      // Member A. 100 less 30% is 70, held to the offer's Max cap of 50.
      order({ user_id: memberA, payout: 100 }),
      // 10.129 x 0.7 = 7.0903: cut to 7.09. Commission 10.12.
      order({
        user_id: memberA,
        conversion_status: 'pending',
        offer_id: 202,
        source: undefined,
        payout: 10.129,
      }),
      // A legacy row tagged only by aff_sub1, on the other network's offer
      // 101 (cap 5): 1.13 x 0.7 = 0.791, cut to 0.79.
      order({
        aff_sub1: `user_id:${memberA.toString()}`,
        conversion_status: 'PAID',
        source: 'optimise',
        payout: 1.13,
      }),
      // Rejected: neither commission nor cashback.
      order({ user_id: memberA, conversion_status: 'rejected', payout: 40 }),
      // In no wallet: the whole commission is GoGoCash's.
      order({ aff_sub1: 'user_id:guest', payout: 20 }),
      order({ payout: '30.5' }),
      // Member B in USD: 2.019 x 0.7 = 1.4133, cut to 1.41. Commission 2.01.
      order({ user_id: memberB, currency: 'USD', payout: 2.019 }),
      // The period before: member A, 10 -> 7.
      order({ user_id: memberA, payout: 10, datetime_conversion: daysAgo(40) }),
      // #5540: 19:30 on 15/09 in Bangkok, after the period before ends (19:00,
      // the same minute 30 days back) and before 30d starts (00:00 on 16/09):
      // in neither window, so in neither line and neither share.
      order({
        user_id: memberA,
        payout: 10,
        datetime_conversion: new Date('2026-09-15T12:30:00.000Z'),
      }),
      // A quest prize written as a conversion: never commercial.
      order({ user_id: memberA, payout: 100, quest_synthetic_reward: true }),
    ]);
    const empty = {
      countDocuments: async () => 0,
      aggregate: async () => [{}],
      distinct: async () => [],
    };
    const conversionModel = connection.model('Conversion', ConversionSchema);
    const withdrawModel = {
      aggregate: async () => [],
      countDocuments: async () => 0,
      distinct: async () => [],
    };
    service = new DashboardService(
      new MongoDashboardMembersAdapter(
        empty as never,
        empty as never,
        empty as never,
        conversionModel as never,
        empty as never,
        withdrawModel as never,
      ),
      new MongoDashboardMoneyAdapter(
        conversionModel as never,
        withdrawModel as never,
        connection.model('FeeRate', FeeRateSchema) as never,
      ),
      new MongoDashboardEngagementAdapter(
        empty as never,
        empty as never,
        empty as never,
        { aggregate: async () => [] } as never,
        empty as never,
      ),
      { get: async () => undefined, set: async () => undefined } as never,
    );
  });

  afterAll(async () => {
    for (const [key, value] of [
      ['MAX_CAP_ENFORCE_FROM', savedEnv.cutoff],
      ['CASHBACK_LOCK_ENABLED', savedEnv.lock],
      ['UPSIZE_MAX_CAP_ENFORCE_FROM', savedEnv.upsize],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (connection) {
      await connection.dropDatabase();
      await connection.close();
    }
    jest.useRealTimers();
  });

  it('answers each period line with payout = member cashback + share to the satang, counting no cashback for an order no wallet holds', async () => {
    const result = await service.getInsights(
      '30d',
      HQ_ACCESS,
      undefined,
      SHARE,
    );

    expect(result.currencyBreakdown).toEqual([
      {
        currency: 'THB',
        conversions: 6,
        gmv: 0,
        // 100 + 10.12 + 1.13 + 20 + 30.50
        payout: 161.75,
        // 50 + 7.09 + 0.79; the guest and untagged orders add 0.
        memberCashback: 57.88,
        gogocashShare: 103.87,
      },
      {
        currency: 'USD',
        conversions: 1,
        gmv: 0,
        payout: 2.01,
        memberCashback: 1.41,
        gogocashShare: 0.6,
      },
    ]);
    expect(result.priorCurrencyBreakdown).toEqual([
      {
        currency: 'THB',
        conversions: 1,
        gmv: 0,
        payout: 10,
        memberCashback: 7,
        gogocashShare: 3,
      },
    ]);
    for (const line of [
      ...result.currencyBreakdown,
      ...(result.priorCurrencyBreakdown ?? []),
    ]) {
      expect(cutMoneyToMinor(line.payout)).toBe(
        cutMoneyToMinor(line.memberCashback!) +
          cutMoneyToMinor(line.gogocashShare!),
      );
    }
  });

  it("gives member A's orders the cashback member A's wallet pipeline shows for them", async () => {
    // The wallet's read (listCheckWithdrawNew): the member's orders by either
    // key, the source-pinned offer join, then the one payoutNew rule.
    const wallet = await connection
      .collection('conversions')
      .aggregate<{ conversion_status: string; payoutNew: unknown }>([
        { $match: buildUserConversionScopeFilter(memberA) },
        {
          $lookup: {
            from: 'offers',
            let: buildConversionOfferLookupVariables(),
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                      { $eq: ['$offer_id', '$$oid'] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        ...buildConversionPayoutStages({
          feeSystemPercent: FEE.system,
          feeMaxCap: FEE.max_cap,
          maxCapEnforceFrom: resolveMaxCapEnforceFrom(undefined),
        }),
        {
          $match: {
            quest_synthetic_reward: { $ne: true },
            // 30d's own window (#5540), which leaves the 15/09 order out.
            datetime_conversion: { $gte: WINDOW_START },
          },
        },
      ])
      .toArray();
    const walletMinor = wallet
      .filter((row) =>
        FINANCIAL.includes(row.conversion_status.trim().toLowerCase()),
      )
      .reduce(
        (sum, row) =>
          sum +
          (typeof row.payoutNew === 'number' && row.payoutNew > 0
            ? cutMoneyToMinor(row.payoutNew)
            : 0),
        0,
      );
    expect(walletMinor).toBe(5788);

    // Member A alone is all of the THB cashback this period.
    const result = await service.getInsights(
      '30d',
      HQ_ACCESS,
      undefined,
      SHARE,
    );
    const thb = result.currencyBreakdown.find(
      (line) => line.currency === 'THB',
    );
    expect(cutMoneyToMinor(thb!.memberCashback!)).toBe(walletMinor);
  });

  it('leaves the order between the period before and 30d out of both lines and both shares, so no line loses its share (#5540)', async () => {
    const result = await service.getInsights(
      '30d',
      HQ_ACCESS,
      undefined,
      SHARE,
    );

    expect(result.period).toEqual({
      from: WINDOW_START.toISOString(),
      to: NOW.toISOString(),
    });
    // Six THB orders this period and one before: the 19:30 order on 15/09
    // is in neither.
    expect(
      result.currencyBreakdown.map((line) => [line.currency, line.conversions]),
    ).toEqual([
      ['THB', 6],
      ['USD', 1],
    ]);
    expect(result.priorCurrencyBreakdown).toEqual([
      {
        currency: 'THB',
        conversions: 1,
        gmv: 0,
        payout: 10,
        memberCashback: 7,
        gogocashShare: 3,
      },
    ]);
  });

  it('answers the same money with no share on any line when the request does not ask for it (page 7)', async () => {
    const asked = await service.getInsights('30d', HQ_ACCESS, undefined, SHARE);
    const result = await service.getInsights('30d');

    const lines = [
      ...result.currencyBreakdown,
      ...(result.priorCurrencyBreakdown ?? []),
    ];
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(Object.keys(line)).toEqual([
        'currency',
        'conversions',
        'gmv',
        'payout',
      ]);
    }
    expect(result.currencyBreakdown).toEqual(
      asked.currencyBreakdown.map(({ currency, conversions, gmv, payout }) => ({
        currency,
        conversions,
        gmv,
        payout,
      })),
    );
  });

  it('answers the All range with no period before and the share on its one list', async () => {
    const result = await service.getInsights(
      'all',
      HQ_ACCESS,
      undefined,
      SHARE,
    );

    expect(result.priorCurrencyBreakdown).toBeNull();
    expect(result.currencyBreakdown).toEqual([
      // All has no gap: the 15/09 order counts here.
      {
        currency: 'THB',
        conversions: 8,
        gmv: 0,
        payout: 181.75,
        memberCashback: 71.88,
        gogocashShare: 109.87,
      },
      {
        currency: 'USD',
        conversions: 1,
        gmv: 0,
        payout: 2.01,
        memberCashback: 1.41,
        gogocashShare: 0.6,
      },
    ]);
  });
});
