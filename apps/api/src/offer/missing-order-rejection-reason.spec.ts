import {
  MISSING_ORDER_REJECTION_REASONS,
  claimReasonFromConversionTypes,
  classifyClaimRejectionNote,
  isMissingOrderRejectionReason,
} from './missing-order-rejection-reason';

describe('missing-order claim rejection reasons (owner wording, 13 Nov 2026)', () => {
  it('names exactly the eight reasons the owner worded', () => {
    expect([...MISSING_ORDER_REJECTION_REASONS]).toEqual([
      'no_matching_click',
      'cancelled_or_returned',
      'terms_not_met',
      'cannot_track',
      'campaign_stopped',
      'wrong_details',
      'past_window',
      'already_tracked',
    ]);
  });

  it('isMissingOrderRejectionReason > given a listed reason > then true, otherwise false', () => {
    expect(isMissingOrderRejectionReason('wrong_details')).toBe(true);
    expect(isMissingOrderRejectionReason('fraud')).toBe(false);
    expect(isMissingOrderRejectionReason(null)).toBe(false);
  });

  describe('claimReasonFromConversionTypes > given the rejected order lines behind a claim', () => {
    it.each([
      ['shop_cant_find', 'no_matching_click'],
      ['another_link', 'no_matching_click'],
      ['cancelled_or_returned', 'cancelled_or_returned'],
      ['item_no_earn', 'terms_not_met'],
      ['shop_decided', 'terms_not_met'],
      ['repeat', 'already_tracked'],
    ])('a %s line > then the claim reads %s', (type, reason) => {
      expect(claimReasonFromConversionTypes([type])).toBe(reason);
    });

    it('an unsorted or missing type > then no reason (the general line shows)', () => {
      expect(claimReasonFromConversionTypes(['other'])).toBeNull();
      expect(claimReasonFromConversionTypes([null, undefined])).toBeNull();
      expect(claimReasonFromConversionTypes([])).toBeNull();
    });

    it('several lines > then the first line that names a reason wins', () => {
      expect(
        claimReasonFromConversionTypes(['other', 'cancelled_or_returned']),
      ).toBe('cancelled_or_returned');
    });
  });

  describe("classifyClaimRejectionNote > given Involve's claim refusal text", () => {
    it.each([
      ['Late submission', 'past_window'],
      ['Request submitted after 90 days', 'past_window'],
      ['Duplicate report', 'already_tracked'],
      ['Conversion already tracked', 'already_tracked'],
      ['No matching click found', 'no_matching_click'],
      ['Not match with advertiser report', 'no_matching_click'],
      ['Order cancelled', 'cancelled_or_returned'],
      ['Failed payment', 'cancelled_or_returned'],
      ['Refunded by customer', 'cancelled_or_returned'],
      ['Purchase outside cookie period', 'terms_not_met'],
      ['Prohibited promotion method (brand bidding)', 'terms_not_met'],
      ['Unsupported device or platform', 'cannot_track'],
      ['Offer inactive at time of purchase', 'campaign_stopped'],
      ['Offer paused', 'campaign_stopped'],
      ['Incorrect order ID', 'wrong_details'],
      ['Incomplete details: missing mandatory field', 'wrong_details'],
    ])('"%s" > then %s', (note, reason) => {
      expect(classifyClaimRejectionNote(note)).toBe(reason);
    });

    it('a note it cannot sort, or no note > then no reason', () => {
      expect(classifyClaimRejectionNote('See advertiser comment')).toBeNull();
      expect(classifyClaimRejectionNote('')).toBeNull();
      expect(classifyClaimRejectionNote(undefined)).toBeNull();
    });
  });
});
