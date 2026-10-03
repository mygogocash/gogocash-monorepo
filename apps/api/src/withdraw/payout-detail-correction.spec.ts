import {
  isPayoutCorrectionField,
  normalizePayoutCorrectionFields,
  PAYOUT_CORRECTION_FIELDS,
  payoutCorrectionSatisfiedBy,
} from './payout-detail-correction';

describe('payout detail correction fields', () => {
  it('names exactly the snapshot fields a member may replace', () => {
    expect([...PAYOUT_CORRECTION_FIELDS]).toEqual([
      'account_number',
      'account_name',
      'bank_name',
    ]);
  });

  it('accepts only those field names', () => {
    expect(isPayoutCorrectionField('account_number')).toBe(true);
    expect(isPayoutCorrectionField(' amount ')).toBe(false);
    expect(isPayoutCorrectionField('status')).toBe(false);
  });

  it('normalises JSON arrays, comma-separated form values, and duplicates', () => {
    expect(
      normalizePayoutCorrectionFields([
        'account_number',
        'Account_Name',
        'account_number',
      ]),
    ).toEqual(['account_number', 'account_name']);
    expect(
      normalizePayoutCorrectionFields('account_number, bank_name, amount'),
    ).toEqual(['account_number', 'bank_name']);
  });

  it('drops empty or unknown input rather than inventing a field', () => {
    expect(normalizePayoutCorrectionFields(undefined)).toEqual([]);
    expect(normalizePayoutCorrectionFields('')).toEqual([]);
    expect(normalizePayoutCorrectionFields('amount_net')).toEqual([]);
  });
});

// #3113: one rule for the correction endpoint and the payout-method editor.
describe('payoutCorrectionSatisfiedBy', () => {
  const row = {
    account_number: '0000000001',
    account_name: 'Kanapuchr',
    bank_name: 'Krungthai',
  };
  const next = (over: Partial<typeof row> = {}) => ({ ...row, ...over });

  it('payoutCorrectionSatisfiedBy > given no named field > then the account number must change', () => {
    expect(payoutCorrectionSatisfiedBy(row, next())).toBe(false);
    expect(
      payoutCorrectionSatisfiedBy(row, next({ account_name: 'Other' })),
    ).toBe(false);
    expect(
      payoutCorrectionSatisfiedBy(row, next({ account_number: '1234567890' })),
    ).toBe(true);
  });

  it('payoutCorrectionSatisfiedBy > given the same number with separators > then it is not a change', () => {
    expect(
      payoutCorrectionSatisfiedBy(
        row,
        next({ account_number: ' 000-000 0001 ' }),
      ),
    ).toBe(false);
  });

  // Same key as the returned-transfer block (payoutAccountKey): a stored
  // number written with dots or full-width digits re-entered plainly is the
  // same account, so it cannot lift the block.
  it.each([
    ['dots', '000.000.0001'],
    [
      'full-width digits',
      '\uFF10\uFF10\uFF10\uFF10\uFF10\uFF10\uFF10\uFF10\uFF10\uFF11',
    ],
  ])(
    'payoutCorrectionSatisfiedBy > given the stored number written with %s and the same digits re-entered > then it is not a change',
    (_label, stored) => {
      expect(
        payoutCorrectionSatisfiedBy(
          { ...row, account_number: stored },
          next({ account_number: '0000000001' }),
        ),
      ).toBe(false);
    },
  );

  it('payoutCorrectionSatisfiedBy > given several named fields > then every one must change', () => {
    const flagged = {
      ...row,
      payout_correction_fields: ['account_name', 'bank_name'],
    };
    expect(
      payoutCorrectionSatisfiedBy(flagged, next({ account_name: 'Other' })),
    ).toBe(false);
    expect(
      payoutCorrectionSatisfiedBy(
        flagged,
        next({ account_name: 'Other', bank_name: 'KBank' }),
      ),
    ).toBe(true);
  });
});
