import { mapImpactActionToConversionPayload } from './impact.mappers';

const MEMBER = '64b7f0c2a1b2c3d4e5f60718';

const APPROVED_ACTION = {
  Id: '19816.5432.123456',
  CampaignId: 50251,
  CampaignName: 'PopAi',
  State: 'APPROVED',
  Payout: '61.73',
  Amount: '1234.50',
  Currency: 'thb',
  EventDate: '2026-09-14T10:30:01-07:00',
  SubId1: MEMBER,
  CustomerCity: 'Bangkok',
  CustomerRegion: 'BKK',
  CustomerCountry: 'TH',
  CustomerArea: '1',
  token: 'x',
};

describe('mapImpactActionToConversionPayload (#3111)', () => {
  it('given an APPROVED action > then it maps to the conversion the ingest reads', () => {
    expect(mapImpactActionToConversionPayload(APPROVED_ACTION)).toEqual({
      conversion_id: 7721718207479464,
      provider_conversion_id: '19816.5432.123456',
      source: 'impact',
      offer_id: 50251,
      merchant_id: 50251,
      offer_name: 'PopAi',
      aff_sub1: `user_id:${MEMBER}`,
      conversion_status: 'approved',
      datetime_conversion: new Date('2026-09-14T10:30:01-07:00'),
      currency: 'THB',
      sale_amount: 1234.5,
      payout: 61.73,
      raw: expect.any(Object),
    });
  });

  it('given an APPROVED action > then raw keeps the order fields and never the customer location', () => {
    const raw = mapImpactActionToConversionPayload(APPROVED_ACTION)
      ?.raw as Record<string, unknown>;

    expect(raw).toMatchObject({
      source: 'impact_pull',
      Id: '19816.5432.123456',
      State: 'APPROVED',
      SubId1: MEMBER,
    });
    for (const key of [
      'CustomerCity',
      'CustomerRegion',
      'CustomerCountry',
      'CustomerArea',
      'token',
    ]) {
      expect(raw).not.toHaveProperty(key);
    }
  });

  it.each([
    ['PENDING', 'pending'],
    ['REVERSED', 'rejected'],
    ['approved', 'approved'],
    ['LOCKED', 'pending'],
  ])('given State %s > then conversion_status is %s', (state, status) => {
    const mapped = mapImpactActionToConversionPayload({
      ...APPROVED_ACTION,
      State: state,
    });

    expect(mapped?.conversion_status).toBe(status);
  });

  it('given no State > then the order waits as pending', () => {
    const mapped = mapImpactActionToConversionPayload({
      ...APPROVED_ACTION,
      State: undefined,
    });

    expect(mapped?.conversion_status).toBe('pending');
  });

  it('given no Id > then there is no order to store', () => {
    expect(
      mapImpactActionToConversionPayload({ ...APPROVED_ACTION, Id: undefined }),
    ).toBeNull();
  });

  it('given no SubId1 > then aff_sub1 is undefined', () => {
    const mapped = mapImpactActionToConversionPayload({
      ...APPROVED_ACTION,
      SubId1: undefined,
    });

    expect(mapped?.aff_sub1).toBeUndefined();
  });

  it('given a SubId1 that already reads user_id: > then it is kept as is', () => {
    const mapped = mapImpactActionToConversionPayload({
      ...APPROVED_ACTION,
      SubId1: `user_id:${MEMBER}`,
    });

    expect(mapped?.aff_sub1).toBe(`user_id:${MEMBER}`);
  });

  it('given no CampaignId > then offer and merchant are 0, which no mint matches', () => {
    const mapped = mapImpactActionToConversionPayload({
      ...APPROVED_ACTION,
      CampaignId: undefined,
    });

    expect(mapped).toMatchObject({ offer_id: 0, merchant_id: 0 });
  });

  it.each([undefined, '', '   '])(
    'given Currency %p > then the action is not mapped, never priced as USD',
    (currency) => {
      const mapped = mapImpactActionToConversionPayload({
        ...APPROVED_ACTION,
        Currency: currency,
      });

      expect(mapped).toBeNull();
    },
  );
});
