import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { ADMIN_V2_REWARD_STATUS_MESSAGE } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { ROLES_KEY } from '../roles.decorator';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import { RewardHistoryQueryDto, RewardsController } from './rewards.controller';
import {
  bangkokRewardPeriods,
  rewardsSummaryPipeline,
} from './rewards-summary';
import { MongoRewardsReadAdapter } from './rewards-read.mongo.adapter';
import { RewardsService } from './rewards.service';

/**
 * #3483 step 5: `GET /admin/rewards` — the server-side Rewards history that
 * replaces the browser-only localStorage table. Every admin's grants, from all
 * three record shapes, newest first, paginated, filterable by member, type
 * and date, and geo-scoped like the wallet routes.
 */

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

type Stage = Record<string, unknown>;

function buildHarness(
  facet: { rows: Record<string, unknown>[]; total: { n: number }[] } = {
    rows: [],
    total: [],
  },
  member: Record<string, unknown> | null = { market: 'TH' },
) {
  const pipelines: Stage[][] = [];
  const walletAdjustmentModel = {
    aggregate: jest.fn((pipeline: Stage[]) => {
      pipelines.push(pipeline);
      return { exec: async () => [facet] };
    }),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: async () => member }),
    })),
  };
  const adminActivity = {
    actorLabelsFor: jest.fn(
      async ({ entity_ids }: { entity_ids: string[] }) =>
        new Map(entity_ids.map((id) => [id, `label-of-${id}`])),
    ),
  };
  const service = new RewardsService(
    new MongoRewardsReadAdapter(
      walletAdjustmentModel as never,
      userModel as never,
    ),
    adminActivity as never,
  );
  return { service, pipelines, walletAdjustmentModel, adminActivity };
}

const stageOf = (pipeline: Stage[], key: string) =>
  pipeline.filter((stage) => key in stage);

describe('RewardsService.listHistory (#3483)', () => {
  it('reads reward-record credits and old reward conversions in one newest-first, paginated query', async () => {
    const h = buildHarness();
    await h.service.listHistory({ page: '3', limit: '10' });

    const [pipeline] = h.pipelines;
    expect(pipeline[0]).toEqual({
      $match: { type: 'credit', partner_reversal: { $exists: false } },
    });
    const union = stageOf(pipeline, '$unionWith')[0].$unionWith as {
      coll: string;
      pipeline: Stage[];
    };
    expect(union.coll).toBe('conversions');
    expect(union.pipeline[0]).toEqual({
      $match: {
        offer_name: 'reward_conversion_quest',
        conversion_status: { $ne: 'quarantined' },
      },
    });
    expect(stageOf(pipeline, '$sort')[0]).toEqual({
      $sort: { given_at: -1, _id: -1 },
    });
    expect(stageOf(pipeline, '$facet')[0]).toEqual({
      $facet: {
        rows: [{ $skip: 20 }, { $limit: 10 }],
        total: [{ $count: 'n' }],
      },
    });
  });

  it('leaves partner take-back and restore lines out of the rewards list (#3107 D3-B)', async () => {
    const h = buildHarness();
    await h.service.listHistory({});

    const [pipeline] = h.pipelines;
    expect(
      (pipeline[0].$match as Record<string, unknown>).partner_reversal,
    ).toEqual({ $exists: false });
  });

  it('filters by member, type and date range on both sources', async () => {
    const h = buildHarness();
    const user = new Types.ObjectId().toHexString();
    await h.service.listHistory({
      user,
      kind: 'compensation',
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-31T23:59:59.999Z',
    });

    const [pipeline] = h.pipelines;
    const range = {
      $gte: new Date('2026-10-01T00:00:00.000Z'),
      $lte: new Date('2026-10-31T23:59:59.999Z'),
    };
    expect(pipeline[0]).toEqual({
      $match: {
        type: 'credit',
        partner_reversal: { $exists: false },
        user_id: new Types.ObjectId(user),
        createdAt: range,
      },
    });
    const union = stageOf(pipeline, '$unionWith')[0].$unionWith as {
      pipeline: Stage[];
    };
    expect(union.pipeline[0]).toEqual({
      $match: {
        offer_name: 'reward_conversion_quest',
        conversion_status: { $ne: 'quarantined' },
        user_id: new Types.ObjectId(user),
        datetime_conversion: range,
      },
    });
    expect(pipeline).toContainEqual({
      $match: { reward_kind: 'compensation' },
    });
  });

  it('keeps a country admin to members of their markets', async () => {
    const h = buildHarness();
    await h.service.listHistory({}, TH_ACCESS);
    // TH is the home market, so members with no market fold in, exactly as
    // every other scoped list reads them.
    expect(h.pipelines[0]).toContainEqual({
      $match: { 'member.market': { $in: ['TH', null] } },
    });
  });

  it('refuses a country admin asking for an out-of-scope member', async () => {
    const h = buildHarness(undefined, { market: 'VN' });
    await expect(
      h.service.listHistory(
        { user: new Types.ObjectId().toHexString() },
        TH_ACCESS,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(h.walletAdjustmentModel.aggregate).not.toHaveBeenCalled();
  });

  it('returns nothing for an empty country assignment', async () => {
    const h = buildHarness();
    await expect(h.service.listHistory({}, EMPTY_ACCESS)).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
    expect(h.walletAdjustmentModel.aggregate).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: 'bonus' }],
    [{ user: 'not-an-id' }],
    [{ from: 'yesterday' }],
    [{ limit: '101' }],
    [{ page: '0' }],
    [{ from: '2026-10-31T00:00:00.000Z', to: '2026-10-01T00:00:00.000Z' }],
  ])('returns 400 for %p', async (query) => {
    const h = buildHarness();
    await expect(h.service.listHistory(query as never)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('maps rows to date, member, type, amount, currency, reason, reference, given by and source id', async () => {
    const userId = new Types.ObjectId();
    const conversionId = new Types.ObjectId();
    const adjustmentId = new Types.ObjectId();
    const h = buildHarness({
      rows: [
        {
          _id: adjustmentId,
          user_id: userId,
          member: { username: 'arun.w', market: 'TH' },
          amount: 50,
          currency: 'THB',
          reward_kind: 'compensation',
          reason: 'Order not tracked',
          reference: 'Shopee #EXAMPLE123',
          given_by: 'Admin A',
          given_at: new Date('2026-10-14T03:00:00Z'),
          source: 'wallet_adjustment',
        },
        {
          _id: conversionId,
          user_id: userId,
          member: { username: 'arun.w', market: 'TH' },
          amount: 46.36,
          currency: 'THB',
          reward_kind: 'prize',
          reason: 'Quest 202609 winner',
          reference: null,
          given_by: null,
          given_at: new Date('2026-09-05T00:00:00Z'),
          source: 'reward_conversion',
        },
      ],
      total: [{ n: 2 }],
    });

    const result = await h.service.listHistory({});

    expect(h.adminActivity.actorLabelsFor).toHaveBeenCalledWith({
      entity_type: 'conversion',
      entity_ids: [String(conversionId)],
      action: 'conversion.reward_granted',
    });
    expect(result).toEqual({
      data: [
        {
          given_at: new Date('2026-10-14T03:00:00Z'),
          user_id: String(userId),
          username: 'arun.w',
          reward_kind: 'compensation',
          amount: 50,
          currency: 'THB',
          reason: 'Order not tracked',
          reference: 'Shopee #EXAMPLE123',
          given_by: 'Admin A',
          source: 'wallet_adjustment',
          source_id: String(adjustmentId),
          status: 'given',
        },
        {
          given_at: new Date('2026-09-05T00:00:00Z'),
          user_id: String(userId),
          username: 'arun.w',
          reward_kind: 'prize',
          amount: 46.36,
          currency: 'THB',
          reason: 'Quest 202609 winner',
          reference: null,
          given_by: `label-of-${String(conversionId)}`,
          source: 'reward_conversion',
          source_id: String(conversionId),
          status: 'given',
        },
      ],
      meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
    });
  });
});

describe('RewardsController (#3483)', () => {
  it('lets a viewer read the history', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, RewardsController.prototype.listHistory),
    ).toEqual(['viewer']);
  });
});

/**
 * #3504 S2b (BE-12): GET /admin/rewards?status= (packages/contracts
 * admin-v2-rewards.ts, ADMIN_V2_REWARD_HISTORY_STATUSES). No status is
 * `given`, today's read; the others read the later payouts not (yet) paid.
 */
describe('RewardsService.listHistory by status (#3504 S2b)', () => {
  const payoutUnion = (pipeline: Stage[]) =>
    stageOf(pipeline, '$unionWith')
      .map((stage) => stage.$unionWith as { coll: string; pipeline: Stage[] })
      .find((union) => union.coll === 'scheduled_rewards');

  it("no status reads exactly status=given: today's two record shapes, today's sort, and no later payout", async () => {
    const h = buildHarness();
    await h.service.listHistory({});
    await h.service.listHistory({ status: 'given' });

    expect(h.pipelines[1]).toEqual(h.pipelines[0]);
    expect(payoutUnion(h.pipelines[0])).toBeUndefined();
    expect(stageOf(h.pipelines[0], '$unionWith')).toHaveLength(1);
    expect(stageOf(h.pipelines[0], '$sort')).toEqual([
      { $sort: { given_at: -1, _id: -1 } },
    ]);
  });

  it.each(['scheduled', 'cancelled', 'not_given', 'failed'])(
    'status=%s reads only later payouts in that state: no reward record or conversion matches',
    async (status) => {
      const h = buildHarness();
      await h.service.listHistory({ status });

      const [pipeline] = h.pipelines;
      expect(pipeline[0]).toEqual({ $match: { _id: { $in: [] } } });
      const conversions = stageOf(pipeline, '$unionWith')[0].$unionWith as {
        coll: string;
        pipeline: Stage[];
      };
      expect(conversions.coll).toBe('conversions');
      expect(conversions.pipeline[0]).toEqual({
        $match: { _id: { $in: [] } },
      });
      expect(payoutUnion(pipeline)?.pipeline[0]).toEqual({
        $match: { status },
      });
    },
  );

  it('status=all reads the records and every payout state but paid (a paid payout is listed as its record)', async () => {
    const h = buildHarness();
    await h.service.listHistory({ status: 'all' });

    const [pipeline] = h.pipelines;
    expect(pipeline[0]).toEqual({
      $match: { type: 'credit', partner_reversal: { $exists: false } },
    });
    expect(payoutUnion(pipeline)?.pipeline[0]).toEqual({
      $match: {
        status: { $in: ['scheduled', 'cancelled', 'not_given', 'failed'] },
      },
    });
  });

  it('status=scheduled is the next payout first: pay_at, then id, ascending', async () => {
    const h = buildHarness();
    await h.service.listHistory({ status: 'scheduled' });

    expect(stageOf(h.pipelines[0], '$sort')).toEqual([
      { $sort: { pay_at: 1, _id: 1 } },
    ]);
  });

  it.each(['cancelled', 'not_given', 'failed', 'all'])(
    "status=%s is newest first by the row's time (given_at, else pay_at), then id, descending",
    async (status) => {
      const h = buildHarness();
      await h.service.listHistory({ status });

      const [pipeline] = h.pipelines;
      expect(stageOf(pipeline, '$addFields')).toEqual([
        { $addFields: { row_time: { $ifNull: ['$given_at', '$pay_at'] } } },
      ]);
      expect(stageOf(pipeline, '$sort')).toEqual([
        { $sort: { row_time: -1, _id: -1 } },
      ]);
    },
  );

  it("today's filters reach the payouts: the member, the admin who scheduled it and from/to on pay_at; kind and the country scope run after the union", async () => {
    const h = buildHarness();
    const user = new Types.ObjectId().toHexString();
    const admin = new Types.ObjectId().toHexString();
    await h.service.listHistory(
      {
        status: 'scheduled',
        user,
        given_by: admin,
        from: '2026-11-01T00:00:00.000Z',
        to: '2026-11-30T23:59:59.999Z',
        kind: 'prize',
      },
      TH_ACCESS,
    );

    const [pipeline] = h.pipelines;
    expect(payoutUnion(pipeline)?.pipeline[0]).toEqual({
      $match: {
        status: 'scheduled',
        user_id: new Types.ObjectId(user),
        admin_id: admin,
        pay_at: {
          $gte: new Date('2026-11-01T00:00:00.000Z'),
          $lte: new Date('2026-11-30T23:59:59.999Z'),
        },
      },
    });
    const at = (wanted: Stage) =>
      pipeline.findIndex(
        (stage) => JSON.stringify(stage) === JSON.stringify(wanted),
      );
    const unionAt = pipeline.findIndex(
      (stage) =>
        (stage.$unionWith as { coll?: string } | undefined)?.coll ===
        'scheduled_rewards',
    );
    expect(unionAt).toBeGreaterThan(0);
    expect(at({ $match: { reward_kind: 'prize' } })).toBeGreaterThan(unionAt);
    expect(
      at({ $match: { 'member.market': { $in: ['TH', null] } } }),
    ).toBeGreaterThan(unionAt);
  });

  it.each<[string, unknown]>([
    ['paid (a payout state, not a list status)', 'paid'],
    ['in another case', 'Given'],
    ['with a space', ' given'],
    ['empty', ''],
    ['two words in one', 'given,all'],
  ])(
    'a status that is %s > 400 with the contract words, nothing read',
    async (_label, status) => {
      const h = buildHarness();

      await expect(h.service.listHistory({ status })).rejects.toMatchObject({
        status: 400,
        message: ADMIN_V2_REWARD_STATUS_MESSAGE,
      });
      expect(h.walletAdjustmentModel.aggregate).not.toHaveBeenCalled();
    },
  );

  it('a status sent twice (a list) > 400 with the contract words', async () => {
    const h = buildHarness();

    await expect(
      h.service.listHistory({ status: ['given', 'all'] }),
    ).rejects.toMatchObject({
      status: 400,
      message: ADMIN_V2_REWARD_STATUS_MESSAGE,
    });
  });

  it('maps a later payout to its row: given_at null, given by the admin who scheduled it, the amount from minor units, its state and its words', async () => {
    const userId = new Types.ObjectId();
    const waitingId = new Types.ObjectId();
    const cancelledId = new Types.ObjectId();
    const notGivenId = new Types.ObjectId();
    const h = buildHarness({
      rows: [
        {
          _id: waitingId,
          user_id: userId,
          member: { username: 'somchai.k', market: 'TH' },
          amount_minor: 50_050,
          currency: 'THB',
          reward_kind: 'prize',
          reason: 'October quest, 2nd place',
          reference: 'QUEST-OCT-2',
          admin_name: 'Admin A',
          given_at: null,
          source: 'scheduled_reward',
          status: 'scheduled',
          pay_at: new Date('2026-11-05T03:00:00.000Z'),
        },
        {
          _id: cancelledId,
          user_id: userId,
          member: { username: 'somchai.k', market: 'TH' },
          amount_minor: 5_700,
          currency: 'thb',
          reward_kind: 'giveaway',
          reason: 'Launch giveaway',
          reference: null,
          admin_name: 'Admin A',
          given_at: null,
          source: 'scheduled_reward',
          status: 'cancelled',
          pay_at: new Date('2026-11-04T03:00:00.000Z'),
          cancelled_at: new Date('2026-11-03T02:00:00.000Z'),
          cancelled_by: 'krit.n',
          cancel_reason: 'Wrong amount; sent again as 57.00.',
        },
        {
          _id: notGivenId,
          user_id: userId,
          member: {},
          amount_minor: 30_000,
          currency: 'USD',
          reward_kind: 'prize',
          reason: 'Quest winner',
          admin_name: 'Admin B',
          given_at: null,
          source: 'scheduled_reward',
          status: 'not_given',
          not_given_code: 'wallet_frozen',
          pay_at: new Date('2026-11-02T03:00:00.000Z'),
        },
      ],
      total: [{ n: 3 }],
    });

    const result = await h.service.listHistory({ status: 'all' });

    expect(h.adminActivity.actorLabelsFor).not.toHaveBeenCalled();
    expect(result.data).toEqual([
      {
        given_at: null,
        user_id: String(userId),
        username: 'somchai.k',
        reward_kind: 'prize',
        amount: 500.5,
        currency: 'THB',
        reason: 'October quest, 2nd place',
        reference: 'QUEST-OCT-2',
        given_by: 'Admin A',
        source: 'scheduled_reward',
        source_id: String(waitingId),
        status: 'scheduled',
        scheduled_id: String(waitingId),
        pay_at: '2026-11-05T03:00:00.000Z',
      },
      {
        given_at: null,
        user_id: String(userId),
        username: 'somchai.k',
        reward_kind: 'giveaway',
        amount: 57,
        currency: 'THB',
        reason: 'Launch giveaway',
        reference: null,
        given_by: 'Admin A',
        source: 'scheduled_reward',
        source_id: String(cancelledId),
        status: 'cancelled',
        scheduled_id: String(cancelledId),
        pay_at: '2026-11-04T03:00:00.000Z',
        cancelled_at: '2026-11-03T02:00:00.000Z',
        cancelled_by: 'krit.n',
        cancel_reason: 'Wrong amount; sent again as 57.00.',
      },
      {
        given_at: null,
        user_id: String(userId),
        username: null,
        reward_kind: 'prize',
        amount: 300,
        currency: 'USD',
        reason: 'Quest winner',
        reference: null,
        given_by: 'Admin B',
        source: 'scheduled_reward',
        source_id: String(notGivenId),
        status: 'not_given',
        scheduled_id: String(notGivenId),
        pay_at: '2026-11-02T03:00:00.000Z',
        not_given_code: 'wallet_frozen',
      },
    ]);
  });

  it('a reward a later payout paid stays a given row and also carries scheduled_id, pay_at and late; other given rows carry neither', async () => {
    const userId = new Types.ObjectId();
    const paidLaterId = new Types.ObjectId();
    const scheduledId = new Types.ObjectId();
    const givenNowId = new Types.ObjectId();
    const h = buildHarness({
      rows: [
        {
          _id: paidLaterId,
          user_id: userId,
          member: { username: 'somchai.k' },
          amount: 500,
          currency: 'THB',
          reward_kind: 'prize',
          reason: 'October quest, 2nd place',
          reference: null,
          given_by: 'Admin A',
          given_at: new Date('2026-11-03T03:06:00.000Z'),
          source: 'wallet_adjustment',
          scheduled_id: scheduledId,
          pay_at: new Date('2026-11-03T03:00:00.000Z'),
          late: true,
        },
        {
          _id: givenNowId,
          user_id: userId,
          member: { username: 'somchai.k' },
          amount: 50,
          currency: 'THB',
          reward_kind: 'giveaway',
          reason: 'Launch giveaway',
          reference: null,
          given_by: 'Admin A',
          given_at: new Date('2026-11-03T02:00:00.000Z'),
          source: 'wallet_adjustment',
        },
      ],
      total: [{ n: 2 }],
    });

    const result = await h.service.listHistory({});

    expect(result.data).toEqual([
      {
        given_at: new Date('2026-11-03T03:06:00.000Z'),
        user_id: String(userId),
        username: 'somchai.k',
        reward_kind: 'prize',
        amount: 500,
        currency: 'THB',
        reason: 'October quest, 2nd place',
        reference: null,
        given_by: 'Admin A',
        source: 'wallet_adjustment',
        source_id: String(paidLaterId),
        status: 'given',
        scheduled_id: String(scheduledId),
        pay_at: '2026-11-03T03:00:00.000Z',
        late: true,
      },
      {
        given_at: new Date('2026-11-03T02:00:00.000Z'),
        user_id: String(userId),
        username: 'somchai.k',
        reward_kind: 'giveaway',
        amount: 50,
        currency: 'THB',
        reason: 'Launch giveaway',
        reference: null,
        given_by: 'Admin A',
        source: 'wallet_adjustment',
        source_id: String(givenNowId),
        status: 'given',
      },
    ]);
  });

  it("the given rows' projection carries a later payout's fields from the reward record", async () => {
    const h = buildHarness();
    await h.service.listHistory({});

    expect(h.pipelines[0][1]).toMatchObject({
      $project: { scheduled_id: 1, pay_at: 1, late: 1 },
    });
  });

  it('GET /admin/rewards/summary stays paid money only: its read never names scheduled_rewards', () => {
    const periods = bangkokRewardPeriods(new Date('2026-11-03T03:00:00.000Z'));
    for (const countrySet of ['all', ['TH']]) {
      expect(
        JSON.stringify(rewardsSummaryPipeline(periods, countrySet as never)),
      ).not.toContain('scheduled_rewards');
    }
  });
});

/**
 * #3504 S2b: the global pipe over RewardHistoryQueryDto. `status` passes
 * unchanged (today it is "property status should not exist"), so the
 * service answers the contract's one message for any other value.
 */
describe('RewardHistoryQueryDto through the global pipe (#3504 S2b)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const transform = (query: unknown) =>
    pipe.transform(query, {
      type: 'query',
      metatype: RewardHistoryQueryDto,
      data: '',
    });

  it.each(['scheduled', 'all', 'paid', ''])(
    'status %p passes the pipe unchanged, so the service answers it',
    async (status) => {
      const query = (await transform({ status })) as RewardHistoryQueryDto;

      expect(query.status).toBe(status);
    },
  );

  it('a status sent twice passes the pipe as a list, so the service answers the contract words', async () => {
    const query = (await transform({
      status: ['given', 'all'],
    })) as RewardHistoryQueryDto;

    expect(query.status).toEqual(['given', 'all']);
  });

  it('no status stays undefined (the default given)', async () => {
    const query = (await transform({})) as RewardHistoryQueryDto;

    expect(query.status).toBeUndefined();
  });
});
