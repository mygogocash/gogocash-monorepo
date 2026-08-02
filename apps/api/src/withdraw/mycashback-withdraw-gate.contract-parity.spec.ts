/**
 * Fence: API runtime duplicate must stay identical to @gogocash/contracts.
 * Same convention as guest-aff-sub.contract-parity.spec.ts.
 */
import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB as CONTRACT_MIN_AVAILABLE,
  MCB_WITHDRAW_MIN_GGC_AMOUNT_THB as CONTRACT_MIN_GGC,
  MCB_WITHDRAW_MIN_MCB_INCLUDED_THB as CONTRACT_MIN_MCB,
  evaluateMyCashbackWithdrawGate as contractEvaluate,
} from '../../../../packages/contracts/src/mycashback-withdraw-gate';
import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB as API_MIN_AVAILABLE,
  MCB_WITHDRAW_MIN_GGC_AMOUNT_THB as API_MIN_GGC,
  MCB_WITHDRAW_MIN_MCB_INCLUDED_THB as API_MIN_MCB,
  evaluateMyCashbackWithdrawGate as apiEvaluate,
} from './mycashback-withdraw-gate';

describe('mycashback withdraw gate contract parity', () => {
  it('shares the same B3 floor constants', () => {
    expect(API_MIN_AVAILABLE).toBe(CONTRACT_MIN_AVAILABLE);
    expect(API_MIN_GGC).toBe(CONTRACT_MIN_GGC);
    expect(API_MIN_MCB).toBe(CONTRACT_MIN_MCB);
    expect(API_MIN_AVAILABLE).toBe(50);
    expect(API_MIN_GGC).toBe(25);
    expect(API_MIN_MCB).toBe(25);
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
