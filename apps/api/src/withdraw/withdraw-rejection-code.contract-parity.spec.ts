/**
 * Fence: the API's withdrawal rejection codes must match packages/contracts,
 * which the apps read (#3473). A code the API writes that a client does not
 * know is the failure this stops.
 */
import {
  WITHDRAW_REJECTION_CODES as contractCodes,
  isWithdrawRejectionCode as contractIs,
} from '../../../../packages/contracts/src/index';
import {
  WITHDRAW_REJECTION_CODES as apiCodes,
  isWithdrawRejectionCode as apiIs,
} from './withdraw-rejection-code';

describe('withdrawal rejection code contract parity (#3473)', () => {
  it('given the shipped codes > then the API and the contract list the same codes, in order', () => {
    expect([...apiCodes]).toEqual(['payout_details_expired']);
    expect([...apiCodes]).toEqual([...contractCodes]);
  });

  it('given a known code and a probe that is not one > then the API and the contract guard agree', () => {
    expect(apiIs('payout_details_expired')).toBe(true);
    expect(contractIs('payout_details_expired')).toBe(true);
    for (const probe of ['unknown', '', null, 1, 'PAYOUT_DETAILS_EXPIRED']) {
      expect(apiIs(probe)).toBe(false);
      expect(contractIs(probe)).toBe(false);
    }
  });
});
