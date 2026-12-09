import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';

/**
 * #6758, #6405 Part 20b fix round 1: the daily sweep reads the master brake
 * (`WITHDRAWALS_ENABLED=false`) before EACH member, the first included
 * (account-closure-payout.service.ts). account-closure-sweep-brake.spec.ts
 * sets the brake before the listing, where the check at the top answers, or
 * after the first reject. These cases set it during the sweep's own listing
 * reads, after the top check and before the first reject, so a loop that
 * skipped its check for the first member would reject that member.
 */

const MEMBER_A = '64b0000000000000000a6758';
const MEMBER_B = '64b0000000000000000b6758';

type ListingRead = 'payout owners (distinct)' | 'members with no deletion';

function arrangeSweep(brakeDuring: ListingRead) {
  const memberIds = [MEMBER_A, MEMBER_B];
  const withdrawModel = {
    distinct: jest.fn().mockReturnValue({
      exec: jest.fn(async () => {
        if (brakeDuring === 'payout owners (distinct)') {
          process.env.WITHDRAWALS_ENABLED = 'false';
        }
        return memberIds.map((id) => new Types.ObjectId(id));
      }),
    }),
  };
  const userModel = {
    find: jest.fn().mockReturnValue({
      lean: () => ({
        exec: jest.fn(async () => {
          if (brakeDuring === 'members with no deletion') {
            process.env.WITHDRAWALS_ENABLED = 'false';
          }
          return memberIds.map((id) => ({ _id: new Types.ObjectId(id) }));
        }),
      }),
    }),
  };
  const withdrawService = {
    rejectAccountClosurePayoutOnCancel: jest.fn().mockResolvedValue({
      kind: 'rejected' as const,
      withdrawId: '64b0000000000000000c6758',
      companions: 0,
    }),
  };
  const unused = {} as never;
  const service = new AccountClosurePayoutService(
    new MongoAccountClosurePayoutAdapter(
      userModel as never,
      withdrawModel as never,
      unused,
    ),
    withdrawService as never,
    unused,
    unused,
  );
  return { service, withdrawModel, userModel, withdrawService };
}

const lines = (spy: jest.SpyInstance) =>
  spy.mock.calls.map((call) => String(call[0]));

describe('closure payout sweep: the brake set during its listing (#6758)', () => {
  const saved = process.env.WITHDRAWALS_ENABLED;

  beforeEach(() => {
    delete process.env.WITHDRAWALS_ENABLED;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = saved;
    jest.restoreAllMocks();
  });

  it.each<ListingRead>([
    'payout owners (distinct)',
    'members with no deletion',
  ])(
    'given the brake is set while the sweep lists (%s), before the first reject > then no member is rejected, and one line names the brake with found=2',
    async (brakeDuring) => {
      const { service, withdrawModel, userModel, withdrawService } =
        arrangeSweep(brakeDuring);
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(service.sweepCancelledDeletions()).resolves.toEqual({
        found: 2,
        rejected: 0,
        kept: 0,
        failed: 0,
      });

      // The top check passed (the brake was not yet set), and both listing
      // reads ran once: the brake came after the start of the sweep.
      expect(withdrawModel.distinct).toHaveBeenCalledTimes(1);
      expect(userModel.find).toHaveBeenCalledTimes(1);
      // Not one reject started, so none can start and roll back.
      expect(
        withdrawService.rejectAccountClosurePayoutOnCancel.mock.calls,
      ).toEqual([]);
      expect(lines(warn)).toEqual([
        'account_closure_payout sweep stopped WITHDRAWALS_ENABLED=false found=2 rejected=0 kept=0 failed=0',
      ]);
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    },
  );
});
