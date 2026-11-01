import {
  bankTransferPayoutAmount,
  dualPayoutIncompleteConflict,
  evaluateDualPayoutSettlement,
  expectedMyCashbackCompanionAmount,
  isSelfVoidedWithdraw,
  notSelfVoidedMongoFilter,
  selfVoidedWithdrawConflict,
  WITHDRAW_MCB_HALF_INCOMPLETE,
} from './withdraw-dual-payout';

describe('expectedMyCashbackCompanionAmount', () => {
  it('given MCB ≥ request > then pairs the full request on both legs', () => {
    expect(expectedMyCashbackCompanionAmount(88, 130)).toBe(88);
  });

  it('given MCB < request > then pairs the full MCB balance', () => {
    expect(expectedMyCashbackCompanionAmount(88, 40)).toBe(40);
  });

  it('given no MCB > then pairs 0', () => {
    expect(expectedMyCashbackCompanionAmount(88, 0)).toBe(0);
  });

  it('given amounts past 2 decimals > then pairs the cut amount, never rounded up (#3106)', () => {
    expect(expectedMyCashbackCompanionAmount(10.559, 20)).toBe(10.55);
    expect(expectedMyCashbackCompanionAmount(20, 10.559)).toBe(10.55);
    expect(expectedMyCashbackCompanionAmount(6.37, 6.37)).toBe(6.37);
  });
});

describe('bankTransferPayoutAmount', () => {
  it('adds the MCB half and subtracts the GGC-only fee', () => {
    expect(bankTransferPayoutAmount(88, 88, 20)).toBe(156);
  });

  // #3106 (founder approval 2026-10-21): the wire amount is the admin paste
  // amount, so each leg is cut to 2 decimals, never rounded.
  it('given legs past 2 decimals > then cuts each leg and never rounds up', () => {
    expect(bankTransferPayoutAmount(2233.949, 58.299, 20)).toBe(2272.23);
    expect(bankTransferPayoutAmount(10.559, 0.009, 0)).toBe(10.55);
  });

  it('given float noise > then a whole satang is never lost', () => {
    expect(bankTransferPayoutAmount(0.1, 0.2, 0)).toBe(0.3);
    expect(bankTransferPayoutAmount(88.39, 0, 20)).toBe(68.39);
  });

  it('given a fee > then the fee keeps its own arithmetic', () => {
    expect(bankTransferPayoutAmount(100, 0, 20.006)).toBe(79.99);
    expect(bankTransferPayoutAmount(10, 0, 20)).toBe(0);
  });
});

describe('evaluateDualPayoutSettlement', () => {
  const companion = {
    amount_net: 88,
    status: 'pending',
    mycashback_voided_at: null,
  };

  it('given MCB ≥ X booked > then settling the parent is allowed once the companion updates', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 88,
        companions: [companion],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 1,
      }),
    ).toEqual({ ok: true, requiredAmount: 88, companionCount: 1 });
  });

  it('given MCB < X booked at the full balance > then settling is allowed', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 40,
        companions: [{ ...companion, amount_net: 40 }],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 1,
      }).ok,
    ).toBe(true);
  });

  it('given an expected MCB half and no companion > then refuses to mark complete', () => {
    const result = evaluateDualPayoutSettlement({
      expectedCompanionAmount: 88,
      companions: [],
      previousStatus: 'pending',
      nextStatus: 'approved',
    });
    expect(result).toMatchObject({
      ok: false,
      code: WITHDRAW_MCB_HALF_INCOMPLETE,
      reason: 'missing_companion',
      expectedAmount: 88,
      actualAmount: 0,
    });
  });

  it('given a companion amount that does not match the snapshot > then refuses to mark complete', () => {
    const result = evaluateDualPayoutSettlement({
      expectedCompanionAmount: 88,
      companions: [{ ...companion, amount_net: 40 }],
      previousStatus: 'pending',
      nextStatus: 'approved',
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'amount_mismatch',
      expectedAmount: 88,
      actualAmount: 40,
    });
  });

  it('given an already-settled parent with a still-pending companion > then refuses replay', () => {
    const result = evaluateDualPayoutSettlement({
      expectedCompanionAmount: 88,
      companions: [companion],
      previousStatus: 'approved',
      nextStatus: 'approved',
      companionUpdateMatchedCount: 0,
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'companion_not_pending',
    });
  });

  it('given the companion update matches nothing > then refuses to mark complete', () => {
    const result = evaluateDualPayoutSettlement({
      expectedCompanionAmount: 88,
      companions: [companion],
      previousStatus: 'pending',
      nextStatus: 'approved',
      companionUpdateMatchedCount: 0,
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'partial_update',
    });
  });

  it('given a rejection (not a settlement) > then does not require the MCB half', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 88,
        companions: [companion],
        previousStatus: 'pending',
        nextStatus: 'rejected',
        companionUpdateMatchedCount: 0,
      }).ok,
    ).toBe(true);
  });

  it('given GGC-only (expected 0) > then does not require a companion', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 0,
        companions: [],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 0,
      }).ok,
    ).toBe(true);
  });

  it('surfaces a 409 with the shortfall code so the incomplete half is visible', () => {
    const result = evaluateDualPayoutSettlement({
      expectedCompanionAmount: 88,
      companions: [],
      previousStatus: 'pending',
      nextStatus: 'paid',
    });
    expect(result.ok).toBe(false);
    if (result.ok !== false) return;
    const error = dualPayoutIncompleteConflict(result);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: WITHDRAW_MCB_HALF_INCOMPLETE,
      expected_mcb: 88,
      actual_mcb: 0,
    });
  });
});

// #3106: the completion check cuts both sides to 2 decimals, never rounds,
// so it compares the amount the wire transfer pays for the MyCashback half.
describe('dual-payout completion check cuts, never rounds (#3106)', () => {
  const pendingLeg = (amount_net: number) => ({
    amount_net,
    status: 'pending',
    mycashback_voided_at: null,
  });

  it('given a half that cuts below the expected amount > then refuses, even when rounding would hide the shortfall', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 10.56,
        companions: [pendingLeg(10.559)],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 1,
      }),
    ).toEqual({
      ok: false,
      code: WITHDRAW_MCB_HALF_INCOMPLETE,
      reason: 'amount_mismatch',
      message:
        'This withdrawal cannot be marked complete because the MyCashback half is 10.55, expected 10.56.',
      expectedAmount: 10.56,
      actualAmount: 10.55,
      companionCount: 1,
    });
  });

  it('given a half that matches once both sides are cut > then settles at the cut amount', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 10.559,
        companions: [pendingLeg(10.55)],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 1,
      }),
    ).toEqual({ ok: true, requiredAmount: 10.55, companionCount: 1 });
  });

  it('given legs with float noise > then adds them in whole satang and never loses one', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 0.3,
        companions: [pendingLeg(0.1), pendingLeg(0.2)],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 2,
      }),
    ).toEqual({ ok: true, requiredAmount: 0.3, companionCount: 2 });
  });

  it('given a missing half > then reports the expected half cut', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 10.559,
        companions: [],
        previousStatus: 'pending',
        nextStatus: 'approved',
      }),
    ).toMatchObject({
      ok: false,
      reason: 'missing_companion',
      expectedAmount: 10.55,
      actualAmount: 0,
      companionCount: 0,
    });
  });

  it('given a legacy parent with no expected half > then requires the live half at its cut amount', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: null,
        companions: [pendingLeg(10.559)],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 1,
      }),
    ).toEqual({ ok: true, requiredAmount: 10.55, companionCount: 1 });
  });

  it('given only amount_total on a leg > then cuts it too', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 10.55,
        companions: [
          {
            amount_total: 10.559,
            status: 'pending',
            mycashback_voided_at: null,
          },
        ],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 1,
      }),
    ).toEqual({ ok: true, requiredAmount: 10.55, companionCount: 1 });
  });
});

describe('a row whose own MyCashback void stamp is set (#4809)', () => {
  const ADMIN_REFUSAL =
    'This MyCashback withdrawal was voided, so it cannot be moved toward payment. Nothing was changed.';
  const MEMBER_REFUSAL =
    'Our team is reviewing this withdrawal, so its bank details cannot be updated here. Contact support if you have questions.';
  const live: Array<[string, { mycashback_voided_at?: unknown }]> = [
    ['missing', {}],
    ['null', { mycashback_voided_at: null }],
    ['undefined', { mycashback_voided_at: undefined }],
  ];
  const voided: Array<[string, { mycashback_voided_at?: unknown }]> = [
    ['a Date', { mycashback_voided_at: new Date('2026-08-01T00:00:00.000Z') }],
    [
      'a stored ISO string',
      { mycashback_voided_at: '2026-08-01T00:00:00.000Z' },
    ],
  ];

  it.each(live)('given the stamp %s > then the row is live', (_label, row) => {
    expect(isSelfVoidedWithdraw(row)).toBe(false);
  });

  it.each(voided)(
    'given the stamp is %s > then the row is voided',
    (_label, row) => {
      expect(isSelfVoidedWithdraw(row)).toBe(true);
    },
  );

  it('given no row > then it is not voided', () => {
    expect(isSelfVoidedWithdraw(null)).toBe(false);
    expect(isSelfVoidedWithdraw(undefined)).toBe(false);
  });

  it('given the Mongo form > then it is the null clause, a fresh object each call', () => {
    const first = notSelfVoidedMongoFilter();
    expect(first).toEqual({ mycashback_voided_at: null });
    expect(notSelfVoidedMongoFilter()).not.toBe(first);
  });

  it('given an admin refusal > then it is a 409 with the stable code and the admin copy', () => {
    const error = selfVoidedWithdrawConflict('admin');
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toEqual({
      statusCode: 409,
      code: 'WITHDRAW_MCB_ROW_VOIDED',
      message: ADMIN_REFUSAL,
    });
  });

  it('given a member refusal > then it carries the same code and copy that never says voided', () => {
    const error = selfVoidedWithdrawConflict('member');
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toEqual({
      statusCode: 409,
      code: 'WITHDRAW_MCB_ROW_VOIDED',
      message: MEMBER_REFUSAL,
    });
    expect((error.getResponse() as { message: string }).message).not.toMatch(
      /void/i,
    );
  });
});
