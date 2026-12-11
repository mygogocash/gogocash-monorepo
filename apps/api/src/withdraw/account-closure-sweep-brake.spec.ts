import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import { rejectPendingAccountClosurePayout } from './account-closure-payout-cancel';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { WithdrawalsBrakeError } from './withdraw-gate';

/**
 * #6758: the closure payout sweep of the daily deletion run is a worker job
 * (CRON_ENABLED owner) that rejects unsent closure payouts and gives their
 * reservations back. It now honours the master brake in its own process:
 * read when the sweep starts, before each member, and as the last step of
 * each reject's transaction. The member's own cancel (an API route) is not
 * braked, as the admin reject on the API is not.
 *
 * The rollback of a reject stopped mid-way is proven on a real replica set in
 * account-closure-sweep-brake.mongo.spec.ts.
 */

const MEMBER_A = '64b0000000000000000a6758';
const MEMBER_B = '64b0000000000000000b6758';
const WITHDRAW_ID = '64b0000000000000000c6758';

const rejected = {
  kind: 'rejected' as const,
  withdrawId: WITHDRAW_ID,
  companions: 0,
};

function arrangeSweep(memberIds: readonly string[]) {
  const withdrawModel = {
    distinct: jest.fn().mockReturnValue({
      exec: jest
        .fn()
        .mockResolvedValue(memberIds.map((id) => new Types.ObjectId(id))),
    }),
  };
  const userModel = {
    find: jest.fn().mockReturnValue({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue(
            memberIds.map((id) => ({ _id: new Types.ObjectId(id) })),
          ),
      }),
    }),
  };
  const withdrawService = {
    rejectAccountClosurePayoutOnCancel: jest.fn().mockResolvedValue(rejected),
  };
  const unused = {} as never;
  const service = new AccountClosurePayoutService(
    // #6405 Part 20b: the sweep's read goes through the port's adapter.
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

function logSpies() {
  return {
    log: jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined),
    warn: jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined),
    error: jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined),
  };
}

const lines = (spy: jest.SpyInstance) =>
  spy.mock.calls.map((call) => String(call[0]));

describe('closure payout sweep under the withdrawal brake (#6758)', () => {
  const saved = process.env.WITHDRAWALS_ENABLED;

  beforeEach(() => {
    delete process.env.WITHDRAWALS_ENABLED;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = saved;
    jest.restoreAllMocks();
  });

  it('given WITHDRAWALS_ENABLED=false when the daily run starts > then the sweep reads nothing, rejects nothing, and logs one line naming the brake', async () => {
    process.env.WITHDRAWALS_ENABLED = 'false';
    const { service, withdrawModel, userModel, withdrawService } = arrangeSweep(
      [MEMBER_A, MEMBER_B],
    );
    const logs = logSpies();

    await expect(service.sweepCancelledDeletions()).resolves.toEqual({
      found: 0,
      rejected: 0,
      kept: 0,
      failed: 0,
    });

    expect(withdrawModel.distinct).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
    expect(
      withdrawService.rejectAccountClosurePayoutOnCancel,
    ).not.toHaveBeenCalled();
    expect(lines(logs.warn)).toEqual([
      'account_closure_payout sweep skipped WITHDRAWALS_ENABLED=false',
    ]);
    expect(logs.log).not.toHaveBeenCalled();
    expect(logs.error).not.toHaveBeenCalled();
  });

  it('given the brake is set after the first reject committed > then the next member is never tried, and one line names the brake with the counts so far', async () => {
    const { service, withdrawService } = arrangeSweep([MEMBER_A, MEMBER_B]);
    withdrawService.rejectAccountClosurePayoutOnCancel.mockImplementationOnce(
      async () => {
        // Between two members: the first reject is done.
        process.env.WITHDRAWALS_ENABLED = 'false';
        return rejected;
      },
    );
    const logs = logSpies();

    await expect(service.sweepCancelledDeletions()).resolves.toEqual({
      found: 2,
      rejected: 1,
      kept: 0,
      failed: 0,
    });

    expect(
      withdrawService.rejectAccountClosurePayoutOnCancel.mock.calls,
    ).toEqual([[MEMBER_A, 'daily_sweep']]);
    expect(lines(logs.log)).toEqual([
      `account_closure_payout cancelled source=daily_sweep userRef=${MEMBER_A.slice(-6)}`,
    ]);
    expect(lines(logs.warn)).toEqual([
      'account_closure_payout sweep stopped WITHDRAWALS_ENABLED=false found=2 rejected=1 kept=0 failed=0',
    ]);
    expect(logs.error).not.toHaveBeenCalled();
  });

  it('given a reject ends on the brake inside its transaction > then the sweep stops there, the member is not counted as failed, and one line names the brake', async () => {
    const { service, withdrawService } = arrangeSweep([MEMBER_A, MEMBER_B]);
    withdrawService.rejectAccountClosurePayoutOnCancel.mockRejectedValueOnce(
      new WithdrawalsBrakeError(),
    );
    const logs = logSpies();

    await expect(service.sweepCancelledDeletions()).resolves.toEqual({
      found: 2,
      rejected: 0,
      kept: 0,
      failed: 0,
    });

    expect(
      withdrawService.rejectAccountClosurePayoutOnCancel,
    ).toHaveBeenCalledTimes(1);
    expect(lines(logs.warn)).toEqual([
      'account_closure_payout sweep stopped WITHDRAWALS_ENABLED=false found=2 rejected=0 kept=0 failed=0',
    ]);
    expect(logs.error).not.toHaveBeenCalled();
    expect(logs.log).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'true', 'FALSE', ' false', '0'])(
    'given WITHDRAWALS_ENABLED=%j > then the sweep rejects every member as today',
    async (raw) => {
      if (raw === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = raw;
      const { service, withdrawService } = arrangeSweep([MEMBER_A, MEMBER_B]);
      const logs = logSpies();

      await expect(service.sweepCancelledDeletions()).resolves.toEqual({
        found: 2,
        rejected: 2,
        kept: 0,
        failed: 0,
      });

      expect(
        withdrawService.rejectAccountClosurePayoutOnCancel.mock.calls,
      ).toEqual([
        [MEMBER_A, 'daily_sweep'],
        [MEMBER_B, 'daily_sweep'],
      ]);
      expect(lines(logs.log)).toContain(
        'account_closure_payout sweep found=2 rejected=2 kept=0 failed=0',
      );
      expect(logs.warn).not.toHaveBeenCalled();
    },
  );
});

type Doc = Record<string, unknown>;

/**
 * A stand-in for the reject's models: one unsent closure payout and the member
 * whose deletion was cancelled. Its transaction runs the work once and records
 * whether the work threw, which is what makes the driver abort.
 */
function arrangeReject() {
  const payout: Doc = {
    _id: new Types.ObjectId(WITHDRAW_ID),
    user_id: new Types.ObjectId(MEMBER_A),
    idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
    status: 'pending',
  };
  const member: Doc = {
    _id: new Types.ObjectId(MEMBER_A),
    deletion_requested_at: null,
    anonymized_at: null,
    withdraw_lock_seq: 0,
  };
  const chain = <T>(value: () => T) => {
    const q = {
      session: () => q,
      lean: () => q,
      exec: async () => value(),
    };
    return q;
  };
  const withdrawModel = {
    findOneAndUpdate: jest.fn((_filter: Doc, update: { $set: Doc }) =>
      chain(() => {
        Object.assign(payout, update.$set);
        return { ...payout };
      }),
    ),
    find: jest.fn((filter: Doc) =>
      chain(() => ('parent_withdraw_id' in filter ? [] : [{ ...payout }])),
    ),
    updateMany: jest.fn(() => chain(() => ({ matchedCount: 0 }))),
  };
  const userModel = {
    findOneAndUpdate: jest.fn(() =>
      chain(() => {
        member.withdraw_lock_seq = Number(member.withdraw_lock_seq) + 1;
        return { _id: member._id };
      }),
    ),
  };
  const nothing = () => ({ exec: async () => null });
  const adminActivity = { appendRequiredInTx: jest.fn(async () => undefined) };
  const transaction: { threw?: unknown } = {};
  const endSession = jest.fn(async () => undefined);
  const connection = {
    startSession: jest.fn(async () => ({
      withTransaction: async (work: () => Promise<unknown>) => {
        try {
          return await work();
        } catch (error) {
          transaction.threw = error;
          throw error;
        }
      },
      endSession,
    })),
  };
  const reject = (source: 'cancel' | 'daily_sweep') =>
    rejectPendingAccountClosurePayout(
      {
        // #6405 Part 20b: the cancel reads and writes through the port's
        // adapter, in one TransactionPort run, over the stand-ins above.
        store: new MongoAccountClosurePayoutAdapter(
          userModel as never,
          withdrawModel as never,
          {} as never,
        ),
        transactions: new MongoTransactionAdapter(connection as never),
        adminActivity,
        goGoPassBenefitRedemptionModel: { findOneAndDelete: jest.fn(nothing) },
        withdrawFeeCouponRedemptionModel: {
          findOneAndDelete: jest.fn(nothing),
        },
        withdrawFeeCouponModel: { updateOne: jest.fn() },
      } as never,
      MEMBER_A,
      source,
    );
  return {
    reject,
    payout,
    withdrawModel,
    userModel,
    adminActivity,
    transaction,
    endSession,
  };
}

describe('the closure payout reject under the withdrawal brake (#6758)', () => {
  const saved = process.env.WITHDRAWALS_ENABLED;

  beforeEach(() => {
    delete process.env.WITHDRAWALS_ENABLED;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = saved;
  });

  it("daily_sweep: given the brake is set while the reject runs > then the transaction's last step throws WithdrawalsBrakeError, after every write, so the driver aborts it", async () => {
    const w = arrangeReject();
    w.adminActivity.appendRequiredInTx.mockImplementationOnce(async () => {
      process.env.WITHDRAWALS_ENABLED = 'false';
    });

    await expect(w.reject('daily_sweep')).rejects.toThrow(
      WithdrawalsBrakeError,
    );

    // The work of the transaction threw (the driver aborts on that), and only
    // after the last write of the reject was sent.
    expect(w.transaction.threw).toBeInstanceOf(WithdrawalsBrakeError);
    expect(w.userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(w.withdrawModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(w.adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(1);
    expect(w.endSession).toHaveBeenCalledTimes(1);
  });

  it("cancel (the member's own, on the API): given the brake is set > then it rejects as today; only the daily sweep reads the brake", async () => {
    process.env.WITHDRAWALS_ENABLED = 'false';
    const w = arrangeReject();

    await expect(w.reject('cancel')).resolves.toMatchObject({
      kind: 'rejected',
    });

    expect(w.payout.status).toBe('rejected');
    expect(w.transaction.threw).toBeUndefined();
  });

  it.each([undefined, '', 'true', 'FALSE', ' false', '0'])(
    'daily_sweep: given WITHDRAWALS_ENABLED=%j > then it rejects as today',
    async (raw) => {
      if (raw === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = raw;
      const w = arrangeReject();

      await expect(w.reject('daily_sweep')).resolves.toMatchObject({
        kind: 'rejected',
      });

      expect(w.payout.status).toBe('rejected');
      expect(w.transaction.threw).toBeUndefined();
    },
  );
});
