import {
  MISSING_ORDER_REJECTION_REASONS as CONTRACT_REASONS,
  isMissingOrderRejectionReason as contractIsReason,
} from '@gogocash/contracts';

import {
  MISSING_ORDER_REJECTION_REASONS as API_REASONS,
  isMissingOrderRejectionReason as apiIsReason,
} from './missing-order-rejection-reason';

/**
 * The API copies the claim rejection reasons instead of importing the contract
 * values (it takes `@gogocash/contracts` for types only). The app reads the
 * contract to choose the member's words, so a split here would show a member
 * the general line for a reason the server named.
 */
describe('missing order rejection reason contract parity', () => {
  it('lists the same reasons in the same order', () => {
    expect([...API_REASONS]).toEqual([...CONTRACT_REASONS]);
  });

  it('agrees on which values are reasons', () => {
    for (const value of [...API_REASONS, 'other', '', null, 42]) {
      expect(apiIsReason(value)).toBe(contractIsReason(value));
    }
  });
});
