/**
 * Fence: the API's rejection reason vocabulary must match packages/contracts,
 * which the customer app reads (#3131).
 */
import {
  CONVERSION_REJECTION_REASON_TYPES as contractTypes,
  isConversionRejectionReasonType as contractIs,
} from '../../../../packages/contracts/src/index';
import {
  CONVERSION_REJECTION_REASON_TYPES as apiTypes,
  isConversionRejectionReasonType as apiIs,
} from './conversion-rejection-reason';

describe('conversion rejection reason contract parity (#3131)', () => {
  it('agrees on the reason types, in the same order', () => {
    expect([...apiTypes]).toEqual([...contractTypes]);
  });

  it('agrees on the type guard for every probe', () => {
    for (const probe of [...contractTypes, 'unknown', '', null, 1]) {
      expect(apiIs(probe)).toBe(contractIs(probe));
    }
  });
});
