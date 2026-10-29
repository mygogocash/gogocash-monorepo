import {
  mapImpactActionToConversionPayload,
  mapImpactNoticeToConversionPayload,
} from './impact.mappers';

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

describe('mapImpactNoticeToConversionPayload (#3111 slice 2)', () => {
  it('given an APPROVED notice > then it is stored as pending, never approved, and the word stays in raw (D36)', () => {
    const mapped = mapImpactNoticeToConversionPayload(APPROVED_ACTION);
    expect(mapped).toMatchObject({
      conversion_id: 7721718207479464,
      provider_conversion_id: '19816.5432.123456',
      source: 'impact',
      offer_id: 50251,
      merchant_id: 50251,
      aff_sub1: `user_id:${MEMBER}`,
      conversion_status: 'pending',
      currency: 'THB',
    });
    expect(mapped?.raw).toMatchObject({
      State: 'APPROVED',
      source: 'impact_notice',
    });
  });

  it('given a lower-case approved word > then it is still pending', () => {
    const mapped = mapImpactNoticeToConversionPayload({
      ...APPROVED_ACTION,
      State: 'approved',
    });

    expect(mapped?.conversion_status).toBe('pending');
  });

  it('PIN: given a REVERSED notice > then it rejects', () => {
    const mapped = mapImpactNoticeToConversionPayload({
      ...APPROVED_ACTION,
      State: 'REVERSED',
    });

    expect(mapped?.conversion_status).toBe('rejected');
  });

  it('PIN: given a PENDING, unknown or missing word > then it waits as pending', () => {
    for (const State of ['PENDING', 'MODIFIED', undefined]) {
      const mapped = mapImpactNoticeToConversionPayload({
        ...APPROVED_ACTION,
        State,
      });

      expect(mapped?.conversion_status).toBe('pending');
    }
  });

  it('given no readable EventDate or CreationDate > then nothing is stored', () => {
    const withoutDate: Record<string, unknown> = { ...APPROVED_ACTION };
    delete withoutDate.EventDate;
    expect(mapImpactNoticeToConversionPayload(withoutDate)).toBeNull();

    const badDate = { ...APPROVED_ACTION, EventDate: 'not a date' };
    expect(mapImpactNoticeToConversionPayload(badDate)).toBeNull();

    const withCreation = {
      ...withoutDate,
      CreationDate: '2026-09-14T10:30:01-07:00',
    };
    const mapped = mapImpactNoticeToConversionPayload(withCreation);
    expect(mapped?.datetime_conversion).toEqual(
      new Date('2026-09-14T10:30:01-07:00'),
    );
  });

  it('PIN: given no Id, no Currency, or an Id sent twice > then nothing is stored', () => {
    const withoutId: Record<string, unknown> = { ...APPROVED_ACTION };
    delete withoutId.Id;
    const withoutCurrency: Record<string, unknown> = { ...APPROVED_ACTION };
    delete withoutCurrency.Currency;
    const twoIds = { ...APPROVED_ACTION, Id: ['A-1', 'A-2'] };

    expect(mapImpactNoticeToConversionPayload(withoutId)).toBeNull();
    expect(mapImpactNoticeToConversionPayload(withoutCurrency)).toBeNull();
    expect(mapImpactNoticeToConversionPayload(twoIds)).toBeNull();
  });

  it('PIN: given a token and customer location in the notice > then raw keeps neither', () => {
    const mapped = mapImpactNoticeToConversionPayload(APPROVED_ACTION);
    const raw = mapped?.raw as Record<string, unknown>;
    for (const field of [
      'token',
      'CustomerCity',
      'CustomerRegion',
      'CustomerCountry',
      'CustomerArea',
    ]) {
      expect(raw).not.toHaveProperty(field);
    }
  });

  it.each([
    ['blank', ''],
    ['non-numeric', 'abc'],
    ['an unfilled macro', '{CampaignId}'],
    ['zero', 0],
    ['negative', -1],
    ['fractional', 1.5],
    ['above the safe integer range', '9007199254740993'],
  ])(
    'given CampaignId %s > then nothing is stored, since the first write fixes offer_id',
    (_label, campaignId) => {
      expect(
        mapImpactNoticeToConversionPayload({
          ...APPROVED_ACTION,
          CampaignId: campaignId,
        }),
      ).toBeNull();
    },
  );

  it.each([
    ['missing', undefined],
    ['an unfilled macro', '{SubId1}'],
    ['an unfilled macro with the prefix', 'user_id:{SubId1}'],
    ['23 hex digits', '64b7f0c2a1b2c3d4e5f6071'],
    ['a letter before 24 hex digits', `x${MEMBER}`],
    ['a digit after 24 hex digits', `${MEMBER}0`],
  ])(
    'given SubId1 %s > then nothing is stored, since the first write fixes aff_sub1',
    (_label, subId1) => {
      expect(
        mapImpactNoticeToConversionPayload({
          ...APPROVED_ACTION,
          SubId1: subId1,
        }),
      ).toBeNull();
    },
  );

  it.each([
    ['as a bare 24-hex id', MEMBER],
    ['with the user_id: prefix', `user_id:${MEMBER}`],
  ])(
    'PIN: given SubId1 %s > then aff_sub1 is user_id:<hex>',
    (_label, subId1) => {
      expect(
        mapImpactNoticeToConversionPayload({
          ...APPROVED_ACTION,
          SubId1: subId1,
        }),
      ).toMatchObject({ aff_sub1: `user_id:${MEMBER}` });
    },
  );
});
