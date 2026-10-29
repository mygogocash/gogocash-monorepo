import {
  hasOpenPartnerReversal,
  PARTNER_REVERSAL_ROW_FIELDS,
} from './partner-reversal';

/*
 * #3107 D3-B: the take-back marker. A row is open only while it carries a real
 * date, and the field list is what the ingest strips from every feed.
 */
describe('partner reversal marker (#3107 D3-B)', () => {
  it('hasOpenPartnerReversal reads only a real date as open', () => {
    expect(
      hasOpenPartnerReversal({
        partner_reversal_open_at: new Date('2026-10-29T00:00:00Z'),
      }),
    ).toBe(true);
    expect(
      hasOpenPartnerReversal({ partner_reversal_open_at: new Date('x') }),
    ).toBe(false);
    expect(
      hasOpenPartnerReversal({ partner_reversal_open_at: '2026-10-29' }),
    ).toBe(false);
    expect(hasOpenPartnerReversal(null)).toBe(false);
    expect(hasOpenPartnerReversal(undefined)).toBe(false);
    expect(hasOpenPartnerReversal({})).toBe(false);
  });

  it('PARTNER_REVERSAL_ROW_FIELDS names both marker fields', () => {
    expect([...PARTNER_REVERSAL_ROW_FIELDS]).toEqual([
      'partner_reversal_open_at',
      'partner_reversal_count',
    ]);
  });
});
