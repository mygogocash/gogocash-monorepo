/**
 * Fence: API runtime vocabulary must match packages/contracts (#3131).
 */
import {
  CONVERSION_REJECTION_REASON_TYPES as contractTypes,
  isConversionRejectionReasonType as contractIs,
} from '../../../../packages/contracts/src/index';
import {
  CONVERSION_REJECTION_REASON_TYPES as apiTypes,
  isConversionRejectionReasonType as apiIs,
} from './conversion-rejection-reason';

describe('conversion rejection reason contract parity', () => {
  it('agrees on the reason types, in the same order', () => {
    expect(apiTypes).toEqual([...contractTypes]);
  });

  it('agrees on the type guard for every probe', () => {
    for (const probe of [
      ...contractTypes,
      'other',
      'unknown',
      '',
      null,
      1,
    ]) {
      expect(apiIs(probe)).toBe(contractIs(probe));
    }
  });
});
