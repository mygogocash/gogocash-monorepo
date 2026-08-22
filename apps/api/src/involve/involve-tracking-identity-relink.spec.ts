import {
  buildInPlaceInvolveTrackingRelinkPatch,
  findUniqueInvolveTrackingReplacement,
  liveInvolveGenerateIds,
  normalizeInvolveBrandName,
} from './involve-tracking-identity-relink';

const catalog = {
  offer_id: 4216,
  merchant_id: 103062,
  offer_name: 'Trip.com - CPS',
  preview_url: 'https://www.trip.com/index',
};

const liveTrip = {
  offer_id: 5103,
  merchant_id: 103949,
  offer_name: 'Trip.com - CPS',
  preview_url: 'https://www.trip.com/index',
  tracking_link:
    'https://invl.app/aff_m?offer_id=103949&aff_id=23854&source=ia_api_offer',
};

describe('involve tracking identity relink', () => {
  it('normalizeInvolveBrandName > given punctuation noise > then compares equal', () => {
    expect(normalizeInvolveBrandName('Trip.com - CPS')).toBe('trip com cps');
    expect(normalizeInvolveBrandName('Trip.com - CPS')).toBe(
      normalizeInvolveBrandName('trip com cps'),
    );
  });

  it('findUniqueInvolveTrackingReplacement > given one live row with the same name and host > then returns it', () => {
    const hit = findUniqueInvolveTrackingReplacement(catalog, [
      liveTrip,
      {
        offer_id: 4883,
        merchant_id: 103729,
        offer_name: 'Agoda',
        preview_url: 'https://agoda.com',
        tracking_link: 'https://invl.me/aff_m?offer_id=103729',
      },
    ]);
    expect(hit).toEqual(liveTrip);
  });

  it('findUniqueInvolveTrackingReplacement > given two live rows with the same name and host > then returns null', () => {
    const hit = findUniqueInvolveTrackingReplacement(catalog, [
      liveTrip,
      {
        ...liveTrip,
        offer_id: 5104,
        merchant_id: 103950,
      },
    ]);
    expect(hit).toBeNull();
  });

  it('findUniqueInvolveTrackingReplacement > given only the catalog id still in the feed > then returns null', () => {
    const hit = findUniqueInvolveTrackingReplacement(catalog, [
      {
        offer_id: 4216,
        merchant_id: 103062,
        offer_name: 'Trip.com - CPS',
        preview_url: 'https://www.trip.com/index',
        tracking_link: 'https://invl.me/aff_m?offer_id=103062',
      },
    ]);
    expect(hit).toBeNull();
  });

  it('buildInPlaceInvolveTrackingRelinkPatch > given a live replacement > then writes only tracking identity', () => {
    const patch = buildInPlaceInvolveTrackingRelinkPatch(liveTrip);
    expect(patch).toMatchObject({
      tracking_link: liveTrip.tracking_link,
      provider_offer_id: 5103,
      provider_merchant_id: 103949,
      partner_availability: 'available',
    });
    expect(patch).not.toHaveProperty('offer_id');
    expect(patch).not.toHaveProperty('merchant_id');
    expect(patch).not.toHaveProperty('offer_name');
    expect(patch).not.toHaveProperty('logo');
    expect(patch).not.toHaveProperty('status');
    expect(patch).not.toHaveProperty('disabled');
  });

  it('buildInPlaceInvolveTrackingRelinkPatch > given an unsafe tracking_link > then returns null', () => {
    expect(
      buildInPlaceInvolveTrackingRelinkPatch({
        ...liveTrip,
        tracking_link: 'javascript:alert(1)',
      }),
    ).toBeNull();
  });

  it('liveInvolveGenerateIds > given a relinked brand > then mints with provider ids and keeps catalog ids', () => {
    expect(
      liveInvolveGenerateIds({
        offer_id: 4216,
        merchant_id: 103062,
        provider_offer_id: 5103,
        provider_merchant_id: 103949,
      }),
    ).toEqual({ offer_id: 5103, merchant_id: 103949 });
  });
});
