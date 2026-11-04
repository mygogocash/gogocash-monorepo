import 'reflect-metadata';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { ValidationPipe } from '@nestjs/common';
import { ADMIN_V2_REWARD_ACTOR_MESSAGE } from '@gogocash/contracts';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { RewardCancelDto } from './dto/reward-cancel.dto';
import { RewardGiveDto } from './dto/reward-give.dto';
import { RewardKeyReleaseDto } from './dto/reward-key-release.dto';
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
  const rewardCancel = {
    cancel: jest.fn().mockResolvedValue({ status: 'cancelled' }),
  };
  const rewardKeyRelease = {
    release: jest.fn().mockResolvedValue({ key: 'admin-reward:k' }),
  };
  const controller = new RewardGiveController(
    rewardList as never,
    adminScope as never,
    rewardCancel as never,
    rewardKeyRelease as never,
  );
  const req = {
    user: { sub: 'admin-7', username: 'Admin A', role: 'superadmin' },
  };
  return {
    rewardList,
    adminScope,
    rewardCancel,
    rewardKeyRelease,
    controller,
    req,
  };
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
        response: {
          code: 'ADMIN_ACTOR_PRECONDITION_FAILED',
          message: ADMIN_V2_REWARD_ACTOR_MESSAGE,
        },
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

/**
 * #3504 S2 C0 (S1 review LOW-1(c)): the global pipe over RewardGiveDto. A
 * body key other than `rows` is the contract's first 400, and the rows stay
 * plain objects, so the contract's own row check sees exactly the keys sent.
 */
describe('RewardGiveDto through the global pipe (#3504 S1 review LOW-1(c))', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const transform = (body: unknown) =>
    pipe.transform(body, { type: 'body', metatype: RewardGiveDto, data: '' });
  const sent = {
    key: 'k-1',
    user: '665f0c0ffee00000000000a1',
    reward_kind: 'prize',
    reason: 'October quest, 2nd place',
    amount: '500.00',
    currency: 'THB',
    extra: 1,
  };

  it('a body key other than rows > 400 "property extra should not exist"', async () => {
    await expect(transform({ rows: [], extra: 1 })).rejects.toMatchObject({
      status: 400,
      response: { message: ['property extra should not exist'] },
    });
  });

  it('a row with an unknown field passes the pipe with its keys unchanged, so the contract names it', async () => {
    const body = (await transform({ rows: [sent] })) as RewardGiveDto;

    expect(body.rows).toEqual([sent]);
    expect(Object.keys((body.rows as Record<string, unknown>[])[0])).toEqual(
      Object.keys(sent),
    );
  });
});

/**
 * #3504 S2b (BE-12): cancel a later payout before it pays,
 * POST /admin/rewards/scheduled/:id/cancel. The give's guard and header
 * check; head office, the id, the reason and the state are the service's.
 */
describe('POST /admin/rewards/scheduled/:id/cancel controller (#3504 S2b)', () => {
  const ID = '665f0c0ffee0e00000000001';

  it.each([undefined, '', 'admin-8', 'x'.repeat(129)])(
    'X-Expected-Admin-Id %p > 409 ADMIN_ACTOR_PRECONDITION_FAILED before head office or the service',
    async (header) => {
      const { controller, req, rewardCancel, adminScope } = setup();
      const body = Object.assign(new RewardCancelDto(), {
        reason: 'Wrong amount',
      });

      await expect(
        controller.cancel(req as never, ID, body, header),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'ADMIN_ACTOR_PRECONDITION_FAILED',
          message: ADMIN_V2_REWARD_ACTOR_MESSAGE,
        },
      });
      expect(rewardCancel.cancel).not.toHaveBeenCalled();
      expect(adminScope.resolveFromRequest).not.toHaveBeenCalled();
    },
  );

  it('passes the id, the reason as sent, the signed-in admin and the resolved access to the service, and answers its row', async () => {
    const { controller, req, rewardCancel, adminScope } = setup();

    const answer = await controller.cancel(
      req as never,
      ID,
      Object.assign(new RewardCancelDto(), { reason: ' Wrong amount ' }),
      'admin-7',
    );

    expect(answer).toEqual({ status: 'cancelled' });
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(rewardCancel.cancel).toHaveBeenCalledWith(
      ID,
      ' Wrong amount ',
      { id: 'admin-7', label: 'Admin A', role: 'superadmin' },
      HQ_ACCESS,
    );
  });

  it('a body without reason reaches the service as undefined, so the reason check answers it', async () => {
    const { controller, req, rewardCancel } = setup();

    await controller.cancel(req as never, ID, new RewardCancelDto(), 'admin-7');

    expect(rewardCancel.cancel).toHaveBeenCalledWith(
      ID,
      undefined,
      expect.anything(),
      HQ_ACCESS,
    );
  });

  it('answers 200, not 201', () => {
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        RewardGiveController.prototype.cancel,
      ),
    ).toBe(200);
  });
});

/**
 * #3504 S2b: the global pipe over RewardCancelDto. A body key other than
 * `reason` is refused; any reason passes unchanged, so the service answers
 * the contract's single message.
 */
describe('RewardCancelDto through the global pipe (#3504 S2b)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const transform = (body: unknown) =>
    pipe.transform(body, { type: 'body', metatype: RewardCancelDto, data: '' });

  it('a body key other than reason > 400 "property extra should not exist"', async () => {
    await expect(
      transform({ reason: 'Wrong amount', extra: 1 }),
    ).rejects.toMatchObject({
      status: 400,
      response: { message: ['property extra should not exist'] },
    });
  });

  it.each<[string, unknown]>([
    ['a number', 42],
    ['empty', ''],
    ['blank', '   '],
    ['201 characters', 'x'.repeat(201)],
  ])(
    'a reason that is %s passes the pipe unchanged, so the service answers the contract words',
    async (_label, reason) => {
      const body = (await transform({ reason })) as RewardCancelDto;

      expect(body.reason).toBe(reason);
    },
  );

  it('an empty body passes with reason undefined (an own property: read it with === undefined)', async () => {
    const body = (await transform({})) as RewardCancelDto;

    expect(body.reason).toBeUndefined();
  });
});

/**
 * #5484: POST /admin/rewards/key-release. The give's order: the actor header
 * (409, before anything is read), then the resolved access, then the service
 * with the key, the reason and the signed-in admin. 200.
 */
describe('POST /admin/rewards/key-release controller (#5484)', () => {
  it.each([undefined, '', 'admin-8', 'x'.repeat(129)])(
    'X-Expected-Admin-Id %p > 409 ADMIN_ACTOR_PRECONDITION_FAILED before the service',
    async (header) => {
      const { controller, req, rewardKeyRelease, adminScope } = setup();
      const body = Object.assign(new RewardKeyReleaseDto(), {
        key: 'admin-reward:k',
        reason: 'Closed account',
      });

      await expect(
        controller.releaseKey(req as never, body, header),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'ADMIN_ACTOR_PRECONDITION_FAILED',
          message: ADMIN_V2_REWARD_ACTOR_MESSAGE,
        },
      });
      expect(rewardKeyRelease.release).not.toHaveBeenCalled();
      expect(adminScope.resolveFromRequest).not.toHaveBeenCalled();
    },
  );

  it('passes the key, the reason, the signed-in admin and the resolved access to the service', async () => {
    const { controller, req, rewardKeyRelease, adminScope } = setup();

    const answer = await controller.releaseKey(
      req as never,
      Object.assign(new RewardKeyReleaseDto(), {
        key: 'admin-reward:k',
        reason: 'Closed account',
      }),
      'admin-7',
    );

    expect(answer).toEqual({ key: 'admin-reward:k' });
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(rewardKeyRelease.release).toHaveBeenCalledWith(
      'admin-reward:k',
      'Closed account',
      { id: 'admin-7', label: 'Admin A', role: 'superadmin' },
      HQ_ACCESS,
    );
  });

  it('answers 200, not 201', () => {
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        RewardGiveController.prototype.releaseKey,
      ),
    ).toBe(200);
  });
});

/**
 * #5484: the global pipe over RewardKeyReleaseDto. A body key other than
 * `key` and `reason` is refused; any key and reason pass unchanged, so the
 * service answers the contract's own words.
 */
describe('RewardKeyReleaseDto through the global pipe (#5484)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const transform = (body: unknown) =>
    pipe.transform(body, {
      type: 'body',
      metatype: RewardKeyReleaseDto,
      data: '',
    });

  it('a body key other than key and reason > 400 "property user should not exist"', async () => {
    await expect(
      transform({ key: 'k', reason: 'r', user: 'someone-else' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { message: ['property user should not exist'] },
    });
  });

  it.each<[string, unknown, unknown]>([
    ['a blank reason', 'admin-reward:k', '   '],
    ['a reason that is a number', 'admin-reward:k', 42],
    ['a key that is a number', 7, 'Closed account'],
    ['a key with a space', 'admin reward', 'Closed account'],
  ])('%s passes the pipe unchanged', async (_label, key, reason) => {
    const body = (await transform({ key, reason })) as RewardKeyReleaseDto;

    expect(body.key).toBe(key);
    expect(body.reason).toBe(reason);
  });
});
