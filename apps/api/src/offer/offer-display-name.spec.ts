import {
  parsePartnerProgrammeName,
  resolveCustomerOfferName,
} from './offer-display-name';

describe('parsePartnerProgrammeName (#2839)', () => {
  // Every raw name below is copied from the production list in #2839.
  it.each([
    ['Adidas MY - CPS', 'Adidas'],
    ['Adidas ID - CPS', 'Adidas'],
    ['Adidas VN - CPS', 'Adidas'],
    ['Bernardelli Store Global - CPS', 'Bernardelli Store'],
    ['Blibli (ID) - CPS', 'Blibli'],
    ['Charles & Keith (MY) CPS', 'Charles & Keith'],
    ['Crezu PH - CPA', 'Crezu'],
    ['Eat Cake Today MY - CPS', 'Eat Cake Today'],
    ['Expedia (PH) - CPS', 'Expedia'],
    ['FusionHome AI - CPA + CPS', 'FusionHome AI'],
    ['Galleon (PH) (NEW)', 'Galleon'],
    ['Gother (TH) - CPS', 'Gother'],
    ['Gramedia CPS', 'Gramedia'],
    ['Hotels.com (IN) - CPS', 'Hotels.com'],
    ['Lightinthebox Global CPS', 'Lightinthebox'],
    ["Lotus's MY  - CPS", "Lotus's"],
    ['OPPO India (CPS)', 'OPPO India'],
    ['HP India - CPS', 'HP India'],
    ['Ringgit Plus Credit Card MY - CPL', 'Ringgit Plus Credit Card'],
    ['Ringgit Plus Personal Loan MY - CPA', 'Ringgit Plus Personal Loan'],
    ['Shopee Bonus ID (General) - CPS', 'Shopee'],
    ['Shopee Food ID - CPS', 'Shopee Food'],
    ['Shopee ID (General) - CPS', 'Shopee'],
    ['Shopee TH (KOL) - CPS', 'Shopee'],
    ['Shopee TW - CPS', 'Shopee'],
    ['Simply Wholesale (Global) - CPS', 'Simply Wholesale'],
    ['Taobao (Deeplinkable) - CPS', 'Taobao'],
    ['Taobao (Non-deeplinkable) - CPS', 'Taobao'],
    ['Traveloka PH', 'Traveloka'],
    ['XP-PEN SG - CPS', 'XP-PEN'],
    ['Zalora (HK)', 'Zalora'],
    ['Poplook (MY)', 'Poplook'],
    ['Decathlon (SG)', 'Decathlon'],
  ])('%s -> %s', (raw, expected) => {
    expect(parsePartnerProgrammeName(raw).name).toBe(expected);
  });

  it.each([
    // A parenthesised word that is not a market or programme tag is part of
    // the brand's own name.
    ['Omio (GoEuro)', 'Omio (GoEuro)'],
    // Full country names outside parentheses read as the brand's own name.
    ['Watsons Malaysia', 'Watsons Malaysia'],
    ['Singapore Airlines', 'Singapore Airlines'],
    // Only listed market codes are stripped: AI is Anguilla's ISO code, and
    // here it is part of the brand.
    ['Lazada', 'Lazada'],
    ['Trip.com', 'Trip.com'],
    ['Lazada Talent (TH)', 'Lazada Talent'],
  ])('keeps the brand part of %s', (raw, expected) => {
    expect(parsePartnerProgrammeName(raw).name).toBe(expected);
  });

  it('never strips a name down to nothing', () => {
    expect(parsePartnerProgrammeName('MY').name).toBe('MY');
    expect(parsePartnerProgrammeName('(SG)').name).toBe('(SG)');
    expect(parsePartnerProgrammeName('CPS').name).toBe('CPS');
    expect(parsePartnerProgrammeName('Global').name).toBe('Global');
  });

  it('handles blank and missing input', () => {
    expect(parsePartnerProgrammeName('')).toEqual({
      name: '',
      marketTags: [],
      limitedProgramme: false,
    });
    expect(parsePartnerProgrammeName(undefined).name).toBe('');
    expect(parsePartnerProgrammeName(null).name).toBe('');
    expect(parsePartnerProgrammeName('   ').name).toBe('');
  });

  it('parses repeated spaces and adversarial tags in linear time without ReDoS', () => {
    const startedAt = Date.now();
    expect(
      parsePartnerProgrammeName(`Shop${' '.repeat(60_000)}Global`).name,
    ).toBe('Shop');
    expect(
      parsePartnerProgrammeName(`Shop${' '.repeat(60_000)}(Custom Tag)`).name,
    ).toBe('Shop (Custom Tag)');
    expect(parsePartnerProgrammeName(`Brand CPA + CPS`).name).toBe('Brand');
    expect(Date.now() - startedAt).toBeLessThan(250);
  });

  it('records the market codes it strips, as ISO-2', () => {
    expect(parsePartnerProgrammeName('Expedia (SG) - CPS').marketTags).toEqual([
      'SG',
    ]);
    expect(parsePartnerProgrammeName('Adidas MY - CPS').marketTags).toEqual([
      'MY',
    ]);
    expect(
      parsePartnerProgrammeName('Hotels.com (IN) - CPS').marketTags,
    ).toEqual(['IN']);
    expect(parsePartnerProgrammeName('Brand (Malaysia)').marketTags).toEqual([
      'MY',
    ]);
    expect(
      parsePartnerProgrammeName('Taobao (Deeplinkable) - CPS').marketTags,
    ).toEqual([]);
    expect(
      parsePartnerProgrammeName('Simply Wholesale (Global) - CPS').marketTags,
    ).toEqual([]);
  });

  it('flags sub-programmes that are narrower than the main programme', () => {
    expect(
      parsePartnerProgrammeName('Shopee TH (KOL) - CPS').limitedProgramme,
    ).toBe(true);
    expect(
      parsePartnerProgrammeName('Shopee Bonus ID (General) - CPS')
        .limitedProgramme,
    ).toBe(true);
    expect(
      parsePartnerProgrammeName('Taobao (Non-deeplinkable) - CPS')
        .limitedProgramme,
    ).toBe(true);
    expect(parsePartnerProgrammeName('Shopee TH - CPS').limitedProgramme).toBe(
      false,
    );
    expect(
      parsePartnerProgrammeName('Taobao (Deeplinkable) - CPS').limitedProgramme,
    ).toBe(false);
  });
});

describe('resolveCustomerOfferName (#2839)', () => {
  it('uses the linked Brand name first', () => {
    expect(
      resolveCustomerOfferName({
        brandName: ' Adidas ',
        offer_name_display: 'Adidas MY - CPS',
        offer_name: 'Adidas MY - CPS',
      }),
    ).toBe('Adidas');
  });

  it('then the admin display name, with programme text stripped', () => {
    expect(
      resolveCustomerOfferName({
        offer_name_display: 'Shopee TH (KOL) - CPS',
        offer_name: 'Shopee TH (KOL) - CPS',
      }),
    ).toBe('Shopee');
    expect(
      resolveCustomerOfferName({
        offer_name_display: 'Expedia',
        offer_name: 'Expedia (MY) - CPS',
      }),
    ).toBe('Expedia');
  });

  it('then the partner programme name when the display name is empty', () => {
    expect(
      resolveCustomerOfferName({
        offer_name_display: '',
        offer_name: 'Gother (TH) - CPS',
      }),
    ).toBe('Gother');
  });

  it('returns an empty string when there is no name at all (offer 520)', () => {
    expect(
      resolveCustomerOfferName({ offer_name_display: '', offer_name: '' }),
    ).toBe('');
    expect(resolveCustomerOfferName({})).toBe('');
  });
});
