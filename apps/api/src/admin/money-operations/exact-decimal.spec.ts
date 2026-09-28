import { involveCohortRange } from 'src/withdraw/cronjob/job.service';

import {
  decimalText,
  sumDecimals,
  sumDecimalsByCurrency,
} from './exact-decimal';

describe('involveCohortRange (shared by the monthly backstop and Refresh from partner)', () => {
  it('covers the whole calendar month, leap years included', () => {
    expect(involveCohortRange('2026-08')).toEqual({
      start_date: '2026-08-01',
      end_date: '2026-08-31',
    });
    expect(involveCohortRange('2028-02').end_date).toBe('2028-02-29');
  });

  it('rejects anything that is not YYYY-MM', () => {
    expect(() => involveCohortRange('2026-13')).toThrow('INVALID_COHORT');
    expect(() => involveCohortRange('2026-8')).toThrow('INVALID_COHORT');
  });
});

describe('exact-decimal', () => {
  it('sums values that binary floating point gets wrong', () => {
    // 0.1 + 0.2 === 0.30000000000000004 in IEEE doubles.
    expect(sumDecimals([0.1, 0.2])).toBe('0.3');
    expect(sumDecimals([220.87, 16622.72])).toBe('16843.59');
  });

  it('keeps every digit the stored value had, never rounding', () => {
    expect(sumDecimals([12.3456, 0.0001])).toBe('12.3457');
    expect(sumDecimals(['1.005', '2'])).toBe('3.005');
  });

  it('handles negatives, integers and an empty list', () => {
    expect(sumDecimals([10, -2.5])).toBe('7.5');
    expect(sumDecimals([-1, -0.25])).toBe('-1.25');
    expect(sumDecimals([])).toBe('0');
  });

  it('refuses a value it cannot represent exactly instead of guessing', () => {
    expect(() => sumDecimals([Number.NaN])).toThrow('NOT_A_DECIMAL');
    expect(() => sumDecimals(['12abc'])).toThrow('NOT_A_DECIMAL');
    expect(() => sumDecimals([1e21])).toThrow('NOT_A_DECIMAL');
  });

  it('treats missing values as zero only when told they are missing', () => {
    expect(decimalText(null)).toBeNull();
    expect(decimalText(undefined)).toBeNull();
    expect(decimalText(4.5)).toBe('4.5');
  });

  it('never mixes currencies into one total', () => {
    expect(
      sumDecimalsByCurrency([
        { amount: 1.1, currency: 'thb' },
        { amount: 2.2, currency: 'THB' },
        { amount: 3, currency: 'USD' },
        { amount: 4, currency: undefined },
      ]),
    ).toEqual({ THB: '3.3', USD: '3', unknown: '4' });
  });
});
