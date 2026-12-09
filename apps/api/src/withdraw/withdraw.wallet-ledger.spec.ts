import { Types } from 'mongoose';

import { configureFxRatePersistence } from 'src/fx/fx-rate-persistence';
import {
  resetFxRatesCacheForTests,
  settleFxRefreshesForTests,
} from 'src/utils/helper';

import { mapListCheckToWalletTxRows } from '../../../app/src/api/walletTransactions';

import { toMemberListCheck } from './member-withdraw';
import { QUEST_REWARD_OFFER_NAME } from './synthetic-payout-conversion';
import { WithdrawService } from './withdraw.service';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

/**
 * The member wallet's numbers must add up on screen.
 *
 * Production, 2026-10-24: Total earned ฿406.36, Withdrawable ฿306.36,
 * Withdrawn ฿80.00 — and 406.36 − 80 ≠ 306.36. The member's one withdrawal was
 * `amount_total` 100, `amount_net` 80: the ฿20 `fee_withdraw_thb`. The balance
 * gate (`checkWithdraw`) deducts the gross; the wallet summary
 * (`listCheckWithdrawNew`) showed only the net, so the fee — and any withdrawal
 * still in progress, and any admin adjustment — came off the balance and was
 * shown nowhere.
 *
 * list-check now reports those three figures, and this spec pins the contract
 * between the two reads with the real code on both sides:
 *
 *   approved − withdrawSumThbApproved − withdrawFeeSumThbApproved
 *     − withdrawSumThbInProgress + walletAdjustmentSumThb
 *   = checkWithdraw totalPayoutTHB (netAmountTHB before its clamp at 0)
 */

/** One table per base, as `api.exchangerate-api.com/v4/latest/<base>` returns it. */
const TABLES: Record<string, Record<string, number>> = {
  THB: { THB: 1, USD: 0.02791 },
  USD: { USD: 1, THB: 35.837 },
};

const FEE = {
  system: 10,
  max_cap: 1000,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
  minimum_withdraw_thb: 100,
  minimum_withdraw_usd: 5,
};

const USER_ID = new Types.ObjectId();
const MCB_ACCOUNT_ID = new Types.ObjectId();

/**
 * Approved cashback worth ฿406.36 to the member on both reads: a ฿400 purchase
 * at the 10% fee (360, under every cap) and a fee-exempt ฿46.36 quest prize.
 * `payoutNew` is what list-check's aggregation computes for the same row;
 * checkWithdraw derives it from `payout` in JS.
 */
const CONVERSIONS = [
  {
    currency: 'THB',
    payout: 400,
    payoutNew: 360,
    offer_name: 'Shop',
  },
  {
    currency: 'THB',
    payout: 46.36,
    payoutNew: 46.36,
    offer_name: QUEST_REWARD_OFFER_NAME,
  },
].map((row, index) => ({
  _id: new Types.ObjectId(),
  conversion_id: 9100 + index,
  conversion_status: 'approved',
  max_cap: 1000,
  datetime_conversion: new Date('2026-09-01T00:00:00Z'),
  createdAt: new Date('2026-09-01T00:00:00Z'),
  ...row,
}));

type WithdrawRow = {
  status: string;
  currency: string;
  amount_total: number;
  amount_net: number;
  mycashback_id: Types.ObjectId[];
};

/** The production withdrawal: ฿100 gross, ฿80 net, the ฿20 fee. */
const PRODUCTION_WITHDRAWAL: WithdrawRow = {
  status: 'approved',
  currency: 'THB',
  amount_total: 100,
  amount_net: 80,
  mycashback_id: [],
};

/** A partner take-back of ฿50 on the first order, as applyPartnerReversal writes it. */
const TAKE_BACK_LINE = {
  _id: new Types.ObjectId(),
  user_id: USER_ID,
  type: 'debit',
  amount: 50,
  currency: 'THB',
  reason: 'Lazada notice: Order was cancelled or returned',
  admin_id: 'system:partner-reversal',
  admin_name: 'Partner notice (automatic)',
  idempotency_key: 'partner-reversal:6720f0f0f0f0f0f0f0f0f0b2:1:take_back',
  idempotency_effect_hash: 'a'.repeat(64),
  createdAt: new Date('2026-10-29T03:00:00.000Z'),
  partner_reversal: {
    kind: 'take_back',
    conversion_object_id: CONVERSIONS[0]._id,
    conversion_id: '9100',
    source: 'involve',
    episode: 1,
    partner_status: 'rejected',
    reason_type: 'cancelled_or_returned',
    brand: 'Lazada',
  },
};

/**
 * Emulates the two Mongo predicates the reads use: `{ mycashback_id: [] }`
 * matches only a literal empty array, and `status: { $in }` is exact.
 */
function matchesWithdrawFilter(
  filter: { mycashback_id?: unknown; status?: { $in?: string[] } },
  row: WithdrawRow,
): boolean {
  if (
    Array.isArray(filter.mycashback_id) &&
    !(Array.isArray(row.mycashback_id) && row.mycashback_id.length === 0)
  ) {
    return false;
  }
  if (filter.status?.$in && !filter.status.$in.includes(row.status)) {
    return false;
  }
  return true;
}

function buildService(
  withdrawals: WithdrawRow[],
  adjustments: Array<Record<string, unknown>>,
): WithdrawService {
  // No MyCashback link: the GoGoCash balance is the whole subject here.
  const user = { _id: USER_ID, market: 'TH', mycashback_linked_ids: [] };
  const rows = (value: unknown[]) => {
    const lean = jest.fn().mockResolvedValue(value);
    return { lean, sort: jest.fn(() => ({ lean })) };
  };
  const userModel = { findOne: jest.fn().mockResolvedValue(user) };
  const feeRateModel = {
    findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(FEE) })),
  };
  // checkWithdraw aggregates without .exec(); listCheckWithdrawNew calls it.
  const conversionModel = {
    aggregate: jest.fn(() => {
      const result = Promise.resolve(CONVERSIONS.map((row) => ({ ...row })));
      return Object.assign(result, { exec: () => result });
    }),
  };
  const withdrawModel = {
    find: jest.fn((filter: Parameters<typeof matchesWithdrawFilter>[0]) =>
      rows(withdrawals.filter((row) => matchesWithdrawFilter(filter, row))),
    ),
  };
  const withdrawMethodModel = { find: jest.fn(() => rows([])) };
  const userMyCashbackModel = { find: jest.fn(() => rows([])) };
  const walletAdjustmentModel = { find: jest.fn(() => rows(adjustments)) };
  const unused = {};
  return withStandInWithdrawReads(
    new WithdrawService(
      userModel as never,
      withdrawModel as never,
      feeRateModel as never,
      unused as never, // offer
      conversionModel as never,
      unused as never, // rewardList
      unused as never, // quest
      withdrawMethodModel as never,
      userMyCashbackModel as never,
      unused as never, // withdrawFeeCoupon
      unused as never, // withdrawFeeCouponRedemption
      unused as never, // gogopassBenefitRedemption
      unused as never, // membership
      walletAdjustmentModel as never,
      unused as never, // involveService
      unused as never, // pointService
      unused as never, // connection
      unused as never, // adminActivity
      unused as never, // notifications
      unused as never, // opsAlerts
      unused as never, // revenueCatOptions
      unused as never, // gogopassIndexReadiness
      unused as never, // marketAvailability
    ),
  );
}

async function readBoth(service: WithdrawService) {
  const check = await service.checkWithdraw(USER_ID.toString());
  const list = await service.listCheckWithdrawNew(USER_ID.toString());
  if (!('totalsByStatusAndCurrency' in list) || !('withdrawList' in list)) {
    throw new Error('expected a full withdraw summary');
  }
  if (!('withdrawFeeSumThbApproved' in list)) {
    throw new Error('expected the withdrawal fee summary');
  }
  const approvedTHB = list.totalsByStatusAndCurrency
    .filter((row) => row.status === 'approved')
    .reduce((sum, row) => sum + row.totalTHB, 0);
  return { check, list, approvedTHB };
}

/** The left-hand side of the contract, from list-check figures alone. */
function reconciledTHB({
  approvedTHB,
  list,
}: Awaited<ReturnType<typeof readBoth>>): number {
  return (
    approvedTHB -
    list.withdrawSumThbApproved.netAmount -
    list.withdrawFeeSumThbApproved.feeAmount -
    list.withdrawSumThbInProgress.grossAmount +
    list.walletAdjustmentSumThb.netAmount
  );
}

describe('wallet ledger: list-check figures add up to the withdrawable balance', () => {
  beforeEach(() => {
    resetFxRatesCacheForTests();
    configureFxRatePersistence(null);
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) => {
      const base = String(url).split('/').pop() ?? '';
      const rates = TABLES[base];
      return rates
        ? Promise.resolve({ ok: true, json: async () => ({ rates }) })
        : Promise.reject(new Error(`no table for ${base}`));
    }) as never);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await settleFxRefreshesForTests();
    jest.restoreAllMocks();
    configureFxRatePersistence(null);
    resetFxRatesCacheForTests();
  });

  it('given the production member (100 total / 80 net) > then the ฿20 fee is reported and earned − withdrawn − fee = withdrawable', async () => {
    const both = await readBoth(buildService([PRODUCTION_WITHDRAWAL], []));

    expect(both.approvedTHB).toBeCloseTo(406.36, 10);
    expect(both.list.withdrawSumThbApproved).toEqual({
      netAmount: 80,
      count: 1,
    });
    expect(both.list.withdrawFeeSumThbApproved).toEqual({
      feeAmount: 20,
      count: 1,
    });
    expect(both.list.withdrawSumThbInProgress).toEqual({
      grossAmount: 0,
      count: 0,
    });
    expect(both.list.walletAdjustmentSumThb).toEqual({
      netAmount: 0,
      count: 0,
    });
    expect(both.check.netAmountTHB).toBeCloseTo(306.36, 10);
    expect(reconciledTHB(both)).toBeCloseTo(both.check.totalPayoutTHB, 10);
  });

  it('given one withdrawal in progress and one debit adjustment as well > then both are reported and the identity still holds', async () => {
    const inProgress: WithdrawRow = {
      status: 'pending',
      currency: 'THB',
      amount_total: 50,
      amount_net: 30,
      mycashback_id: [],
    };
    const both = await readBoth(
      buildService(
        [PRODUCTION_WITHDRAWAL, inProgress],
        [{ type: 'debit', amount: 6.36, currency: 'THB' }],
      ),
    );

    // The fee on the pending row is not charged yet: it is inside its gross.
    expect(both.list.withdrawFeeSumThbApproved).toEqual({
      feeAmount: 20,
      count: 1,
    });
    expect(both.list.withdrawSumThbInProgress).toEqual({
      grossAmount: 50,
      count: 1,
    });
    expect(both.list.walletAdjustmentSumThb).toEqual({
      netAmount: -6.36,
      count: 1,
    });
    expect(both.check.walletAdjustmentTHB).toBe(-6.36);
    expect(both.check.netAmountTHB).toBeCloseTo(250, 10);
    expect(reconciledTHB(both)).toBeCloseTo(both.check.totalPayoutTHB, 10);
  });

  it('given a USDT withdrawal in progress, an awaiting-details hold and a USD credit > then they convert at the same rates as the balance gate', async () => {
    const both = await readBoth(
      buildService(
        [
          PRODUCTION_WITHDRAWAL,
          {
            status: 'pending',
            currency: 'USDT',
            amount_total: 2,
            amount_net: 1.5,
            mycashback_id: [],
          },
          {
            status: 'awaiting_payout_details',
            currency: 'THB',
            amount_total: 40,
            amount_net: 20,
            mycashback_id: [],
          },
        ],
        [
          { type: 'credit', amount: 1.25, currency: 'USD' },
          { type: 'debit', amount: 10, currency: 'THB' },
        ],
      ),
    );

    expect(both.list.withdrawSumThbInProgress.count).toBe(2);
    expect(both.list.withdrawSumThbInProgress.grossAmount).toBeCloseTo(
      40 + 2 * 35.837,
      10,
    );
    expect(both.list.walletAdjustmentSumThb.netAmount).toBeCloseTo(
      1.25 * 35.837 - 10,
      10,
    );
    expect(both.list.walletAdjustmentSumThb.netAmount).toBe(
      both.check.walletAdjustmentTHB,
    );
    expect(reconciledTHB(both)).toBeCloseTo(both.check.totalPayoutTHB, 10);
  });

  it('given rejected and returned withdrawals > then neither counts: both released their reservation', async () => {
    const both = await readBoth(
      buildService(
        [
          PRODUCTION_WITHDRAWAL,
          {
            status: 'rejected',
            currency: 'THB',
            amount_total: 70,
            amount_net: 50,
            mycashback_id: [],
          },
          {
            status: 'returned',
            currency: 'THB',
            amount_total: 90,
            amount_net: 70,
            mycashback_id: [],
          },
        ],
        [],
      ),
    );

    expect(both.list.withdrawFeeSumThbApproved).toEqual({
      feeAmount: 20,
      count: 1,
    });
    expect(both.list.withdrawSumThbInProgress).toEqual({
      grossAmount: 0,
      count: 0,
    });
    expect(reconciledTHB(both)).toBeCloseTo(both.check.totalPayoutTHB, 10);
  });

  it('given MyCashback companion rows > then they are left out of the fee and in-progress figures, as the balance gate leaves them out', async () => {
    const settledCompanion: WithdrawRow = {
      status: 'paid',
      currency: 'THB',
      amount_total: 15,
      amount_net: 15,
      mycashback_id: [MCB_ACCOUNT_ID],
    };
    const pendingCompanion: WithdrawRow = {
      status: 'pending',
      currency: 'THB',
      amount_total: 25,
      amount_net: 25,
      mycashback_id: [MCB_ACCOUNT_ID],
    };
    const both = await readBoth(
      buildService(
        [PRODUCTION_WITHDRAWAL, settledCompanion, pendingCompanion],
        [],
      ),
    );

    expect(both.list.withdrawFeeSumThbApproved).toEqual({
      feeAmount: 20,
      count: 1,
    });
    expect(both.list.withdrawSumThbInProgress).toEqual({
      grossAmount: 0,
      count: 0,
    });
    expect(both.check.netAmountTHB).toBeCloseTo(306.36, 10);
    // Known gap, not changed here: "Withdrawn" (withdrawSumThbApproved) still
    // counts the settled companion's net, which is paid from the MyCashback
    // balance. Take it out and the GoGoCash figures reconcile.
    expect(both.list.withdrawSumThbApproved.netAmount).toBe(80 + 15);
    expect(reconciledTHB(both) + settledCompanion.amount_net).toBeCloseTo(
      both.check.totalPayoutTHB,
      10,
    );
  });

  describe('#3107 D3-B member display: the take-back line in the wallet answers', () => {
    it('given a 50 take-back on the production member > then the balance drops by 50, nothing is owed, and only the member list-check carries the line', async () => {
      const service = buildService([PRODUCTION_WITHDRAWAL], [TAKE_BACK_LINE]);
      const check = await service.checkWithdraw(USER_ID.toString());
      const member = await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      );
      const admin = await service.listCheckWithdrawNew(USER_ID.toString());

      expect(check.netAmountTHB).toBeCloseTo(256.36, 10);
      expect('amountStillOwedTHB' in check).toBe(false);
      expect(
        (member as unknown as Record<string, unknown>).partnerReversalLines,
      ).toEqual([
        {
          _id: String(TAKE_BACK_LINE._id),
          kind: 'take_back',
          amount: 50,
          currency: 'THB',
          brand: 'Lazada',
          reason_type: 'cancelled_or_returned',
          conversion_id: '9100',
          createdAt: '2026-10-29T03:00:00.000Z',
        },
      ]);
      expect('partnerReversalLines' in admin).toBe(false);
      expect(
        (member as unknown as Record<string, unknown>).walletAdjustmentSumThb,
      ).toEqual({ netAmount: -50, count: 1 });
    });

    it('given a take-back bigger than the balance > then the withdrawable is 0 and 93.64 is still owed', async () => {
      const service = buildService(
        [PRODUCTION_WITHDRAWAL],
        [{ ...TAKE_BACK_LINE, amount: 400 }],
      );
      const check = await service.checkWithdraw(USER_ID.toString());

      expect(check.netAmountTHB).toBe(0);
      expect(check.totalPayoutTHB).toBeCloseTo(-93.64, 10);
      expect(
        (check as unknown as Record<string, unknown>).amountStillOwedTHB,
      ).toBe(93.64);
    });

    // pin: passes on main; it is what kills MA11 and MA13.
    it('given an admin debit bigger than the balance and no take-back > then nothing is said to be owed and no line is sent', async () => {
      const service = buildService(
        [PRODUCTION_WITHDRAWAL],
        [{ type: 'debit', amount: 400, currency: 'THB' }],
      );
      const check = await service.checkWithdraw(USER_ID.toString());
      const member = await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      );

      expect(check.netAmountTHB).toBe(0);
      expect('amountStillOwedTHB' in check).toBe(false);
      expect('partnerReversalLines' in member).toBe(false);
    });

    it("given the take-back line > then the app's own mapper shows it as its own row, worded as the line's stored reason", async () => {
      const service = buildService([PRODUCTION_WITHDRAWAL], [TAKE_BACK_LINE]);
      const member = await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      );
      const rows = mapListCheckToWalletTxRows(
        toMemberListCheck(member as { withdrawList?: unknown }),
      );
      const adjustment = rows.filter((row) => row.kind === 'adjustment');

      expect(adjustment.map((row) => row.id)).toEqual([
        `adj-${String(TAKE_BACK_LINE._id)}`,
      ]);
      expect(
        adjustment.map((row) => ({
          amount: row.amount,
          brand: row.brand,
          currency: row.currency,
          id: row.id,
          notice: row.partnerNotice,
        })),
      ).toEqual([
        {
          amount: '-50.00',
          brand: 'Lazada',
          currency: 'THB',
          id: `adj-${String(TAKE_BACK_LINE._id)}`,
          notice: {
            brand: 'Lazada',
            reason: 'Order was cancelled or returned',
          },
        },
      ]);
      expect(
        `${adjustment[0].partnerNotice?.brand} notice: ${adjustment[0].partnerNotice?.reason}`,
      ).toBe(TAKE_BACK_LINE.reason);
    });
  });
});
