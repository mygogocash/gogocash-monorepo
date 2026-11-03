import 'reflect-metadata';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { RewardGiveDto } from './dto/reward-give.dto';
import { RewardGiveController } from './reward-give.controller';

function setup() {
  const rewardList = {
    give: jest.fn().mockResolvedValue({
      results: [],
      counts: { paid: 0, scheduled: 0, not_given: 0 },
    }),
  };
  const adminScope = {
    resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
  };
  const controller = new RewardGiveController(
    rewardList as never,
    adminScope as never,
  );
  const req = {
    user: { sub: 'admin-7', username: 'Admin A', role: 'superadmin' },
  };
  return { rewardList, adminScope, controller, req };
}

describe('POST /admin/rewards/give controller (#3504 S1)', () => {
  it.each([undefined, '', 'admin-8', 'x'.repeat(129)])(
    'X-Expected-Admin-Id %p > 409 ADMIN_ACTOR_PRECONDITION_FAILED before the switch or the service',
    async (header) => {
      const { controller, req, rewardList, adminScope } = setup();
      const body = Object.assign(new RewardGiveDto(), { rows: [] });

      await expect(
        controller.give(req as never, body, header),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'ADMIN_ACTOR_PRECONDITION_FAILED' },
      });
      expect(rewardList.give).not.toHaveBeenCalled();
      expect(adminScope.resolveFromRequest).not.toHaveBeenCalled();
    },
  );

  it('passes the rows, the signed-in admin and the resolved access to the service', async () => {
    const { controller, req, rewardList, adminScope } = setup();
    const rows = [{ key: 'k-1' }];

    await controller.give(
      req as never,
      Object.assign(new RewardGiveDto(), { rows }),
      'admin-7',
    );

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(rewardList.give).toHaveBeenCalledWith(
      rows,
      { id: 'admin-7', label: 'Admin A', role: 'superadmin' },
      HQ_ACCESS,
    );
  });

  it('a body without rows reaches the service as undefined, so the list check answers it', async () => {
    const { controller, req, rewardList } = setup();

    await controller.give(req as never, new RewardGiveDto(), 'admin-7');

    expect(rewardList.give).toHaveBeenCalledWith(
      undefined,
      expect.anything(),
      HQ_ACCESS,
    );
  });

  it('answers 200, not 201: rows can differ', () => {
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        RewardGiveController.prototype.give,
      ),
    ).toBe(200);
  });
});
