import { Types } from 'mongoose';

import { WithdrawService } from './withdraw.service';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

/**
 * The MyCashback wallet breakdown: total, withdrawn, on hold, left.
 *
 * The admin tile used to publish `availableTHB` alone, so an operator could
 * not tell a paid-out balance from a held one. On the row that prompted this,
 * a member's tile fell from 565.09 to 165.09 the moment a companion was
 * booked — nothing had been paid, but the only number on screen had moved by
 * 400 and there was no second figure to explain it. Support read that as money
 * already sent.
 *
 * So the three parts are asserted against each other here, not just
 * individually: `total - withdrawn - pending` must equal the `available` the
 * payout cap and the customer app already consume. `available` is deliberately
 * NOT recomputed from the parts in the implementation, which is exactly why it
 * needs a test to keep them reconciled.
 *
 * The FX helper is stubbed because this is the only balance path that reaches
 * it: `rateCurrencyUSD()` is THB-per-USD despite the name, so USD->THB
 * multiplies and THB->USD divides. A real fetch here would make the assertions
 * depend on the day's rate.
 */
jest.mock('src/utils/helper', () => ({
  rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 32 }),
  thaiBanks: [],
}));

const RATE_THB_PER_USD = 32;

type WithdrawRowFixture = {
  status: string;
  amount_net: number;
  currency?: string;
};

function buildService({
  balance,
  withdrawRows,
  withdrawFind,
}: {
  balance: { amount: number; currency: string }[];
  withdrawRows?: WithdrawRowFixture[];
  withdrawFind?: jest.Mock;
}): { service: WithdrawService; accountId: Types.ObjectId } {
  const accountId = new Types.ObjectId();
  const service = Object.create(WithdrawService.prototype) as WithdrawService;
  const slots = service as unknown as Record<string, unknown>;
  slots.userModel = {
    findOne: jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(),
      mycashback_linked_ids: [accountId],
    }),
  };
  slots.userMyCashbackModel = {
    find: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue([{ _id: accountId, balance }]),
    })),
    findById: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue(null),
    })),
  };
  slots.withdrawModel = {
    find:
      withdrawFind ??
      jest.fn(() => ({
        lean: jest.fn().mockResolvedValue(withdrawRows ?? []),
      })),
  };
  return { service: withStandInWithdrawReads(service), accountId };
}

describe('WithdrawService.checkWithdrawMyCashback breakdown', () => {
  const userId = new Types.ObjectId().toString();

  it('given a pending companion and a settled payout > then reports them separately', async () => {
    const { service } = buildService({
      balance: [{ amount: 565.09, currency: 'THB' }],
      withdrawRows: [
        // The companion from the reported row: reserved, nothing sent.
        { status: 'pending', amount_net: 400, currency: 'THB' },
        // Money that actually left.
        { status: 'paid', amount_net: 100, currency: 'THB' },
      ],
    });

    const result = await service.checkWithdrawMyCashback(userId);

    expect(result.totalMyCashbackTHB).toBeCloseTo(565.09, 5);
    expect(result.withdrawnTHB).toBeCloseTo(100, 5);
    expect(result.pendingTHB).toBeCloseTo(400, 5);
    expect(result.availableTHB).toBeCloseTo(65.09, 5);
  });

  it('given any mix of reserved statuses > then total minus withdrawn minus pending equals available', async () => {
    // The reconciliation invariant. `availableTHB` is computed from the whole
    // reserved set and the parts are computed from a partition of it, so a
    // status that lands in neither bucket — or in both — shows up here.
    const { service } = buildService({
      balance: [{ amount: 1000, currency: 'THB' }],
      withdrawRows: [
        { status: 'pending', amount_net: 120.5, currency: 'THB' },
        // Reserved but unsent: the member is fixing their account details.
        {
          status: 'awaiting_payout_details',
          amount_net: 30.25,
          currency: 'THB',
        },
        { status: 'approved', amount_net: 200, currency: 'THB' },
        { status: 'paid', amount_net: 45.75, currency: 'THB' },
        // Legacy spelling; still settled, still deducted.
        { status: 'completed', amount_net: 10, currency: 'THB' },
      ],
    });

    const result = await service.checkWithdrawMyCashback(userId);

    expect(result.withdrawnTHB).toBeCloseTo(255.75, 5);
    expect(result.pendingTHB).toBeCloseTo(150.75, 5);
    expect(
      result.totalMyCashbackTHB - result.withdrawnTHB - result.pendingTHB,
    ).toBeCloseTo(result.availableTHB, 5);
    expect(
      result.totalMyCashbackUSD - result.withdrawnUSD - result.pendingUSD,
    ).toBeCloseTo(result.availableUSD, 5);
  });

  it('given a USD row > then it is converted with the same branch as the deduction', async () => {
    // Direction guard: THB per USD, so a USD amount MULTIPLIES into THB. An
    // inverted rate here would make the parts disagree with `available` by
    // three orders of magnitude while every individual number still looked
    // plausible.
    const { service } = buildService({
      balance: [{ amount: 1000, currency: 'THB' }],
      withdrawRows: [{ status: 'pending', amount_net: 5, currency: 'USD' }],
    });

    const result = await service.checkWithdrawMyCashback(userId);

    expect(result.pendingTHB).toBeCloseTo(5 * RATE_THB_PER_USD, 5);
    expect(result.pendingUSD).toBeCloseTo(5, 5);
    expect(result.availableTHB).toBeCloseTo(1000 - 5 * RATE_THB_PER_USD, 5);
  });

  it('given no reserved rows > then withdrawn and pending are zero and available is the whole balance', async () => {
    const { service } = buildService({
      balance: [{ amount: 42.5, currency: 'THB' }],
      withdrawRows: [],
    });

    const result = await service.checkWithdrawMyCashback(userId);

    expect(result.withdrawnTHB).toBe(0);
    expect(result.pendingTHB).toBe(0);
    expect(result.availableTHB).toBeCloseTo(42.5, 5);
  });

  it('given the breakdown > then it is partitioned from the SAME query as available, void guard included', async () => {
    // Not a second query. That filter carries the `mycashback_voided_at: null`
    // void guard and deliberately omits `user_id` (a cross-user row against
    // these accounts must still deduct); a re-query is how the parts come to
    // disagree with the whole.
    // Typed parameter so the recorded call can be read back: an argless
    // `jest.fn()` infers an empty tuple and `mock.calls[0][0]` will not compile.
    const withdrawFind = jest.fn((_filter: Record<string, unknown>) => ({
      lean: jest
        .fn()
        .mockResolvedValue([
          { status: 'pending', amount_net: 400, currency: 'THB' },
        ]),
    }));
    const { service } = buildService({
      balance: [{ amount: 565.09, currency: 'THB' }],
      withdrawFind,
    });

    await service.checkWithdrawMyCashback(userId);

    expect(withdrawFind).toHaveBeenCalledTimes(1);
    const filter = withdrawFind.mock.calls[0][0] as Record<string, unknown>;
    expect(filter.mycashback_voided_at).toBeNull();
    expect(filter.user_id).toBeUndefined();
    expect(filter.status).toEqual({
      $in: expect.arrayContaining([
        'pending',
        'awaiting_payout_details',
        'approved',
        'paid',
        'completed',
      ]),
    });
  });

  it('given an unlinked member > then the breakdown is zero rather than absent', async () => {
    // The tile renders these four numbers. An absent field would print a dash
    // where 0.00 is the honest answer; the unlinked flag, not a missing
    // number, is what says nobody may draw against this member.
    const service = Object.create(WithdrawService.prototype) as WithdrawService;
    const slots = service as unknown as Record<string, unknown>;
    slots.userModel = {
      findOne: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(),
        mycashback_linked_ids: [],
      }),
    };
    slots.userMyCashbackModel = {
      find: jest.fn(() => ({ lean: jest.fn().mockResolvedValue([]) })),
      findById: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(null) })),
    };
    slots.withdrawModel = {
      find: jest.fn(() => ({ lean: jest.fn().mockResolvedValue([]) })),
    };
    withStandInWithdrawReads(service);

    const result = await service.checkWithdrawMyCashback(userId);

    expect(result.myCashbackUserUnlinked).toBe(true);
    expect(result.withdrawnTHB).toBe(0);
    expect(result.withdrawnUSD).toBe(0);
    expect(result.pendingTHB).toBe(0);
    expect(result.pendingUSD).toBe(0);
  });
});
