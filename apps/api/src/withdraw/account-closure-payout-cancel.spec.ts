import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  WriteFenceLostError,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';

import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import {
  ACCOUNT_CLOSURE_PAYOUT_CANCEL_ACTOR_ID,
  ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
  findClosurePayoutsOfCancelledDeletions,
  isStrictUnsentClosureStatus,
  rejectPendingAccountClosurePayout,
  selectClosurePayoutForCancel,
} from './account-closure-payout-cancel';

/**
 * #5862 R-L6: cancelling an account deletion rejects the closure payout the
 * request filed while it is still unsent, so asking and then cancelling gives
 * no fee-free withdrawal. An approved or paid one is left alone; none is a
 * no-op; a second cancel writes nothing.
 */

type Doc = Record<string, unknown>;

const MEMBER = '64b0000000000000000a5862';
const PAYOUT = new Types.ObjectId('64b0000000000000000b5862');
const COMPANION = new Types.ObjectId('64b0000000000000000c5862');

/** Mongo semantics for the operators the cancel sends (null matches missing). */
function matches(doc: Doc, filter: Doc): boolean {
  return mongoFilterMatches(doc, filter);
}

/** The member row the reject locks; by default the deletion was cancelled. */
const cancelledMember = (over: Doc = {}): Doc => ({
  _id: new Types.ObjectId(MEMBER),
  deletion_requested_at: null,
  anonymized_at: null,
  withdraw_lock_seq: 0,
  ...over,
});

function world(rows: Doc[], members: Doc[] = [cancelledMember()]) {
  const query = <T>(value: () => T) => {
    const chain = {
      session: () => chain,
      lean: () => chain,
      exec: async () => value(),
    };
    return chain;
  };
  const withdrawModel = {
    rows,
    findOne: jest.fn((filter: Doc) =>
      query(() => {
        const row = rows.find((candidate) => matches(candidate, filter));
        return row ? { ...row } : null;
      }),
    ),
    findOneAndUpdate: jest.fn((filter: Doc, update: { $set: Doc }) =>
      query(() => {
        const row = rows.find((candidate) => matches(candidate, filter));
        if (!row) return null;
        Object.assign(row, update.$set);
        return { ...row };
      }),
    ),
    find: jest.fn((filter: Doc) =>
      query(() =>
        rows
          .filter((candidate) => matches(candidate, filter))
          .map((row) => ({ ...row })),
      ),
    ),
    updateMany: jest.fn((filter: Doc, update: { $set: Doc }) =>
      query(() => {
        const hit = rows.filter((candidate) => matches(candidate, filter));
        for (const row of hit) Object.assign(row, update.$set);
        return { matchedCount: hit.length, modifiedCount: hit.length };
      }),
    ),
  };
  // #5862 review round 1, L-6: the member lock the reject takes before its
  // first write, which only matches while no deletion is pending.
  const userModel = {
    members,
    findOneAndUpdate: jest.fn(
      (filter: Doc, update: { $inc?: Record<string, number> }) =>
        query(() => {
          const row = members.find((candidate) => matches(candidate, filter));
          if (!row) return null;
          for (const [field, by] of Object.entries(update.$inc ?? {})) {
            row[field] = Number(row[field] ?? 0) + by;
          }
          return { _id: row._id };
        }),
    ),
  };
  const nothing = () => ({ exec: async () => null });
  const goGoPassBenefitRedemptionModel = {
    findOneAndDelete: jest.fn(nothing),
  };
  const withdrawFeeCouponRedemptionModel = {
    findOneAndDelete: jest.fn(nothing),
  };
  const withdrawFeeCouponModel = { updateOne: jest.fn() };
  const adminActivity = { appendRequiredInTx: jest.fn(async () => undefined) };
  const endSession = jest.fn(async () => undefined);
  const connection = {
    startSession: jest.fn(async () => ({
      withTransaction: async (work: () => Promise<unknown>) => work(),
      endSession,
    })),
  };
  const cancel = (source?: 'cancel' | 'daily_sweep') =>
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
        goGoPassBenefitRedemptionModel,
        withdrawFeeCouponRedemptionModel,
        withdrawFeeCouponModel,
      } as never,
      MEMBER,
      source,
    );
  return {
    withdrawModel,
    userModel,
    adminActivity,
    goGoPassBenefitRedemptionModel,
    withdrawFeeCouponRedemptionModel,
    endSession,
    cancel,
  };
}

const closurePayout = (status: string, over: Doc = {}): Doc => ({
  _id: PAYOUT,
  user_id: new Types.ObjectId(MEMBER),
  idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  status,
  account_closure_payout: true,
  amount_net: 1234.56,
  withdraw_fee_final: 0,
  ...over,
});

describe('rejectPendingAccountClosurePayout (#5862 R-L6)', () => {
  it.each(['pending', 'awaiting_payout_details'])(
    'given a %s closure payout > then it is rejected with the reason, its reservation is released and one system activity row is written',
    async (status) => {
      const w = world([closurePayout(status)]);

      await expect(w.cancel()).resolves.toEqual({
        kind: 'rejected',
        withdrawId: String(PAYOUT),
        companions: 0,
      });

      expect(w.withdrawModel.rows[0]).toMatchObject({
        status: 'rejected',
        rejection_reason: ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
        // Nothing about the amount or the fee changes.
        amount_net: 1234.56,
        withdraw_fee_final: 0,
      });
      // The compare-and-set names the status it read.
      expect(w.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: PAYOUT, status },
        expect.anything(),
        expect.objectContaining({ session: expect.anything() }),
      );
      expect(
        w.goGoPassBenefitRedemptionModel.findOneAndDelete,
      ).toHaveBeenCalledWith({ withdraw_id: PAYOUT }, expect.anything());
      expect(w.adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(1);
      expect(w.adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'system',
          actor_id: ACCOUNT_CLOSURE_PAYOUT_CANCEL_ACTOR_ID,
          action: 'withdraw.status_changed',
          entity_id: String(PAYOUT),
          metadata: expect.objectContaining({
            from: status,
            to: 'rejected',
            reason: 'account_deletion_cancelled',
          }),
        }),
        expect.anything(),
      );
      expect(
        JSON.stringify(w.adminActivity.appendRequiredInTx.mock.calls),
      ).not.toContain(MEMBER);
      expect(w.endSession).toHaveBeenCalledTimes(1);
    },
  );

  it('given a pending closure payout with a live MyCashback half > then the half is rejected with it', async () => {
    const w = world([
      closurePayout('pending'),
      {
        _id: COMPANION,
        parent_withdraw_id: PAYOUT,
        status: 'pending',
        amount_total: 100,
      },
    ]);

    await expect(w.cancel()).resolves.toMatchObject({
      kind: 'rejected',
      companions: 1,
    });

    expect(w.withdrawModel.rows[1].status).toBe('rejected');
  });

  it('given a MyCashback half already approved > then nothing is rejected (refused, not left half reserved)', async () => {
    const w = world([
      closurePayout('pending'),
      {
        _id: COMPANION,
        parent_withdraw_id: PAYOUT,
        status: 'approved',
      },
    ]);

    await expect(w.cancel()).rejects.toBeInstanceOf(ConflictException);
    expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it.each(['approved', 'paid', 'completed'])(
    'given a %s closure payout > then it is left alone and nothing is written',
    async (status) => {
      const w = world([closurePayout(status)]);

      await expect(w.cancel()).resolves.toEqual({ kind: 'left', status });

      expect(w.withdrawModel.rows[0].status).toBe(status);
      expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(w.withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    },
  );

  it('given no closure payout > then nothing is written', async () => {
    const w = world([
      // Another request of the member's, not the closure payout.
      closurePayout('pending', { idempotency_key: 'member-key-1' }),
    ]);

    await expect(w.cancel()).resolves.toEqual({ kind: 'absent' });

    expect(w.withdrawModel.rows[0].status).toBe('pending');
    expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('given a second cancel > then the rejected payout is not written again', async () => {
    const w = world([closurePayout('pending')]);
    await w.cancel();
    w.adminActivity.appendRequiredInTx.mockClear();
    w.withdrawModel.findOneAndUpdate.mockClear();

    await expect(w.cancel()).resolves.toEqual({
      kind: 'already_released',
      status: 'rejected',
    });

    expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('given the payout moved between the read and the write > then 409 and no activity row', async () => {
    const w = world([closurePayout('pending')]);
    w.withdrawModel.findOneAndUpdate.mockImplementationOnce(
      () =>
        ({
          session: () => ({}),
          lean: () => ({ exec: async () => null }),
        }) as never,
    );

    await expect(w.cancel()).rejects.toBeInstanceOf(ConflictException);
    expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('#5862 L-6: given a cancel > then the member row is locked before the first write, and the activity row names the cancel as its source', async () => {
    const w = world([closurePayout('pending')]);

    await w.cancel();

    expect(w.userModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: new Types.ObjectId(MEMBER),
        deletion_requested_at: null,
        anonymized_at: null,
      },
      { $inc: { withdraw_lock_seq: 1 } },
      expect.objectContaining({ session: expect.anything() }),
    );
    expect(w.userModel.members[0].withdraw_lock_seq).toBe(1);
    expect(w.adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ source: 'cancel' }),
      }),
      expect.anything(),
    );
  });

  it('#5862 L-6: given the daily run takes the payout back > then the activity row names the daily sweep as its source', async () => {
    const w = world([closurePayout('awaiting_payout_details')]);

    await expect(w.cancel('daily_sweep')).resolves.toMatchObject({
      kind: 'rejected',
    });

    expect(w.withdrawModel.rows[0].status).toBe('rejected');
    expect(w.adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          reason: 'account_deletion_cancelled',
          source: 'daily_sweep',
        }),
      }),
      expect.anything(),
    );
  });

  it.each([
    [
      'asked to delete again since',
      { deletion_requested_at: new Date('2026-11-08T03:00:00.000Z') },
    ],
    ['was anonymized since', { anonymized_at: new Date('2026-11-08') }],
  ])(
    '#5862 L-6: given the member %s > then the payout is kept for that deletion: deletion_pending, nothing written',
    async (_label, over) => {
      const w = world([closurePayout('pending')], [cancelledMember(over)]);

      await expect(w.cancel('daily_sweep')).resolves.toEqual({
        kind: 'deletion_pending',
      });

      expect(w.withdrawModel.rows[0].status).toBe('pending');
      expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    },
  );

  // #6358 Part 2 D: the daily sweep's rejects run inside the scheduler write
  // fence (real-Mongo proof: account-closure-sweep-takeover.mongo.spec.ts).
  it('#6358 Part 2 D: inside a write fence > the fence check is the first write, before the member lock', async () => {
    const w = world([closurePayout('pending')]);
    const fence = {
      assertInSession: jest.fn(async () => undefined),
      assertHeld: jest.fn(async () => undefined),
    };

    await expect(
      runWithWriteFence(fence, () => w.cancel('daily_sweep')),
    ).resolves.toMatchObject({ kind: 'rejected' });

    expect(fence.assertInSession).toHaveBeenCalledTimes(1);
    expect(fence.assertInSession).toHaveBeenCalledWith(
      expect.objectContaining({ withTransaction: expect.any(Function) }),
    );
    const [checked] = fence.assertInSession.mock.invocationCallOrder;
    expect(checked).toBeLessThan(
      w.userModel.findOneAndUpdate.mock.invocationCallOrder[0],
    );
    expect(checked).toBeLessThan(
      w.withdrawModel.findOneAndUpdate.mock.invocationCallOrder[0],
    );
    expect(fence.assertHeld).not.toHaveBeenCalled();
  });

  it('#6358 Part 2 D: the write fence refuses > WriteFenceLostError, no member lock, nothing written', async () => {
    const w = world([closurePayout('pending')]);
    const fence = {
      assertInSession: jest.fn(async () => {
        throw new WriteFenceLostError();
      }),
      assertHeld: jest.fn(async () => undefined),
    };

    await expect(
      runWithWriteFence(fence, () => w.cancel('daily_sweep')),
    ).rejects.toThrow(WriteFenceLostError);

    expect(w.userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(w.userModel.members[0].withdraw_lock_seq).toBe(0);
    expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(w.withdrawModel.rows[0].status).toBe('pending');
    expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    expect(w.endSession).toHaveBeenCalledTimes(1);
  });

  // #3113 Call 4: cancelling a re-filed closure payout (account-closure:v1:2)
  // when attempt 1 (account-closure:v1) was rejected or returned.
  describe('re-filed closure payout cancel (#3113 Call 4)', () => {
    const ATTEMPT_2 = new Types.ObjectId('64b0000000000000000d5862');

    it.each(['rejected', 'returned'])(
      'given attempt 1 is %s and attempt 2 is pending > rejects attempt 2 and leaves attempt 1 untouched',
      async (priorStatus) => {
        const w = world([
          closurePayout(priorStatus),
          closurePayout('pending', {
            _id: ATTEMPT_2,
            idempotency_key: 'account-closure:v1:2',
          }),
        ]);

        await expect(w.cancel()).resolves.toEqual({
          kind: 'rejected',
          withdrawId: String(ATTEMPT_2),
          companions: 0,
        });

        expect(w.withdrawModel.rows[0].status).toBe(priorStatus);
        expect(w.withdrawModel.rows[1]).toMatchObject({
          status: 'rejected',
          rejection_reason: ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
        });
      },
    );

    it.each(['approved', 'paid'])(
      'given attempt 1 is rejected and attempt 2 is %s > leaves attempt 2 alone and writes nothing',
      async (status) => {
        const w = world([
          closurePayout('rejected'),
          closurePayout(status, {
            _id: ATTEMPT_2,
            idempotency_key: 'account-closure:v1:2',
          }),
        ]);

        await expect(w.cancel()).resolves.toEqual({ kind: 'left', status });
        expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
      },
    );

    it('given attempt 1 has non-string status ["pending"] > fails closed as left and writes or locks nothing', async () => {
      const w = world([
        closurePayout('rejected', {
          status: ['pending'] as unknown,
        }),
      ]);

      await expect(w.cancel()).resolves.toEqual({
        kind: 'left',
        status: 'pending',
      });
      expect(w.userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given attempt 1 is rejected and attempt 2 is returned > answers already_released for the newest attempt and writes nothing', async () => {
      const w = world([
        closurePayout('rejected'),
        closurePayout('returned', {
          _id: ATTEMPT_2,
          idempotency_key: 'account-closure:v1:2',
        }),
      ]);

      await expect(w.cancel()).resolves.toEqual({
        kind: 'already_released',
        status: 'returned',
      });
      expect(w.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(w.adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('selectClosurePayoutForCancel prioritizes unsent > non-released > newest released', () => {
      const id1 = new Types.ObjectId('64b000000000000000000001');
      const id2 = new Types.ObjectId('64b000000000000000000002');
      const id3 = new Types.ObjectId('64b000000000000000000003');
      expect(selectClosurePayoutForCancel([])).toBeNull();
      expect(
        selectClosurePayoutForCancel([
          {
            _id: id1,
            idempotency_key: 'account-closure:v1',
            status: 'rejected',
          },
          {
            _id: id2,
            idempotency_key: 'account-closure:v1:2',
            status: 'awaiting_payout_details',
          },
        ])?._id,
      ).toEqual(id2);
      expect(
        selectClosurePayoutForCancel([
          {
            _id: id1,
            idempotency_key: 'account-closure:v1',
            status: 'returned',
          },
          { _id: id2, idempotency_key: 'account-closure:v1:2', status: 'paid' },
        ])?._id,
      ).toEqual(id2);
      expect(
        selectClosurePayoutForCancel([
          {
            _id: id1,
            idempotency_key: 'account-closure:v1',
            status: 'rejected',
          },
          {
            _id: id3,
            idempotency_key: 'account-closure:v1:3',
            status: 'returned',
          },
          {
            _id: id2,
            idempotency_key: 'account-closure:v1:2',
            status: 'rejected',
          },
        ])?._id,
      ).toEqual(id3);
      // Status priority overrides newer attempt number:
      // older unsent beats newer released
      expect(
        selectClosurePayoutForCancel([
          {
            _id: id1,
            idempotency_key: 'account-closure:v1',
            status: 'pending',
          },
          {
            _id: id2,
            idempotency_key: 'account-closure:v1:2',
            status: 'returned',
          },
        ])?._id,
      ).toEqual(id1);
      // older non-released (settled or malformed) beats newer released
      expect(
        selectClosurePayoutForCancel([
          { _id: id1, idempotency_key: 'account-closure:v1', status: 'paid' },
          {
            _id: id2,
            idempotency_key: 'account-closure:v1:2',
            status: 'rejected',
          },
        ])?._id,
      ).toEqual(id1);
      expect(
        selectClosurePayoutForCancel([
          {
            _id: id1,
            idempotency_key: 'account-closure:v1',
            status: ['returned'] as unknown,
          },
          {
            _id: id2,
            idempotency_key: 'account-closure:v1:2',
            status: 'rejected',
          },
        ])?._id,
      ).toEqual(id1);
      // real string 'pending' overrides newer malformed ['pending']
      expect(
        selectClosurePayoutForCancel([
          {
            _id: id1,
            idempotency_key: 'account-closure:v1',
            status: 'pending',
          },
          {
            _id: id2,
            idempotency_key: 'account-closure:v1:2',
            status: ['pending'] as unknown,
          },
        ])?._id,
      ).toEqual(id1);
      // isStrictUnsentClosureStatus accepts string unsent statuses and rejects non-strings
      expect(isStrictUnsentClosureStatus(' Pending ')).toBe(true);
      expect(isStrictUnsentClosureStatus(' AWAITING_PAYOUT_DETAILS ')).toBe(
        true,
      );
      expect(isStrictUnsentClosureStatus(['pending'])).toBe(false);
      expect(isStrictUnsentClosureStatus(['awaiting_payout_details'])).toBe(
        false,
      );
      expect(isStrictUnsentClosureStatus({ toString: () => 'pending' })).toBe(
        false,
      );
    });
  });
});

/**
 * #5862 review round 1, L-6: a cancel whose reject failed left the closure
 * payout filed. The daily deletion run finds every member with a still-unsent
 * closure payout whose deletion is no longer pending, so it can take it back.
 */
describe('findClosurePayoutsOfCancelledDeletions (#5862 L-6)', () => {
  function finder(memberIds: Types.ObjectId[], cancelled: Types.ObjectId[]) {
    const withdrawModel = {
      distinct: jest.fn(() => ({ exec: async () => memberIds })),
    };
    const userModel = {
      find: jest.fn((filter: Doc) => ({
        lean: () => ({
          exec: async () => {
            const asked = ((filter._id as { $in: unknown[] }).$in ?? []).map(
              String,
            );
            return cancelled
              .filter((id) => asked.includes(String(id)))
              .map((_id) => ({ _id }));
          },
        }),
      })),
    };
    return { withdrawModel, userModel };
  }

  /** #6405 Part 20b: the sweep's read goes through the port's adapter. */
  const store = (f: ReturnType<typeof finder>) =>
    new MongoAccountClosurePayoutAdapter(
      f.userModel as never,
      f.withdrawModel as never,
      {} as never,
    );

  it('reads the unsent closure payouts, then keeps the members whose deletion is neither pending nor done', async () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const f = finder([a, b], [b]);

    await expect(
      findClosurePayoutsOfCancelledDeletions(store(f)),
    ).resolves.toEqual([b.toHexString()]);

    expect(f.withdrawModel.distinct).toHaveBeenCalledWith('user_id', {
      $or: [
        { idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY },
        {
          idempotency_key: {
            $gte: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:`,
            $lt: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY};`,
          },
        },
      ],
      status: { $in: ['pending', 'awaiting_payout_details'] },
    });
    expect(f.userModel.find).toHaveBeenCalledWith(
      {
        _id: { $in: [a, b] },
        deletion_requested_at: null,
        anonymized_at: null,
      },
      { _id: 1 },
    );
  });

  it('a stored member id that is not an ObjectId > skipped, the others still read', async () => {
    const a = new Types.ObjectId();
    const f = finder([a, 'not-an-id' as never, '' as never], [a]);

    await expect(
      findClosurePayoutsOfCancelledDeletions(store(f)),
    ).resolves.toEqual([a.toHexString()]);

    expect(f.userModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ _id: { $in: [a] } }),
      { _id: 1 },
    );
  });

  it('no unsent closure payout > no member read', async () => {
    const f = finder([], []);

    await expect(
      findClosurePayoutsOfCancelledDeletions(store(f)),
    ).resolves.toEqual([]);

    expect(f.userModel.find).not.toHaveBeenCalled();
  });
});
