import {
  adminPartnerReversalProjection,
  hasOpenPartnerReversal,
  isPartnerReversalLine,
  labelOpenPartnerReversal,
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

describe('admin take-back label (#3107 D3-B follow-up 2)', () => {
  it('adminPartnerReversalProjection projects the marker under its own key, fresh on every call', () => {
    const first = adminPartnerReversalProjection();
    const second = adminPartnerReversalProjection();
    expect(first).toEqual({
      admin_partner_reversal_open_at: '$partner_reversal_open_at',
    });
    expect(first).not.toBe(second);
  });

  it('labelOpenPartnerReversal marks only a row whose marker is a real date, and deletes the key from every row', () => {
    const rows: Array<Record<string, unknown>> = [
      {
        _id: 'open',
        admin_partner_reversal_open_at: new Date('2026-10-29T00:00:00Z'),
      },
      { _id: 'none' },
      { _id: 'null', admin_partner_reversal_open_at: null },
      { _id: 'text', admin_partner_reversal_open_at: '2026-10-29' },
      { _id: 'bad', admin_partner_reversal_open_at: new Date('x') },
    ];
    labelOpenPartnerReversal(rows);
    expect(
      rows.map((row) => ({
        id: row._id,
        marked: row.partner_reversal_open ?? null,
        key: 'admin_partner_reversal_open_at' in row,
      })),
    ).toEqual([
      { id: 'open', marked: true, key: false },
      { id: 'none', marked: null, key: false },
      { id: 'null', marked: null, key: false },
      { id: 'text', marked: null, key: false },
      { id: 'bad', marked: null, key: false },
    ]);
  });

  it('isPartnerReversalLine reads only an object', () => {
    expect(
      isPartnerReversalLine({ partner_reversal: { kind: 'restore' } }),
    ).toBe(true);
    expect(isPartnerReversalLine({})).toBe(false);
    expect(isPartnerReversalLine({ partner_reversal: null })).toBe(false);
    expect(isPartnerReversalLine({ partner_reversal: 'take_back' })).toBe(
      false,
    );
  });
});
