import {
  boundedCardText,
  couponPromoValue,
  decimalToMinor,
  engagementBrandName,
} from './engagement-card-values';

describe('decimalToMinor', () => {
  it.each([
    [20, 2000],
    [19.9, 1990],
    ['19.99', 1999],
    ['1,299.5', 129950],
    [' 7 ', 700],
  ])('reads %p as %p hundredths', (value, expected) => {
    expect(decimalToMinor(value)).toBe(expected);
  });

  it.each([
    [20.005],
    [0.001],
    [0],
    [-5],
    ['1e3'],
    ['twenty'],
    [Number.NaN],
    [null],
    [undefined],
  ])('refuses %p rather than rounding a figure into existence', (value) => {
    expect(decimalToMinor(value)).toBeNull();
  });
});

describe('couponPromoValue', () => {
  it('upper-cases the stored currency and never invents one', () => {
    expect(
      couponPromoValue({
        discount: '1,000',
        discount_type: 'cash',
        discount_currency: ' usd ',
      }),
    ).toEqual({ type: 'cash', amountMinor: 100000, currency: 'USD' });
    expect(
      couponPromoValue({ discount: 10, discount_type: 'cash' }),
    ).toBeNull();
  });
});

describe('engagementBrandName', () => {
  const offer = { offer_name: 'shopee_th', offer_name_display: 'Shopee' };

  it('prefers the linked Brand name, then the display name, then the catalogue name', () => {
    expect(engagementBrandName(offer, { brand_name: ' Shopee Mall ' })).toBe(
      'Shopee Mall',
    );
    expect(engagementBrandName(offer, { brand_name: '  ' })).toBe('Shopee');
    expect(engagementBrandName(offer)).toBe('Shopee');
    expect(engagementBrandName({ offer_name: 'shopee_th' }, null)).toBe(
      'shopee_th',
    );
    expect(engagementBrandName({}, { brand_name: 42 })).toBe('');
  });

  it('drops partner programme text from the display and catalogue names (#2839)', () => {
    expect(
      engagementBrandName({ offer_name_display: 'Adidas MY - CPS' }, null),
    ).toBe('Adidas');
    expect(
      engagementBrandName({ offer_name: 'Shopee TH (KOL) - CPS' }, null),
    ).toBe('Shopee');
    // The linked Brand still wins over any cleaned partner name.
    expect(
      engagementBrandName(
        { offer_name_display: 'Uniqlo MY - CPS' },
        { brand_name: 'UNIQLO' },
      ),
    ).toBe('UNIQLO');
  });

  it('caps a long name at 160 code points', () => {
    const name = engagementBrandName({ offer_name_display: 'ก'.repeat(200) });
    expect(Array.from(name)).toHaveLength(160);
    expect(boundedCardText(`  ${'x'.repeat(159)} y`)).toBe('x'.repeat(159));
  });
});
