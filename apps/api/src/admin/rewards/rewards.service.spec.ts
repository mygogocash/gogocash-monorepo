import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import { ROLES_KEY } from '../roles.decorator';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import { RewardsController } from './rewards.controller';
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
    walletAdjustmentModel as never,
    userModel as never,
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
