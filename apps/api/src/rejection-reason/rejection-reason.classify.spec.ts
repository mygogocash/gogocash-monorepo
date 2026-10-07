import {
  classifyRejectionReason,
  normalizePartnerNoteKey,
} from './rejection-reason.classify';

describe('classifyRejectionReason (#3131)', () => {
  it('maps the Involve advertiser-report note to shop_cant_find', () => {
    expect(
      classifyRejectionReason({
        affiliateRemarks: 'Not match with advertiser report',
        conversionStatus: 'rejected',
      }),
    ).toEqual({
      type: 'shop_cant_find',
      source: 'exact',
      unmapped: false,
      noteKey: 'not match with advertiser report',
    });
  });

  it('normalises casing, spacing and a trailing full stop on the exact note', () => {
    expect(
      classifyRejectionReason({
        affiliateRemarks: '  NOT  match with Advertiser   Report. ',
        conversionStatus: 'rejected',
      }).type,
    ).toBe('shop_cant_find');
  });

  it('uses cancelled_or_returned when the note is empty on a cancelled/reversed row', () => {
    for (const status of ['cancelled', 'reversed', 'rejected', 'declined']) {
      expect(
        classifyRejectionReason({
          affiliateRemarks: '',
          conversionStatus: status,
        }).type,
      ).toBe('cancelled_or_returned');
    }
  });

  it('matches keyword rules for another_link, item_no_earn, repeat', () => {
    expect(
      classifyRejectionReason({
        affiliateRemarks: 'Customer used another link before payment',
        conversionStatus: 'rejected',
      }).type,
    ).toBe('another_link');
    expect(
      classifyRejectionReason({
        affiliateRemarks: 'Item not eligible for cashback',
        conversionStatus: 'rejected',
      }).type,
    ).toBe('item_no_earn');
    expect(
      classifyRejectionReason({
        affiliateRemarks: 'Duplicate of ticket 4512',
        conversionStatus: 'rejected',
      }).type,
    ).toBe('repeat');
  });

  it('stamps other and flags unmapped for an unknown note', () => {
    expect(
      classifyRejectionReason({
        affiliateRemarks: 'Weird partner jargon XYZ',
        conversionStatus: 'rejected',
      }),
    ).toEqual({
      type: 'other',
      source: 'fallback',
      unmapped: true,
      noteKey: 'weird partner jargon xyz',
    });
  });

  it('prefers an admin override over exact and keyword maps', () => {
    const overrides = new Map<string, 'repeat'>([
      [normalizePartnerNoteKey('Not match with advertiser report'), 'repeat'],
    ]);
    expect(
      classifyRejectionReason({
        affiliateRemarks: 'Not match with advertiser report',
        conversionStatus: 'rejected',
        noteOverrides: overrides,
      }).type,
    ).toBe('repeat');
  });

  it('returns null when the status is not a rejection', () => {
    expect(
      classifyRejectionReason({
        affiliateRemarks: 'Not match with advertiser report',
        conversionStatus: 'pending',
      }).type,
    ).toBeNull();
  });
});
