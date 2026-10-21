import {
  bankTransferPayoutAmount,
  dualPayoutIncompleteConflict,
  evaluateDualPayoutSettlement,
  expectedMyCashbackCompanionAmount,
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

  // The completion check compares stored amounts of withdrawals in flight and
  // is deliberately left as it is (#3106 founder approval scope).
  it('leaves the dual-payout completion check comparing at 2dp as before', () => {
    expect(
      evaluateDualPayoutSettlement({
        expectedCompanionAmount: 10.56,
        companions: [
          { amount_net: 10.556, status: 'pending', mycashback_voided_at: null },
        ],
        previousStatus: 'pending',
        nextStatus: 'approved',
        companionUpdateMatchedCount: 1,
      }),
    ).toEqual({ ok: true, requiredAmount: 10.56, companionCount: 1 });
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
