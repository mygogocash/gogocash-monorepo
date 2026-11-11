import { RewardGiveController } from 'src/admin/rewards/reward-give.controller';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { WalletsController } from 'src/admin/wallets/wallets.controller';
import { PointController } from 'src/point/point.controller';
import { WithdrawController } from 'src/withdraw/withdraw.controller';

/**
 * #5862 R-M1: every admin credit route hands its service the admin's sign-in
 * email (`requireMoneyApprovalActor`), the one AuthAdminGuard read from the
 * database, so the writer can refuse a credit to the admin's own member
 * account. A route that passed `requireAdminActor` would carry no email, and a
 * blank email never matches: the refusal would be off without a sound.
 */

const ADMIN_ID = '64b000000000000000005862';
const EMAIL = 'owner@gogocash.co';
const req = {
  user: { sub: ADMIN_ID, username: 'owner', email: EMAIL, role: 'superadmin' },
} as never;
const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };
const MEMBER = '64b000000000000000000002';

function controller<T>(prototype: T, fields: Record<string, unknown>): T {
  return Object.assign(Object.create(prototype as object), fields) as T;
}

const withEmail = expect.objectContaining({ id: ADMIN_ID, email: EMAIL });

describe('admin credit routes pass the admin email to the writer (#5862 R-M1)', () => {
  it('POST /admin/wallets/:userId/adjust', async () => {
    const walletsService = { adjust: jest.fn(async () => ({})) };
    await controller(WalletsController.prototype, {
      walletsService,
      adminScope: scope,
    }).adjust(
      MEMBER,
      { type: 'credit', amount: 1, currency: 'THB', reason: 'x' } as never,
      req,
      'key-1',
    );
    expect(walletsService.adjust).toHaveBeenCalledWith(
      MEMBER,
      expect.anything(),
      withEmail,
      'key-1',
      HQ_ACCESS,
    );
  });

  it('POST /admin/wallets/cashback-request/:conversionId (approve)', async () => {
    const walletsService = {
      resolveCashbackRequest: jest.fn(async () => ({})),
    };
    await controller(WalletsController.prototype, {
      walletsService,
      adminScope: scope,
    }).resolveCashbackRequest('4242', { action: 'approve' } as never, req);
    expect(walletsService.resolveCashbackRequest).toHaveBeenCalledWith(
      '4242',
      expect.anything(),
      withEmail,
      HQ_ACCESS,
    );
  });

  it('POST /point/admin-create-point', async () => {
    const pointService = { adminCreatePoint: jest.fn(async () => ({})) };
    await controller(PointController.prototype, {
      pointService,
      adminScope: scope,
    }).adminCreatePoint({ user: MEMBER } as never, req, 'key-1');
    expect(pointService.adminCreatePoint).toHaveBeenCalledWith(
      expect.anything(),
      withEmail,
      'key-1',
      HQ_ACCESS,
    );
  });

  it('POST /admin/rewards/give', async () => {
    const rewardList = { give: jest.fn(async () => ({})) };
    await controller(RewardGiveController.prototype, {
      rewardList,
      adminScope: scope,
    }).give(req, { rows: [] } as never, ADMIN_ID);
    expect(rewardList.give).toHaveBeenCalledWith([], withEmail, HQ_ACCESS);
  });

  it('POST /withdraw/create-conversion-reward', async () => {
    const withdrawService = {
      createConversionReward: jest.fn(async () => ({})),
    };
    await controller(WithdrawController.prototype, {
      withdrawService,
      adminScope: scope,
    }).createConversionReward(
      req,
      { user: MEMBER } as never,
      'key-1',
      ADMIN_ID,
    );
    expect(withdrawService.createConversionReward).toHaveBeenCalledWith(
      expect.anything(),
      'key-1',
      withEmail,
      HQ_ACCESS,
    );
  });

  it('POST /withdraw/distribute-quest-rank', async () => {
    const withdrawService = { distributeQuestRank: jest.fn(async () => ({})) };
    await controller(WithdrawController.prototype, {
      withdrawService,
      adminScope: scope,
    }).distributeQuestRank(req, { user: MEMBER } as never, 'key-1', ADMIN_ID);
    expect(withdrawService.distributeQuestRank).toHaveBeenCalledWith(
      expect.anything(),
      'key-1',
      withEmail,
      HQ_ACCESS,
    );
  });
});
