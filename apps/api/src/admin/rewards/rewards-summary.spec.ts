import 'reflect-metadata';

import { ForbiddenException } from '@nestjs/common';
import { applyPostbackIntegrityQuarantine } from 'src/involve/postback-attribution';
import { cutMoneyToMinorExpression } from 'src/withdraw/cut-money';
import { ROLES_KEY } from '../roles.decorator';
import { type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  REWARD_SUMMARY_MAX_TIME_MS,
  bangkokRewardPeriods,
  rewardsSummaryFromFacet,
  rewardsSummaryPipeline,
} from './rewards-summary';
import { RewardsController } from './rewards.controller';
import { MongoRewardsReadAdapter } from './rewards-read.mongo.adapter';
import { RewardsService } from './rewards.service';

/**
 * #4177: `GET /admin/rewards/summary`, the totals above the Rewards and
 * compensation list. This Bangkok calendar month and year, per currency and
 * reward type, from the rows and country scope of `GET /admin/rewards`.
 */

type Stage = Record<string, unknown>;

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

/** 30/10/2026 12:00 in Bangkok. */
const NOW = new Date('2026-10-30T05:00:00.000Z');
const OCTOBER = {
  monthStart: new Date('2026-09-30T17:00:00.000Z'),
  nextMonthStart: new Date('2026-10-31T17:00:00.000Z'),
  yearStart: new Date('2025-12-31T17:00:00.000Z'),
  nextYearStart: new Date('2026-12-31T17:00:00.000Z'),
};
const THIS_YEAR = { $gte: OCTOBER.yearStart, $lt: OCTOBER.nextYearStart };

function harness(facet: unknown = { kinds: [], members: [] }) {
  const calls: Array<{ pipeline: Stage[]; options: unknown }> = [];
  const walletAdjustmentModel = {
    aggregate: jest.fn((pipeline: Stage[], options?: unknown) => {
      calls.push({ pipeline, options });
      return { exec: async () => [facet] };
    }),
  };
  const service = new RewardsService(
    new MongoRewardsReadAdapter(
      walletAdjustmentModel as never,
      { findById: jest.fn() } as never,
    ),
    { actorLabelsFor: jest.fn(async () => new Map()) } as never,
  );
  return { service, calls, walletAdjustmentModel };
}

const pipelineFor = (countrySet: 'all' | string[]) =>
  rewardsSummaryPipeline(OCTOBER, countrySet) as unknown as Stage[];
const stageOf = (pipeline: Stage[], key: string) =>
  pipeline.filter((stage) => key in stage);
const unionOf = (pipeline: Stage[]) =>
  stageOf(pipeline, '$unionWith')[0].$unionWith as {
    coll: string;
    pipeline: Stage[];
  };
const projectOf = (stage: Stage) => stage.$project as Stage;
const without = (value: Stage, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const thb = (amount: number) => ({ amount, currency: 'THB' });

const ZERO_COUNTS = {
  given_this_month: 0,
  given_this_year: 0,
  members_this_month: 0,
  members_this_year: 0,
  prize_this_month: 0,
  giveaway_this_month: 0,
  compensation_this_month: 0,
  untyped_this_month: 0,
  prize_this_year: 0,
  giveaway_this_year: 0,
  compensation_this_year: 0,
  untyped_this_year: 0,
};
const ZERO_THB_TOTALS = {
  given_this_month: thb(0),
  given_this_year: thb(0),
  prize_this_month: thb(0),
  giveaway_this_month: thb(0),
  compensation_this_month: thb(0),
  untyped_this_month: thb(0),
  prize_this_year: thb(0),
  giveaway_this_year: thb(0),
  compensation_this_year: thb(0),
  untyped_this_year: thb(0),
};

describe('bangkokRewardPeriods (#4177)', () => {
  it('cuts the month and the year at Bangkok midnight, UTC+7', () => {
    expect(bangkokRewardPeriods(NOW)).toEqual(OCTOBER);
  });

  it('is November in Bangkok from 17:00 UTC on 31 October', () => {
    expect(bangkokRewardPeriods(new Date('2026-10-31T16:59:59.999Z'))).toEqual(
      OCTOBER,
    );
    expect(
      bangkokRewardPeriods(new Date('2026-10-31T17:00:00.000Z')),
    ).toMatchObject({
      monthStart: new Date('2026-10-31T17:00:00.000Z'),
      nextMonthStart: new Date('2026-11-30T17:00:00.000Z'),
    });
  });

  it('turns the year at Bangkok midnight on 1 January', () => {
    expect(bangkokRewardPeriods(new Date('2026-12-31T16:59:59.999Z'))).toEqual({
      monthStart: new Date('2026-11-30T17:00:00.000Z'),
      nextMonthStart: new Date('2026-12-31T17:00:00.000Z'),
      yearStart: new Date('2025-12-31T17:00:00.000Z'),
      nextYearStart: new Date('2026-12-31T17:00:00.000Z'),
    });
    expect(bangkokRewardPeriods(new Date('2026-12-31T17:00:00.000Z'))).toEqual({
      monthStart: new Date('2026-12-31T17:00:00.000Z'),
      nextMonthStart: new Date('2027-01-31T17:00:00.000Z'),
      yearStart: new Date('2026-12-31T17:00:00.000Z'),
      nextYearStart: new Date('2027-12-31T17:00:00.000Z'),
    });
  });
});

describe('rewardsSummaryPipeline (#4177)', () => {
  it('reads this Bangkok year of the list rows, with no member read for head office', () => {
    const pipeline = pipelineFor('all');
    expect(pipeline[0]).toEqual({
      $match: {
        type: 'credit',
        partner_reversal: { $exists: false },
        createdAt: THIS_YEAR,
      },
    });
    const union = unionOf(pipeline);
    expect(union.coll).toBe('conversions');
    expect(union.pipeline[0]).toEqual({
      $match: {
        offer_name: 'reward_conversion_quest',
        conversion_status: { $ne: 'quarantined' },
        datetime_conversion: THIS_YEAR,
      },
    });
    expect(stageOf(pipeline, '$lookup')).toEqual([]);
  });

  it('cuts every reward to whole satang before anything is added (#3106)', () => {
    const pipeline = pipelineFor('all');
    const numeric = (path: string) => ({
      $convert: { input: path, to: 'double', onError: 0, onNull: 0 },
    });
    expect(projectOf(pipeline[1]).minor).toEqual(
      cutMoneyToMinorExpression(numeric('$amount')),
    );
    expect(projectOf(unionOf(pipeline).pipeline[1]).minor).toEqual(
      cutMoneyToMinorExpression(numeric('$payout')),
    );
  });

  it('splits this month out of the year and counts members without listing them', () => {
    const pipeline = pipelineFor('all');
    expect(stageOf(pipeline, '$set')).toEqual([
      {
        $set: {
          kind: { $ifNull: ['$reward_kind', 'untyped'] },
          currency: { $toUpper: '$currency' },
          in_month: {
            $and: [
              { $gte: ['$given_at', OCTOBER.monthStart] },
              { $lt: ['$given_at', OCTOBER.nextMonthStart] },
            ],
          },
        },
      },
    ]);
    expect(pipeline[pipeline.length - 1]).toEqual({
      $facet: {
        kinds: [
          {
            $group: {
              _id: { currency: '$currency', kind: '$kind' },
              month_count: { $sum: { $cond: ['$in_month', 1, 0] } },
              month_minor: { $sum: { $cond: ['$in_month', '$minor', 0] } },
              year_count: { $sum: 1 },
              year_minor: { $sum: '$minor' },
            },
          },
        ],
        members: [
          {
            $group: {
              _id: '$currency',
              month: {
                $addToSet: {
                  $cond: ['$in_month', { $ifNull: ['$user_id', null] }, null],
                },
              },
              year: { $addToSet: { $ifNull: ['$user_id', null] } },
            },
          },
          {
            $project: {
              month: { $size: { $setDifference: ['$month', [null]] } },
              year: { $size: { $setDifference: ['$year', [null]] } },
            },
          },
        ],
      },
    });
  });

  it('keeps a country admin to members of their markets and drops the member before counting', () => {
    const pipeline = pipelineFor(['TH']);
    const at = pipeline.findIndex((stage) => '$lookup' in stage);
    expect(at).toBeGreaterThan(0);
    // TH is the home market: members with no market fold in, as in the list.
    expect(pipeline.slice(at, at + 4)).toEqual([
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: 'member',
        },
      },
      { $unwind: { path: '$member', preserveNullAndEmptyArrays: true } },
      { $match: { 'member.market': { $in: ['TH', null] } } },
      { $unset: 'member' },
    ]);
    expect(at).toBeLessThan(pipeline.findIndex((stage) => '$set' in stage));
    // The member lookup and the member sets read this projected user_id.
    expect(projectOf(pipeline[1]).user_id).toBe(1);
    expect(projectOf(unionOf(pipeline).pipeline[1]).user_id).toBe(1);
  });

  it('uppercases the stored currency before grouping members (#4177 review L2)', () => {
    const pipeline = pipelineFor('all');
    const set = stageOf(pipeline, '$set')[0].$set as Stage;
    expect(set.currency).toEqual({ $toUpper: '$currency' });
  });
});

describe('the totals read the rows GET /admin/rewards lists (#4177 pin)', () => {
  it("uses listHistory's matches, type rules, dates and currency defaults", async () => {
    const h = harness({ rows: [], total: [] });
    await h.service.listHistory({});
    const list = h.calls[0].pipeline;
    const summary = pipelineFor('all');
    const keys = ['user_id', 'reward_kind', 'currency', 'given_at'];

    expect({
      $match: without(summary[0].$match as Stage, 'createdAt'),
    }).toEqual(list[0]);
    for (const key of keys) {
      expect(projectOf(summary[1])[key]).toEqual(projectOf(list[1])[key]);
    }
    const listUnion = unionOf(list);
    const summaryUnion = unionOf(summary);
    expect(summaryUnion.coll).toBe(listUnion.coll);
    expect({
      $match: without(
        summaryUnion.pipeline[0].$match as Stage,
        'datetime_conversion',
      ),
    }).toEqual(listUnion.pipeline[0]);
    for (const key of keys) {
      expect(projectOf(summaryUnion.pipeline[1])[key]).toEqual(
        projectOf(listUnion.pipeline[1])[key],
      );
    }
  });
});

describe('forged reward-named conversions (#4177 review L1)', () => {
  const unionMatchOf = (pipeline: Stage[]) => {
    const unions = stageOf(pipeline, '$unionWith');
    expect(unions).toHaveLength(1);
    const union = unions[0].$unionWith as { pipeline: Stage[] };
    return union.pipeline[0].$match as Stage;
  };

  it('the totals, the list and the Given by list leave out a row the postback guard quarantined', async () => {
    // The guard holds a feed row that names the reward and keeps the name,
    // so the readers tell it from a grant by its status.
    const forged = applyPostbackIntegrityQuarantine({
      offer_name: 'reward_conversion_quest',
      conversion_status: 'approved',
      adv_sub3: 'quest-9',
      payout: 700,
      currency: 'THB',
    });
    expect(forged.offer_name).toBe('reward_conversion_quest');
    const held = { $ne: forged.conversion_status };

    const h = harness({ rows: [], total: [] });
    await h.service.listHistory({});
    await h.service.listGivers();
    const [list, givers] = h.calls.map((call) => call.pipeline);
    expect(unionMatchOf(pipelineFor('all')).conversion_status).toEqual(held);
    expect(unionMatchOf(list).conversion_status).toEqual(held);
    expect(unionMatchOf(givers).conversion_status).toEqual(held);
  });
});

describe('rewardsSummaryFromFacet (#4177)', () => {
  it('answers THB with zeros when nothing was given', () => {
    expect(rewardsSummaryFromFacet(undefined, NOW)).toEqual({
      summary: {
        counts: {},
        totals: {},
        items: { THB: { counts: ZERO_COUNTS, totals: ZERO_THB_TOTALS } },
        asOf: '2026-10-30T05:00:00.000Z',
      },
    });
  });

  it('adds the types into each period exactly, per currency', () => {
    const { items } = rewardsSummaryFromFacet(
      {
        kinds: [
          {
            _id: { currency: 'THB', kind: 'prize' },
            month_count: 3,
            month_minor: 55000,
            year_count: 66,
            year_minor: 1045000,
          },
          {
            _id: { currency: 'THB', kind: 'giveaway' },
            month_count: 1,
            month_minor: 3000,
            year_count: 27,
            year_minor: 296000,
          },
          {
            _id: { currency: 'THB', kind: 'compensation' },
            month_count: 1,
            month_minor: 4000,
            year_count: 19,
            year_minor: 146000,
          },
          {
            _id: { currency: 'THB', kind: 'untyped' },
            month_count: 0,
            month_minor: 0,
            year_count: 2,
            year_minor: 30,
          },
          {
            _id: { currency: 'USD', kind: 'untyped' },
            month_count: 0,
            month_minor: 0,
            year_count: 1,
            year_minor: 2550,
          },
        ],
        members: [
          { _id: 'THB', month: 5, year: 64 },
          { _id: 'USD', month: 0, year: 1 },
        ],
      },
      NOW,
    ).summary;

    expect(Object.keys(items)).toEqual(['THB', 'USD']);
    expect(items.THB).toEqual({
      counts: {
        given_this_month: 5,
        given_this_year: 114,
        members_this_month: 5,
        members_this_year: 64,
        prize_this_month: 3,
        giveaway_this_month: 1,
        compensation_this_month: 1,
        untyped_this_month: 0,
        prize_this_year: 66,
        giveaway_this_year: 27,
        compensation_this_year: 19,
        untyped_this_year: 2,
      },
      totals: {
        given_this_month: thb(620),
        given_this_year: thb(14870.3),
        prize_this_month: thb(550),
        giveaway_this_month: thb(30),
        compensation_this_month: thb(40),
        untyped_this_month: thb(0),
        prize_this_year: thb(10450),
        giveaway_this_year: thb(2960),
        compensation_this_year: thb(1460),
        untyped_this_year: thb(0.3),
      },
    });
    expect(items.USD.counts).toEqual({
      ...ZERO_COUNTS,
      given_this_year: 1,
      members_this_year: 1,
      untyped_this_year: 1,
    });
    expect(items.USD.totals.given_this_year).toEqual({
      amount: 25.5,
      currency: 'USD',
    });
    expect(items.USD.totals.untyped_this_year).toEqual({
      amount: 25.5,
      currency: 'USD',
    });
  });

  it('reads a stray type as untyped, a lower-case code as its currency and a blank one as THB', () => {
    const { items } = rewardsSummaryFromFacet(
      {
        kinds: [
          {
            _id: { currency: 'thb', kind: 'bonus' },
            month_count: 1,
            month_minor: 100,
            year_count: 1,
            year_minor: 100,
          },
          // A blank stored code, as the list reads it (#4177 review L3).
          {
            _id: { currency: '', kind: 'giveaway' },
            month_count: 1,
            month_minor: 250,
            year_count: 2,
            year_minor: 750,
          },
        ],
        members: [{ _id: 'thb', month: 1, year: 1 }],
      },
      NOW,
    ).summary;
    expect(Object.keys(items)).toEqual(['THB']);
    expect(items.THB.counts.untyped_this_month).toBe(1);
    expect(items.THB.counts.members_this_month).toBe(1);
    expect(items.THB.totals.untyped_this_month).toEqual(thb(1));
    expect(items.THB.counts.giveaway_this_month).toBe(1);
    expect(items.THB.counts.giveaway_this_year).toBe(2);
    expect(items.THB.totals.giveaway_this_year).toEqual(thb(7.5));
  });
});

describe('RewardsService.summary (#4177)', () => {
  // Far from the wall clock: a service that reads its own clock for the
  // periods fails here (#4177 review L4).
  /** 15/03/2031 12:00 in Bangkok. */
  const NOW_2031 = new Date('2031-03-15T05:00:00.000Z');
  const MARCH_2031 = {
    monthStart: new Date('2031-02-28T17:00:00.000Z'),
    nextMonthStart: new Date('2031-03-31T17:00:00.000Z'),
    yearStart: new Date('2030-12-31T17:00:00.000Z'),
    nextYearStart: new Date('2031-12-31T17:00:00.000Z'),
  };

  it('runs one aggregate over this Bangkok year, bounded by maxTimeMS', async () => {
    const h = harness({
      kinds: [
        {
          _id: { currency: 'THB', kind: 'prize' },
          month_count: 1,
          month_minor: 10000,
          year_count: 1,
          year_minor: 10000,
        },
      ],
      members: [{ _id: 'THB', month: 1, year: 1 }],
    });
    const result = await h.service.summary(undefined, NOW_2031);

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].options).toEqual({ maxTimeMS: 5_000 });
    expect(REWARD_SUMMARY_MAX_TIME_MS).toBe(5_000);
    expect(h.calls[0].pipeline).toEqual(
      rewardsSummaryPipeline(MARCH_2031, 'all'),
    );
    expect(result.summary.asOf).toBe('2031-03-15T05:00:00.000Z');
    expect(result.summary.items.THB.totals.prize_this_month).toEqual(thb(100));
  });

  it("applies a country admin's markets", async () => {
    const h = harness();
    await h.service.summary(TH_ACCESS, NOW_2031);
    expect(h.calls[0].pipeline).toContainEqual({
      $match: { 'member.market': { $in: ['TH', null] } },
    });
  });

  it('answers zeros without reading for an empty country assignment', async () => {
    const h = harness();
    await expect(h.service.summary(EMPTY_ACCESS, NOW_2031)).resolves.toEqual(
      rewardsSummaryFromFacet(undefined, NOW_2031),
    );
    expect(h.walletAdjustmentModel.aggregate).not.toHaveBeenCalled();
  });
});

describe('RewardsController.summary (#4177)', () => {
  it('is a viewer read', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, RewardsController.prototype.summary),
    ).toEqual(['viewer']);
  });

  it("answers for the caller's country scope", async () => {
    const req = { user: { sub: 'admin-1' } } as never;
    const rewardsService = { summary: jest.fn(async () => 'totals') };
    const adminScope = { resolveFromRequest: jest.fn(async () => TH_ACCESS) };
    const controller = new RewardsController(
      rewardsService as never,
      adminScope as never,
    );

    await expect(controller.summary(req)).resolves.toBe('totals');
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(rewardsService.summary).toHaveBeenCalledWith(TH_ACCESS);
  });

  // #5862 R-L7: this used to answer head office (#4177 review L5); a wiring
  // mistake now refuses instead of opening every market.
  it('refuses with 403 when AdminScopeService is not wired, and reads nothing (#5862 R-L7)', async () => {
    const rewardsService = { summary: jest.fn(async () => 'totals') };
    const controller = new RewardsController(rewardsService as never);

    await expect(controller.summary()).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(rewardsService.summary).not.toHaveBeenCalled();
  });
});
