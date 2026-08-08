import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB,
  MCB_WITHDRAW_MIN_GGC_AMOUNT_THB,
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

  // Founder-locked 2026-08-08: the 50 THB floor is a GGC-side rule ONLY. MCB
  // carries no minimum of its own — it rides along at
  // min(GGC withdraw amount, available MCB). A small MyCashback balance is
  // therefore paid out instead of blocking the entire withdrawal, which is what
  // the old 25 THB `mcb_below_floor` rule did.
  it('given available MCB below the old 25 floor > then includes the full MCB balance', () => {
    expect(
      evaluateMyCashbackWithdrawGate({ ...base, availableMcbThb: 20 }),
    ).toEqual({ ok: true, includedMcbThb: 20, reason: 'allowed' });
  });

  it('given available MCB of 1 THB > then includes 1 THB rather than blocking', () => {
    expect(
      evaluateMyCashbackWithdrawGate({ ...base, availableMcbThb: 1 }),
    ).toEqual({ ok: true, includedMcbThb: 1, reason: 'allowed' });
  });

  // The founder's two worked examples (1,000 THB GGC / 100 THB MCB), locked in
  // so the pairing rule cannot silently drift again.
  it('given 1000 GGC and 100 MCB > when withdrawing 500 GGC > then includes 100 MCB', () => {
    expect(
      evaluateMyCashbackWithdrawGate({
        includeMyCashback: true,
        currency: 'THB',
        availableGgcThb: 1000,
        ggcWithdrawAmountThb: 500,
        availableMcbThb: 100,
        ggcWithdrawFeeThb: 20,
      }),
    ).toEqual({ ok: true, includedMcbThb: 100, reason: 'allowed' });
  });

  it('given 1000 GGC and 100 MCB > when withdrawing 80 GGC > then includes 80 MCB', () => {
    expect(
      evaluateMyCashbackWithdrawGate({
        includeMyCashback: true,
        currency: 'THB',
        availableGgcThb: 1000,
        ggcWithdrawAmountThb: 80,
        availableMcbThb: 100,
        ggcWithdrawFeeThb: 20,
      }),
    ).toEqual({ ok: true, includedMcbThb: 80, reason: 'allowed' });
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
