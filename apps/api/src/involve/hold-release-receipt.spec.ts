import {
  HOLD_RELEASE_FIELD,
  holdReleaseOf,
  leftReviewableHold,
} from './hold-release-receipt';

const AT = new Date('2026-10-22T03:00:00.000Z');
const RECEIPT = {
  at: AT,
  by: 'ops@gogocash.co',
  reason: 'unmatched_attribution',
};

describe('holdReleaseOf (#3108)', () => {
  it('reads the receipt a release wrote', () => {
    expect(holdReleaseOf({ [HOLD_RELEASE_FIELD]: RECEIPT })).toEqual(RECEIPT);
  });

  it('accepts an ISO timestamp and reads it as a date', () => {
    expect(
      holdReleaseOf({
        [HOLD_RELEASE_FIELD]: { ...RECEIPT, at: AT.toISOString() },
      }),
    ).toEqual(RECEIPT);
  });

  it.each([
    ['a missing by', { at: AT, reason: 'unmatched_attribution' }],
    ['a blank by', { ...RECEIPT, by: '   ' }],
    ['an unknown reason', { ...RECEIPT, reason: 'amount_out_of_range' }],
    ['a bad at', { ...RECEIPT, at: 'not a date' }],
    ['a missing at', { by: RECEIPT.by, reason: RECEIPT.reason }],
    ['an array', [RECEIPT]],
  ])('reads %s as no receipt', (_label, value) => {
    expect(holdReleaseOf({ [HOLD_RELEASE_FIELD]: value })).toBeNull();
  });

  it('never reads a receipt found only under raw', () => {
    expect(
      holdReleaseOf({
        raw: { [HOLD_RELEASE_FIELD]: RECEIPT, released_at: AT.toISOString() },
      }),
    ).toBeNull();
  });

  it('reads no receipt from a missing row', () => {
    expect(holdReleaseOf(null)).toBeNull();
    expect(holdReleaseOf(undefined)).toBeNull();
  });
});

describe('leftReviewableHold (#3108)', () => {
  it.each([
    [
      'a row still held',
      {
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      },
      false,
    ],
    [
      'an approval that was held for attribution',
      { conversion_status: 'approved', flag_reason: 'unmatched_attribution' },
      true,
    ],
    [
      'an approval held for an amount guard',
      { conversion_status: 'approved', flag_reason: 'amount_out_of_range' },
      false,
    ],
    [
      'a pending row with a receipt',
      { conversion_status: 'pending', [HOLD_RELEASE_FIELD]: RECEIPT },
      true,
    ],
    ['no row', null, false],
  ])('%s', (_label, row, expected: boolean) => {
    expect(leftReviewableHold(row)).toBe(expected);
  });
});
