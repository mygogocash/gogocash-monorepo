/**
 * Fence: API runtime duplicate must stay identical to @gogocash/contracts.
 * Same convention as guest-aff-sub.contract-parity.spec.ts.
 */
import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB as CONTRACT_MIN_AVAILABLE,
  MCB_WITHDRAW_MIN_GGC_AMOUNT_THB as CONTRACT_MIN_GGC,
  evaluateMyCashbackWithdrawGate as contractEvaluate,
} from '../../../../packages/contracts/src/mycashback-withdraw-gate';
import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB as API_MIN_AVAILABLE,
  MCB_WITHDRAW_MIN_GGC_AMOUNT_THB as API_MIN_GGC,
  evaluateMyCashbackWithdrawGate as apiEvaluate,
} from './mycashback-withdraw-gate';

describe('mycashback withdraw gate contract parity', () => {
  // Both floors are GGC-side. There is deliberately no MCB-side floor
  // (founder-locked 2026-08-08) — MCB rides along at min() with no minimum.
  it('shares the same GGC-side floor constants', () => {
    expect(API_MIN_AVAILABLE).toBe(CONTRACT_MIN_AVAILABLE);
    expect(API_MIN_GGC).toBe(CONTRACT_MIN_GGC);
    expect(API_MIN_AVAILABLE).toBe(50);
    expect(API_MIN_GGC).toBe(25);
  });

  it('includes a sub-floor MCB balance identically on both copies', () => {
    const smallMcb = {
      includeMyCashback: true,
      currency: 'THB',
      availableGgcThb: 2233.94,
      ggcWithdrawAmountThb: 2233.94,
      availableMcbThb: 58.29,
      ggcWithdrawFeeThb: 20,
    };
    expect(apiEvaluate(smallMcb)).toEqual(contractEvaluate(smallMcb));
    expect(apiEvaluate(smallMcb)).toEqual({
      ok: true,
      includedMcbThb: 58.29,
      reason: 'allowed',
    });
  });

  it('evaluates the founder example identically on both copies', () => {
    const input = {
      includeMyCashback: true,
      currency: 'THB',
      availableGgcThb: 50,
      ggcWithdrawAmountThb: 25,
      availableMcbThb: 25,
      ggcWithdrawFeeThb: 20,
    };
    expect(apiEvaluate(input)).toEqual(contractEvaluate(input));
  });

  it('evaluates block reasons identically on both copies', () => {
    const blocked = {
      includeMyCashback: true,
      currency: 'THB',
      availableGgcThb: 40,
      ggcWithdrawAmountThb: 25,
      availableMcbThb: 25,
      ggcWithdrawFeeThb: 20,
    };
    expect(apiEvaluate(blocked)).toEqual(contractEvaluate(blocked));
  });
});
