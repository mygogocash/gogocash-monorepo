import {
  REJECTION_NOTICE_CONNECTOR as CONTRACT_CONNECTOR,
  REJECTION_REASON_LABELS as CONTRACT_LABELS,
  REJECTION_REASON_TYPES as CONTRACT_TYPES,
  formatRejectionNotice as contractFormat,
  isRejectionReasonType as contractIsType,
} from '@gogocash/contracts';

import {
  REJECTION_NOTICE_CONNECTOR as API_CONNECTOR,
  REJECTION_REASON_LABELS as API_LABELS,
  REJECTION_REASON_TYPES as API_TYPES,
  formatRejectionNotice as apiFormat,
  isRejectionReasonType as apiIsType,
} from './rejection-reason.types';

describe('rejection reason contract parity (#3131)', () => {
  it('agrees on the six reason types, in the same order', () => {
    expect([...API_TYPES]).toEqual([...CONTRACT_TYPES]);
  });

  it('agrees on every label and notice connector', () => {
    expect(API_LABELS).toEqual(CONTRACT_LABELS);
    expect(API_CONNECTOR).toEqual(CONTRACT_CONNECTOR);
  });

  it('agrees on isRejectionReasonType for probes', () => {
    const probes = [...CONTRACT_TYPES, 'unknown', '', null, 1] as const;
    for (const probe of probes) {
      expect(apiIsType(probe)).toBe(contractIsType(probe));
    }
  });

  it('agrees on formatRejectionNotice for each type and locale', () => {
    for (const type of CONTRACT_TYPES) {
      for (const locale of ['en', 'th', 'vi'] as const) {
        const input = { brand: 'Shopee', reasonType: type, locale };
        expect(apiFormat(input)).toBe(contractFormat(input));
      }
    }
  });
});
