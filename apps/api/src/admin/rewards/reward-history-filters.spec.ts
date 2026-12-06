import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { ROLES_KEY } from '../roles.decorator';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { RewardHistoryQueryDto, RewardsController } from './rewards.controller';
import { MongoRewardsReadAdapter } from './rewards-read.mongo.adapter';
import { RewardsService } from './rewards.service';

/**
 * #4178: the Given by filter (`given_by`), the one search box (`q`) and the
 * Given by list (`GET /admin/rewards/givers`) of the Rewards history. Same
 * `viewer` role and geo scope as `GET /admin/rewards` (#3483).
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
const ADMIN_ID = 'ab'.repeat(12);
const EMPTY_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};

/** `result` is what `aggregate(...).exec()` resolves to, as with Mongoose. */
function buildHarness(result: unknown[] = [{ rows: [], total: [] }]) {
  const calls: { pipeline: Stage[]; options: unknown }[] = [];
  const walletAdjustmentModel = {
    aggregate: jest.fn((pipeline: Stage[], options?: unknown) => {
      calls.push({ pipeline, options });
      return { exec: async () => result };
    }),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: async () => ({ market: 'TH' }) }),
    })),
  };
  const adminActivity = {
    actorLabelsFor: jest.fn(async () => new Map<string, string>()),
  };
  const service = new RewardsService(
    new MongoRewardsReadAdapter(
      walletAdjustmentModel as never,
      userModel as never,
    ),
    adminActivity as never,
  );
  return { service, calls, walletAdjustmentModel, userModel };
}

const matchOf = (stage: Stage) =>
  (stage.$match ?? {}) as Record<string, unknown>;
const lookupFrom = (stage: Stage) =>
  (stage.$lookup as { from?: string } | undefined)?.from;
const unionOf = (pipeline: Stage[]) =>
  pipeline.find((stage) => '$unionWith' in stage)?.$unionWith as {
    coll: string;
    pipeline: Stage[];
  };
const scopeIndex = (pipeline: Stage[]) =>
  pipeline.findIndex((stage) => 'member.market' in matchOf(stage));
const searchIndex = (pipeline: Stage[]) =>
  pipeline.findIndex((stage) => '$or' in matchOf(stage));

/** The search stage the service must build for an already escaped pattern. */
function searchStage(pattern: string): Stage {
  const like = { $regex: pattern, $options: 'i' };
  return {
    $match: {
      $or: [
        { 'member.username': like },
        { reason: like },
        { reference: like },
        {
          $expr: {
            $regexMatch: {
              input: {
                $convert: {
                  input: '$user_id',
                  to: 'string',
                  onError: '',
                  onNull: '',
                },
              },
              regex: pattern,
              options: 'i',
            },
          },
        },
      ],
    },
  };
}

describe('RewardsService.listHistory filters (#4178)', () => {
  it('given_by keeps the rewards that admin gave, on both record shapes, at their first stage', async () => {
    const h = buildHarness();
    await h.service.listHistory({ given_by: ` ${ADMIN_ID.toUpperCase()} ` });

    const [{ pipeline }] = h.calls;
    expect(pipeline[0]).toEqual({
      $match: {
        type: 'credit',
        partner_reversal: { $exists: false },
        admin_id: ADMIN_ID,
      },
    });
    expect(unionOf(pipeline).pipeline[0]).toEqual({
      $match: {
        offer_name: 'reward_conversion_quest',
        conversion_status: { $ne: 'quarantined' },
        reward_idempotency_actor_id: ADMIN_ID,
      },
    });
  });

  it('q searches the username, the member ID, the reason and the reference as escaped text, after the geo scope', async () => {
    const h = buildHarness();
    await h.service.listHistory({ q: '  Shopee (a+b)*  ' }, TH_ACCESS);

    const [{ pipeline }] = h.calls;
    expect(pipeline).toContainEqual(searchStage('Shopee \\(a\\+b\\)\\*'));
    const memberLookup = pipeline.findIndex(
      (stage) => lookupFrom(stage) === 'users',
    );
    const sort = pipeline.findIndex((stage) => '$sort' in stage);
    expect(memberLookup).toBeGreaterThan(-1);
    expect(scopeIndex(pipeline)).toBeGreaterThan(memberLookup);
    expect(searchIndex(pipeline)).toBeGreaterThan(scopeIndex(pipeline));
    expect(sort).toBeGreaterThan(searchIndex(pipeline));
  });

  it('a whole member ID typed by a country admin is searched only inside their markets, and never answers 403', async () => {
    const h = buildHarness();
    const outside = new Types.ObjectId().toHexString();

    await expect(
      h.service.listHistory({ q: outside }, TH_ACCESS),
    ).resolves.toEqual(EMPTY_PAGE);

    expect(h.userModel.findById).not.toHaveBeenCalled();
    const [{ pipeline }] = h.calls;
    expect(pipeline[scopeIndex(pipeline)]).toEqual({
      $match: { 'member.market': { $in: ['TH', null] } },
    });
    expect(searchIndex(pipeline)).toBeGreaterThan(scopeIndex(pipeline));
  });

  it('given_by and q combine with member, type and dates', async () => {
    const h = buildHarness();
    const user = new Types.ObjectId().toHexString();
    await h.service.listHistory({
      user,
      kind: 'compensation',
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-31T23:59:59.999Z',
      given_by: ADMIN_ID,
      q: 'EXAMPLE123',
    });

    const [{ pipeline }] = h.calls;
    const range = {
      $gte: new Date('2026-10-01T00:00:00.000Z'),
      $lte: new Date('2026-10-31T23:59:59.999Z'),
    };
    expect(pipeline[0]).toEqual({
      $match: {
        type: 'credit',
        partner_reversal: { $exists: false },
        user_id: new Types.ObjectId(user),
        admin_id: ADMIN_ID,
        createdAt: range,
      },
    });
    expect(unionOf(pipeline).pipeline[0]).toEqual({
      $match: {
        offer_name: 'reward_conversion_quest',
        conversion_status: { $ne: 'quarantined' },
        user_id: new Types.ObjectId(user),
        reward_idempotency_actor_id: ADMIN_ID,
        datetime_conversion: range,
      },
    });
    expect(pipeline).toContainEqual({
      $match: { reward_kind: 'compensation' },
    });
    expect(pipeline).toContainEqual(searchStage('EXAMPLE123'));
  });

  it('a blank q and an empty given_by add nothing to the read', async () => {
    const h = buildHarness();
    await h.service.listHistory({});
    await h.service.listHistory({ q: '   ', given_by: '' });

    expect(h.calls[1].pipeline).toEqual(h.calls[0].pipeline);
  });

  it('searches a q of exactly 100 characters', async () => {
    const h = buildHarness();
    await h.service.listHistory({ q: 'x'.repeat(100) });

    expect(h.calls[0].pipeline).toContainEqual(searchStage('x'.repeat(100)));
  });

  it.each([
    ['a space', 'a b'],
    ['a tilde, the last printable ASCII character', 'a~b'],
    ['a no-break space, past the C1 range', 'a\u00a0b'],
    ['Thai letters', 'สมชาย'],
  ])(
    'searches a q with %s inside, which is not a control character',
    async (_label, q) => {
      const h = buildHarness();
      await h.service.listHistory({ q });

      expect(h.calls[0].pipeline).toContainEqual(searchStage(q));
    },
  );

  it.each([
    ['given_by that is not an ID', { given_by: 'not-an-admin-id' }],
    ['given_by of 25 characters', { given_by: `${ADMIN_ID}0` }],
    ['given_by that is not text', { given_by: [ADMIN_ID] }],
    ['q over 100 characters', { q: 'x'.repeat(101) }],
    ['q that is not text', { q: ['a', 'b'] }],
    ['q with a control character', { q: 'a\u0000b' }],
    ['q with U+001F, the last C0 control', { q: 'a\u001fb' }],
    ['q with DEL, U+007F', { q: 'a\u007fb' }],
    ['q with U+009F, the last C1 control', { q: 'a\u009fb' }],
  ])('returns 400 for %s, before any read', async (_label, query) => {
    const h = buildHarness();
    await expect(h.service.listHistory(query as never)).rejects.toThrow(
      BadRequestException,
    );
    expect(h.walletAdjustmentModel.aggregate).not.toHaveBeenCalled();
  });

  it('a refused q is not repeated in the error', async () => {
    const h = buildHarness();
    await expect(
      h.service.listHistory({ q: `arun.w ${'x'.repeat(100)}` }),
    ).rejects.toThrow(/^q must be at most 100 characters$/);
  });

  it('bounds the history read with maxTimeMS', async () => {
    const h = buildHarness();
    await h.service.listHistory({});

    expect(h.calls[0].options).toEqual({ maxTimeMS: 5_000 });
  });
});

describe('RewardsService.listGivers (#4178)', () => {
  const adminLookupOf = (pipeline: Stage[]) =>
    pipeline
      .map((stage) => stage.$lookup as { from?: string; pipeline?: Stage[] })
      .find((lookup) => lookup?.from === 'useradmins');

  it('lists the admins who gave a reward, from both record shapes, bounded', async () => {
    const h = buildHarness([{ id: ADMIN_ID, username: 'arun.w' }]);

    await expect(h.service.listGivers(HQ_ACCESS)).resolves.toEqual({
      data: [{ id: ADMIN_ID, name: 'arun.w' }],
    });

    const [{ pipeline, options }] = h.calls;
    expect(options).toEqual({ maxTimeMS: 5_000 });
    expect(pipeline[0]).toEqual({
      $match: { type: 'credit', partner_reversal: { $exists: false } },
    });
    const union = unionOf(pipeline);
    expect(union.coll).toBe('conversions');
    expect(union.pipeline[0]).toEqual({
      $match: {
        offer_name: 'reward_conversion_quest',
        conversion_status: { $ne: 'quarantined' },
        reward_idempotency_actor_id: { $type: 'string' },
      },
    });
    expect(pipeline).toContainEqual({
      $match: { _id: { $regex: '^[a-f0-9]{24}$', $options: 'i' } },
    });
    expect(pipeline).toContainEqual({ $limit: 200 });
    // Head office reads every market, so no member is looked up.
    expect(pipeline.some((stage) => lookupFrom(stage) === 'users')).toBe(false);
  });

  it('never returns an email', async () => {
    const other = 'cd'.repeat(12);
    const third = 'ef'.repeat(12);
    const h = buildHarness([
      { id: ADMIN_ID, username: 'ploy.k@gogocash.co' },
      { id: other, username: 'arun.w' },
      { id: third, username: '@gogocash.co' },
    ]);

    const result = await h.service.listGivers(HQ_ACCESS);

    expect(result).toEqual({
      data: [
        { id: ADMIN_ID, name: 'ploy.k' },
        { id: other, name: 'arun.w' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('@');
    // The account read projects the username and nothing else.
    expect(adminLookupOf(h.calls[0].pipeline)?.pipeline).toContainEqual({
      $project: { _id: 0, username: 1 },
    });
  });

  it('shows a country admin only the admins who gave rewards to members of their markets', async () => {
    const h = buildHarness([]);
    await h.service.listGivers(TH_ACCESS);

    const [{ pipeline }] = h.calls;
    const memberLookup = pipeline.findIndex(
      (stage) => lookupFrom(stage) === 'users',
    );
    const group = pipeline.findIndex((stage) => '$group' in stage);
    expect(memberLookup).toBeGreaterThan(-1);
    expect(pipeline[scopeIndex(pipeline)]).toEqual({
      $match: { 'member.market': { $in: ['TH', null] } },
    });
    expect(scopeIndex(pipeline)).toBeGreaterThan(memberLookup);
    expect(group).toBeGreaterThan(scopeIndex(pipeline));
  });

  it('returns no admins for an empty country assignment, without reading', async () => {
    const h = buildHarness();
    await expect(h.service.listGivers(EMPTY_ACCESS)).resolves.toEqual({
      data: [],
    });
    expect(h.walletAdjustmentModel.aggregate).not.toHaveBeenCalled();
  });

  it('scopes the Given by list on the rows and members GET /admin/rewards uses', async () => {
    const h = buildHarness([]);
    await h.service.listGivers(TH_ACCESS);
    await h.service.listHistory({}, TH_ACCESS);
    const [givers, history] = h.calls.map((call) => call.pipeline);
    const scopeBlock = (stages: Stage[]) => {
      const start = stages.findIndex((stage) => lookupFrom(stage) === 'users');
      return stages.slice(start, start + 3);
    };
    expect(givers[0]).toEqual(history[0]);
    expect((givers[1].$project as Stage).user_id).toBe(1);
    expect((unionOf(givers).pipeline[1].$project as Stage).user_id).toBe(1);
    expect(unionOf(givers).pipeline[0]).toEqual({
      $match: {
        ...matchOf(unionOf(history).pipeline[0]),
        reward_idempotency_actor_id: { $type: 'string' },
      },
    });
    expect(scopeBlock(givers)).toEqual(scopeBlock(history));
  });

  it('reads the head-office Given by list with exactly these stages', async () => {
    const h = buildHarness([]);
    await h.service.listGivers(HQ_ACCESS);

    const [{ pipeline }] = h.calls;
    expect(pipeline).toEqual([
      { $match: { type: 'credit', partner_reversal: { $exists: false } } },
      { $project: { _id: 0, user_id: 1, giver_id: '$admin_id' } },
      {
        $unionWith: {
          coll: 'conversions',
          pipeline: [
            {
              $match: {
                offer_name: 'reward_conversion_quest',
                conversion_status: { $ne: 'quarantined' },
                reward_idempotency_actor_id: { $type: 'string' },
              },
            },
            {
              $project: {
                _id: 0,
                user_id: 1,
                giver_id: '$reward_idempotency_actor_id',
              },
            },
          ],
        },
      },
      { $group: { _id: '$giver_id' } },
      { $match: { _id: { $regex: '^[a-f0-9]{24}$', $options: 'i' } } },
      {
        $lookup: {
          from: 'useradmins',
          let: {
            giver: {
              $convert: {
                input: '$_id',
                to: 'objectId',
                onError: null,
                onNull: null,
              },
            },
          },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$giver'] } } },
            { $project: { _id: 0, username: 1 } },
          ],
          as: 'admin',
        },
      },
      { $unwind: '$admin' },
      {
        $project: {
          _id: 0,
          id: { $toLower: '$_id' },
          username: '$admin.username',
        },
      },
      { $sort: { username: 1, id: 1 } },
      { $limit: 200 },
    ]);
    // toEqual ignores key order, and $sort orders by its first key first.
    const sort = pipeline.find((stage) => '$sort' in stage)?.$sort as Stage;
    expect(Object.keys(sort)).toEqual(['username', 'id']);
  });
});

describe('RewardsController (#4178)', () => {
  it('lets a viewer read the Given by list', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, RewardsController.prototype.listGivers),
    ).toEqual(['viewer']);
  });

  it('reads the Given by list in the scope of the signed-in admin', async () => {
    const rewardsService = { listGivers: jest.fn(async () => ({ data: [] })) };
    const adminScope = { resolveFromRequest: jest.fn(async () => TH_ACCESS) };
    const controller = new RewardsController(
      rewardsService as never,
      adminScope as never,
    );
    const req = { user: { sub: ADMIN_ID } };

    await controller.listGivers(req as never);

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(rewardsService.listGivers).toHaveBeenCalledWith(TH_ACCESS);
  });

  it('reads the history in the scope of the signed-in admin, so q searches inside it', async () => {
    const rewardsService = { listHistory: jest.fn(async () => EMPTY_PAGE) };
    const adminScope = { resolveFromRequest: jest.fn(async () => TH_ACCESS) };
    const controller = new RewardsController(
      rewardsService as never,
      adminScope as never,
    );
    const req = { user: { sub: ADMIN_ID } };
    const query = { q: 'arun' };

    await controller.listHistory(query as never, req as never);

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(rewardsService.listHistory).toHaveBeenCalledWith(query, TH_ACCESS);
  });

  // #5862 R-L7: these used to answer head office (#4178 review L9); a wiring
  // mistake now refuses instead of opening every market.
  it('refuses the history with 403 when AdminScopeService is not wired, and reads nothing (#5862 R-L7)', async () => {
    const rewardsService = { listHistory: jest.fn(async () => EMPTY_PAGE) };
    const controller = new RewardsController(rewardsService as never);
    const query = { q: 'arun' };

    await expect(controller.listHistory(query as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(rewardsService.listHistory).not.toHaveBeenCalled();
  });

  it('refuses the Given by list with 403 when AdminScopeService is not wired, and reads nothing (#5862 R-L7)', async () => {
    const rewardsService = { listGivers: jest.fn(async () => ({ data: [] })) };
    const controller = new RewardsController(rewardsService as never);

    await expect(controller.listGivers()).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(rewardsService.listGivers).not.toHaveBeenCalled();
  });
});

describe('RewardHistoryQueryDto (#4178)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const transform = (query: Record<string, unknown>) =>
    pipe.transform(query, {
      type: 'query',
      metatype: RewardHistoryQueryDto,
      data: '',
    });

  it('accepts given_by and q next to the other filters', async () => {
    await expect(
      transform({
        page: '1',
        kind: 'prize',
        given_by: ADMIN_ID,
        q: 'Shopee #EXAMPLE123',
      }),
    ).resolves.toMatchObject({ given_by: ADMIN_ID, q: 'Shopee #EXAMPLE123' });
  });

  it.each([[{}], [{ page: '2', limit: '20' }]])(
    'accepts %p without given_by or q, as every request before #4178 did',
    async (query) => {
      await expect(transform(query)).resolves.toEqual(query);
    },
  );

  it.each([
    [
      { q: 'x'.repeat(101) },
      'q must be shorter than or equal to 100 characters',
    ],
    [{ q: ['a', 'b'] }, 'q must be a string'],
    [
      { given_by: `${ADMIN_ID}0` },
      'given_by must be shorter than or equal to 24 characters',
    ],
  ])('refuses %p with its own message', async (query, message) => {
    await expect(transform(query)).rejects.toMatchObject({
      response: { message: expect.arrayContaining([message]) },
    });
  });
});
