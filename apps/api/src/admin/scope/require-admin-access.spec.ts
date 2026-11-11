import { ForbiddenException } from '@nestjs/common';

import { RewardsController } from 'src/admin/rewards/rewards.controller';
import { ReferralAttributionRepairController } from 'src/admin/referrals/referral-attribution-repair.controller';
import { WalletsController } from 'src/admin/wallets/wallets.controller';
import { PointController } from 'src/point/point.controller';
import { QuestTaskInsightsController } from 'src/point/quest-task-insights.controller';
import { UserController } from 'src/user/user.controller';
import { WithdrawController } from 'src/withdraw/withdraw.controller';

import { HQ_ACCESS } from './admin-geo-scope';
import {
  ADMIN_SCOPE_UNAVAILABLE_MESSAGE,
  requireAdminAccess,
} from './require-admin-access';

/**
 * #5862 R-L7: a controller whose scope service is not wired refuses with 403
 * before its service is called, instead of answering as head office. One case
 * per controller in the founder-locked paths that had the fallback.
 */

/** A controller built with only the fields a route reads; no scope service. */
function unscoped<T>(prototype: T, fields: Record<string, unknown>): T {
  return Object.assign(Object.create(prototype as object), fields) as T;
}

/** A service whose every method is a jest mock that must not be reached. */
function untouched(): Record<string, jest.Mock> {
  return new Proxy({} as Record<string, jest.Mock>, {
    get(target, key: string) {
      target[key] ??= jest.fn();
      return target[key];
    },
  });
}

const req = {
  user: { sub: '64b000000000000000000001', email: 'admin@gogocash.co' },
} as never;

function calledAny(service: Record<string, jest.Mock>): boolean {
  return Object.values(service).some((mock) => mock.mock.calls.length > 0);
}

describe('requireAdminAccess (#5862 R-L7)', () => {
  it('given no scope service > then 403 with the plain message', async () => {
    await expect(requireAdminAccess(undefined, {})).rejects.toEqual(
      new ForbiddenException(ADMIN_SCOPE_UNAVAILABLE_MESSAGE),
    );
  });

  it('given a scope service > then it answers what the service resolves', async () => {
    const resolveFromRequest = jest.fn().mockResolvedValue(HQ_ACCESS);
    await expect(requireAdminAccess({ resolveFromRequest }, req)).resolves.toBe(
      HQ_ACCESS,
    );
    expect(resolveFromRequest).toHaveBeenCalledWith(req);
  });
});

describe('controllers with no scope service refuse (#5862 R-L7)', () => {
  const cases: Array<
    [
      string,
      () => {
        run: () => Promise<unknown>;
        services: Record<string, jest.Mock>[];
      },
    ]
  > = [
    [
      'POST /withdraw/delete-user-data',
      () => {
        const adminMemberErasure = untouched();
        const controller = unscoped(WithdrawController.prototype, {
          adminMemberErasure,
        });
        return {
          run: () =>
            controller.deleteUserData(
              { userId: '64b000000000000000000002' } as never,
              req,
            ),
          services: [adminMemberErasure],
        };
      },
    ],
    [
      'POST /point/admin-create-point',
      () => {
        const pointService = untouched();
        const controller = unscoped(PointController.prototype, {
          pointService,
        });
        return {
          run: () =>
            controller.adminCreatePoint(
              { point_name: 'Bonus', point_amount: 10, user: 'x' } as never,
              req,
              'key-1',
            ),
          services: [pointService],
        };
      },
    ],
    [
      'GET /point/admin-get-quest',
      () => {
        const pointService = untouched();
        const controller = unscoped(PointController.prototype, {
          pointService,
        });
        return {
          run: () => controller.getAdminQuestOpen(req),
          services: [pointService],
        };
      },
    ],
    [
      'GET /quest-tasks/:questId/insights',
      () => {
        const insights = untouched();
        const controller = unscoped(QuestTaskInsightsController.prototype, {
          insights,
        });
        return {
          run: () => controller.getInsights('q1', {} as never, req),
          services: [insights],
        };
      },
    ],
    [
      'GET /admin/rewards/summary',
      () => {
        const rewardsService = untouched();
        const controller = unscoped(RewardsController.prototype, {
          rewardsService,
        });
        return {
          run: () => controller.summary(req),
          services: [rewardsService],
        };
      },
    ],
    [
      'POST /admin/wallets/:userId/adjust',
      () => {
        const walletsService = untouched();
        const controller = unscoped(WalletsController.prototype, {
          walletsService,
        });
        return {
          run: () =>
            controller.adjust(
              '64b000000000000000000002',
              {
                type: 'credit',
                amount: 1,
                currency: 'THB',
                reason: 'x',
              } as never,
              req,
              'key-1',
            ),
          services: [walletsService],
        };
      },
    ],
    [
      'GET /user (admin member list)',
      () => {
        const userService = untouched();
        const adminActivity = untouched();
        const controller = unscoped(UserController.prototype, {
          userService,
          adminActivity,
        });
        return {
          run: () => controller.findAll(10, 1, undefined, undefined, req),
          services: [userService, adminActivity],
        };
      },
    ],
    [
      'GET /user/balance/me/mycashback/admin/:id',
      () => {
        const userService = untouched();
        const adminActivity = untouched();
        const controller = unscoped(UserController.prototype, {
          userService,
          adminActivity,
        });
        return {
          run: () =>
            controller.balanceMyCashbackAdmin('64b000000000000000000002', req),
          services: [userService, adminActivity],
        };
      },
    ],
    [
      'GET /admin/referrals/:friendId/attribution-repairs',
      () => {
        const repairs = untouched();
        const controller = unscoped(
          ReferralAttributionRepairController.prototype,
          { repairs },
        );
        return {
          run: () => controller.history('64b000000000000000000002', req),
          services: [repairs],
        };
      },
    ],
  ];

  it.each(cases)(
    '%s > given no scope service > then 403 and the service is never called',
    async (_route, build) => {
      const { run, services } = build();
      await expect(Promise.resolve().then(run)).rejects.toEqual(
        new ForbiddenException(ADMIN_SCOPE_UNAVAILABLE_MESSAGE),
      );
      for (const service of services) expect(calledAny(service)).toBe(false);
    },
  );
});
