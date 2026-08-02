import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
  foldPaidToApproved,
} from './conversion-status';

describe('foldPaidToApproved', () => {
  it('given paid > then returns approved', () => {
    expect(foldPaidToApproved('paid')).toBe('approved');
  });

  it('given approved > then returns approved unchanged', () => {
    expect(foldPaidToApproved('approved')).toBe('approved');
  });

  it('given rejected > then passes through untouched', () => {
    expect(foldPaidToApproved('rejected')).toBe('rejected');
  });

  it('given an unrecognised vendor status > then passes through untouched', () => {
    expect(foldPaidToApproved('some_new_vendor_status')).toBe(
      'some_new_vendor_status',
    );
  });
});

describe('canonicalConversionStatus', () => {
  it('given paid > then returns approved', () => {
    expect(canonicalConversionStatus('paid')).toBe(
      CANONICAL_APPROVED_CONVERSION_STATUS,
    );
  });

  it('given mixed case and padding > then returns approved', () => {
    expect(canonicalConversionStatus('  PAID  ')).toBe('approved');
    expect(canonicalConversionStatus('Paid')).toBe('approved');
  });

  it('given Approved with odd casing > then normalises to approved', () => {
    expect(canonicalConversionStatus('APPROVED')).toBe('approved');
  });

  /**
   * The load-bearing difference from the write-path normalizers, which default
   * to `pending`. A read must not invent a status — defaulting here would move
   * status-less legacy rows into the pending-cashback bucket.
   */
  it('given undefined > then returns empty string, NOT pending', () => {
    expect(canonicalConversionStatus(undefined)).toBe('');
  });

  it('given null > then returns empty string, NOT pending', () => {
    expect(canonicalConversionStatus(null)).toBe('');
  });

  it('given whitespace only > then returns empty string', () => {
    expect(canonicalConversionStatus('   ')).toBe('');
  });

  it('given quarantined > then preserves the app-owned sentinel', () => {
    expect(canonicalConversionStatus('quarantined')).toBe('quarantined');
  });
});
