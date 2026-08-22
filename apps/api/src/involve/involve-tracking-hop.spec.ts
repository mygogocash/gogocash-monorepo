import { classifyInvolveTrackingHop, mapPool } from './involve-tracking-hop';

describe('classifyInvolveTrackingHop', () => {
  it('classifyInvolveTrackingHop > given Involve pause title on 200 > then paused_interstitial', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 200,
        body: '<html><head><title>Double A Thailand is not available - Special Offer for You!</title></head></html>',
      }),
    ).toBe('paused_interstitial');
  });

  it('classifyInvolveTrackingHop > given 302 off Involve onto a merchant host > then merchant', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 302,
        location: 'https://s.shopee.co.th/a?utm_source=InvolveAsia',
      }),
    ).toBe('merchant');
  });

  it('classifyInvolveTrackingHop > given 302 with previous_offer_id on Involve > then identity_remap', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 302,
        location:
          'https://invl.app/aff_c?offer_id=103949&previous_offer_id=103062',
      }),
    ).toBe('identity_remap');
  });

  it('classifyInvolveTrackingHop > given 302 that stays on Involve without remap > then unknown', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 302,
        location: 'https://invl.me/aff_m?offer_id=103949',
      }),
    ).toBe('unknown');
  });

  it('classifyInvolveTrackingHop > given 200 without the pause title > then unknown', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 200,
        body: '<html><title>Involve Asia</title><p>Loading</p></html>',
      }),
    ).toBe('unknown');
  });

  it('classifyInvolveTrackingHop > given a 5xx > then unknown', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 502,
        body: 'Double A Thailand is not available - Special Offer for You!',
      }),
    ).toBe('unknown');
  });
});

describe('mapPool', () => {
  it('mapPool > given concurrency smaller than the list > then maps every item once', async () => {
    const seen: number[] = [];
    const out = await mapPool([1, 2, 3, 4, 5], 2, async (n) => {
      seen.push(n);
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50]);
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });
});
