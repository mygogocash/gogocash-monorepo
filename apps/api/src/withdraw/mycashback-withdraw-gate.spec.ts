import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB,
  MCB_WITHDRAW_MIN_GGC_AMOUNT_THB,
  MCB_WITHDRAW_MIN_MCB_INCLUDED_THB,
  evaluateMyCashbackWithdrawGate,
} from './mycashback-withdraw-gate';

describe('evaluateMyCashbackWithdrawGate > given toggle off', () => {
  it('given includeMyCashback false > then allows with included 0', () => {
    expect(
      evaluateMyCashbackWithdrawGate({
        includeMyCashback: false,
        currency: 'THB',
        availableGgcThb: 10,
        ggcWithdrawAmountThb: 10,
        availableMcbThb: 100,
        ggcWithdrawFeeThb: 20,
      }),
    ).toEqual({ ok: true, includedMcbThb: 0, reason: 'mcb_off' });
  });
});

describe('evaluateMyCashbackWithdrawGate > given B3 floors and 1A', () => {
  const base = {
    includeMyCashback: true,
    currency: 'THB',
    availableGgcThb: 50,
    ggcWithdrawAmountThb: 25,
    availableMcbThb: 25,
    ggcWithdrawFeeThb: 20,
  } as const;

  it('given earn-50 and withdraw 25+25 with fee 20 > then allows paired 25', () => {
    expect(evaluateMyCashbackWithdrawGate(base)).toEqual({
      ok: true,
      includedMcbThb: 25,
      reason: 'allowed',
    });
  });

  it('given available GGC below 50 floor > then blocks', () => {
    const result = evaluateMyCashbackWithdrawGate({
      ...base,
      availableGgcThb: 49,
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      reason: 'available_ggc_below_floor',
      message: expect.stringContaining(
        String(MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB),
      ),
    });
  });

  it('given GGC withdraw below 25 floor > then blocks', () => {
    const result = evaluateMyCashbackWithdrawGate({
      ...base,
      ggcWithdrawAmountThb: 24,
      availableMcbThb: 24,
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      reason: 'ggc_withdraw_below_floor',
      message: expect.stringContaining(String(MCB_WITHDRAW_MIN_GGC_AMOUNT_THB)),
    });
  });

  it('given paired MCB below 25 floor > then blocks', () => {
    const result = evaluateMyCashbackWithdrawGate({
      ...base,
      availableMcbThb: 20,
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      reason: 'mcb_below_floor',
      message: expect.stringContaining(
        String(MCB_WITHDRAW_MIN_MCB_INCLUDED_THB),
      ),
    });
  });

  it('given available GGC below paired MCB (1A) > then blocks', () => {
    const result = evaluateMyCashbackWithdrawGate({
      ...base,
      availableGgcThb: 50,
      ggcWithdrawAmountThb: 60,
      availableMcbThb: 60,
      ggcWithdrawFeeThb: 20,
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: 'available_ggc_below_mcb' });
  });

  it('given GGC withdraw less than fee > then blocks', () => {
    const result = evaluateMyCashbackWithdrawGate({
      ...base,
      ggcWithdrawAmountThb: 25,
      ggcWithdrawFeeThb: 30,
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: 'ggc_cannot_cover_fee' });
  });

  it('given non-THB currency > then blocks', () => {
    const result = evaluateMyCashbackWithdrawGate({
      ...base,
      currency: 'USDT',
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: 'currency_not_thb' });
  });

  it('given MCB greater than GGC withdraw > then caps at GGC amount when floors pass', () => {
    expect(
      evaluateMyCashbackWithdrawGate({
        ...base,
        availableGgcThb: 100,
        ggcWithdrawAmountThb: 40,
        availableMcbThb: 80,
      }),
    ).toEqual({ ok: true, includedMcbThb: 40, reason: 'allowed' });
  });
});
