import mongoose, { Connection, Types } from 'mongoose';

import { applyPostbackIntegrityQuarantine } from 'src/involve/postback-attribution';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  bangkokRewardPeriods,
  rewardsSummaryFromFacet,
  rewardsSummaryPipeline,
  type RewardsSummaryFacet,
} from './rewards-summary';

/*
 * #4177: the totals pipeline on a real MongoDB: the Bangkok month and year
 * edges, the per-reward cut, the rows the list leaves out (a forged reward
 * name among them), rewards with no member, and the country scope.
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI to
 * a loopback mongodb:// URI to run it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('rewardsSummaryPipeline (local Mongo, #4177)', () => {
  const databaseName = `gogocash_rewards_summary_${process.pid}_${Date.now()}`;
  const NOW = new Date('2026-10-30T05:00:00.000Z');
  const thMember = new Types.ObjectId();
  const vnMember = new Types.ObjectId();
  const noMarketMember = new Types.ObjectId();
  let connection: Connection;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
    await connection
      .collection('users')
      .insertMany([
        { _id: thMember, market: 'TH' },
        { _id: vnMember, market: 'VN' },
        { _id: noMarketMember },
      ]);
    const credit = (fields: Record<string, unknown>) => ({
      type: 'credit',
      currency: 'THB',
      reason: 'Note',
      ...fields,
    });
    await connection.collection('walletadjustments').insertMany([
      // A compensation this month, cut from 100.129 to 100.12.
      credit({
        user_id: thMember,
        amount: 100.129,
        reward_kind: 'compensation',
        createdAt: new Date('2026-10-15T00:00:00.000Z'),
      }),
      // 00:00 on 1 October in Bangkok: this month. An old Giveaway preset.
      credit({
        user_id: vnMember,
        amount: 30,
        reason: 'Giveaway',
        createdAt: new Date('2026-09-30T17:00:00.000Z'),
      }),
      // 23:59 on 30 September in Bangkok: this year only. No type.
      credit({
        user_id: noMarketMember,
        amount: 50,
        createdAt: new Date('2026-09-30T16:59:59.999Z'),
      }),
      // An old Reward preset with no currency: a USD prize, cut to 0.30.
      {
        type: 'credit',
        user_id: thMember,
        amount: 0.1 + 0.2,
        reason: 'Reward',
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
      },
      // 00:00 on 1 November in Bangkok, the next month start: this year only.
      credit({
        user_id: thMember,
        amount: 40,
        reward_kind: 'giveaway',
        createdAt: new Date('2026-10-31T17:00:00.000Z'),
      }),
      // Left out: a debit, a partner restore line and last Bangkok year.
      credit({
        type: 'debit',
        user_id: thMember,
        amount: 999,
        createdAt: new Date('2026-10-15T00:00:00.000Z'),
      }),
      credit({
        user_id: thMember,
        amount: 77,
        partner_reversal: { kind: 'restore' },
        createdAt: new Date('2026-10-15T00:00:00.000Z'),
      }),
      credit({
        user_id: thMember,
        amount: 500,
        reward_kind: 'compensation',
        createdAt: new Date('2025-12-31T16:59:59.999Z'),
      }),
    ]);
    await connection.collection('conversions').insertMany([
      // A quest prize this month. A real grant after #1114 stores approved.
      {
        offer_name: 'reward_conversion_quest',
        adv_sub3: 'quest-1',
        payout: 300,
        currency: 'THB',
        conversion_status: 'approved',
        user_id: thMember,
        datetime_conversion: new Date('2026-10-06T07:00:00.000Z'),
      },
      // A quest prize for the Vietnamese member this month.
      {
        offer_name: 'reward_conversion_quest',
        adv_sub3: 'quest-2',
        payout: 20,
        currency: 'THB',
        user_id: vnMember,
        datetime_conversion: new Date('2026-10-07T07:00:00.000Z'),
      },
      // An old Create Reward with no member and no currency: THB, cut to 46.36.
      {
        offer_name: 'reward_conversion_quest',
        adv_sub3: '',
        payout: 46.369,
        datetime_conversion: new Date('2026-10-20T00:00:00.000Z'),
      },
      // 00:00 on 1 January in Bangkok, the year start: this year.
      {
        offer_name: 'reward_conversion_quest',
        payout: 12.5,
        currency: 'THB',
        user_id: thMember,
        datetime_conversion: new Date('2025-12-31T17:00:00.000Z'),
      },
      // A quest prize in the last ms of last Bangkok year: left out.
      {
        offer_name: 'reward_conversion_quest',
        adv_sub3: 'quest-0',
        payout: 80,
        currency: 'THB',
        user_id: thMember,
        datetime_conversion: new Date('2025-12-31T16:59:59.999Z'),
      },
      // A postback that names the reward is quarantined and keeps the name:
      // never given (#4177 review L1).
      applyPostbackIntegrityQuarantine({
        offer_name: 'reward_conversion_quest',
        conversion_status: 'approved',
        adv_sub3: 'quest-9',
        payout: 700,
        currency: 'THB',
        user_id: thMember,
        datetime_conversion: new Date('2026-10-08T07:00:00.000Z'),
      }),
      // Not a reward.
      {
        offer_name: 'Shopee TH',
        payout: 1000,
        currency: 'THB',
        user_id: thMember,
        datetime_conversion: new Date('2026-10-06T07:00:00.000Z'),
      },
    ]);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  async function itemsFor(countrySet: 'all' | string[]) {
    const [facet] = await connection
      .collection('walletadjustments')
      .aggregate<RewardsSummaryFacet>(
        rewardsSummaryPipeline(
          bangkokRewardPeriods(NOW),
          countrySet,
        ) as unknown as Record<string, unknown>[],
      )
      .toArray();
    return rewardsSummaryFromFacet(facet, NOW).summary.items;
  }

  it('totals this Bangkok month and year per currency and type, in cut satang', async () => {
    const items = await itemsFor('all');
    expect(Object.keys(items)).toEqual(['THB', 'USD']);
    expect(items.THB.counts).toEqual({
      given_this_month: 5,
      given_this_year: 8,
      members_this_month: 2,
      members_this_year: 3,
      prize_this_month: 2,
      giveaway_this_month: 1,
      compensation_this_month: 1,
      untyped_this_month: 1,
      prize_this_year: 2,
      giveaway_this_year: 2,
      compensation_this_year: 1,
      untyped_this_year: 3,
    });
    expect(items.THB.totals.given_this_month).toEqual({
      amount: 496.48,
      currency: 'THB',
    });
    expect(items.THB.totals.given_this_year).toEqual({
      amount: 598.98,
      currency: 'THB',
    });
    expect(items.THB.totals.compensation_this_month).toEqual({
      amount: 100.12,
      currency: 'THB',
    });
    expect(items.THB.totals.untyped_this_year).toEqual({
      amount: 108.86,
      currency: 'THB',
    });
    expect(items.USD.counts.prize_this_year).toBe(1);
    expect(items.USD.totals.prize_this_year).toEqual({
      amount: 0.3,
      currency: 'USD',
    });
  });

  it('keeps a TH admin to TH members, members with no market and rewards with no member', async () => {
    const items = await itemsFor(['TH']);
    expect(items.THB.counts.given_this_month).toBe(3);
    expect(items.THB.counts.giveaway_this_month).toBe(0);
    expect(items.THB.counts.members_this_month).toBe(1);
    expect(items.THB.counts.members_this_year).toBe(2);
    expect(items.THB.totals.given_this_year).toEqual({
      amount: 548.98,
      currency: 'THB',
    });
  });

  it('keeps a VN admin to VN members, leaving out members with no market and rewards with no member', async () => {
    const items = await itemsFor(['VN']);
    expect(items.THB.counts.given_this_month).toBe(2);
    expect(items.THB.counts.giveaway_this_month).toBe(1);
    expect(items.THB.counts.prize_this_month).toBe(1);
    expect(items.THB.counts.members_this_month).toBe(1);
    expect(items.THB.counts.given_this_year).toBe(2);
    expect(items.THB.counts.members_this_year).toBe(1);
    expect(items.THB.totals.given_this_month).toEqual({
      amount: 50,
      currency: 'THB',
    });
  });

  it('counts one member once when its rows spell the currency in different case (#4177 review L2)', async () => {
    const mixed = new Types.ObjectId();
    const credit = (fields: Record<string, unknown>) => ({
      type: 'credit',
      reason: 'Note',
      ...fields,
    });
    await connection
      .collection('users')
      .insertOne({ _id: mixed, market: 'TH' });
    await connection.collection('walletadjustments').insertMany([
      credit({
        user_id: mixed,
        amount: 1,
        reward_kind: 'prize',
        currency: 'THB',
        createdAt: new Date('2026-10-16T00:00:00.000Z'),
      }),
      credit({
        user_id: mixed,
        amount: 1,
        reward_kind: 'prize',
        currency: 'thb',
        createdAt: new Date('2026-10-16T00:00:00.000Z'),
      }),
    ]);
    try {
      const items = await itemsFor('all');
      expect(items.THB.counts.members_this_month).toBe(3);
    } finally {
      await connection.collection('walletadjustments').deleteMany({
        user_id: mixed,
      });
      await connection.collection('users').deleteOne({ _id: mixed });
    }
  });
});
