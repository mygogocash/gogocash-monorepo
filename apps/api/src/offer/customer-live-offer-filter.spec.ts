import {
  customerLiveOfferClauses,
  customerLiveOfferFilter,
} from './customer-live-offer-filter';

describe('customer live offer rule', () => {
  it('hides disabled, unapproved and partner-unavailable offers', () => {
    expect(customerLiveOfferClauses()).toEqual({
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
    });
  });

  it('adds the country eligibility clause for a market', () => {
    const filter = customerLiveOfferFilter('TH') as { $and?: unknown[] };
    expect(filter.$and).toHaveLength(1);
    expect(JSON.stringify(filter.$and)).toContain('TH');
  });

  it('applies no country clause for a blank market', () => {
    expect(customerLiveOfferFilter('')).toEqual(customerLiveOfferClauses());
  });
});
