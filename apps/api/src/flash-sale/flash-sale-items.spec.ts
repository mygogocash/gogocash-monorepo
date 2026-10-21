import { Types } from 'mongoose';
import { findForbiddenEngagementFields } from '@gogocash/contracts';

import {
  FLASH_SALE_COUPON_SELECT,
  FLASH_SALE_OFFER_SELECT,
  flashSaleMediaUrl,
  toBrandFlashSaleItem,
  toCouponFlashSaleItem,
} from './flash-sale-items';
import { couponPromoValue } from 'src/offer/engagement-card-values';

const OFFER_ID = new Types.ObjectId('64b000000000000000000001');
const COUPON_ID = new Types.ObjectId('64c000000000000000000001');
const BRAND_ID = new Types.ObjectId('64d000000000000000000001');

// Media trust is decided against the configured media origin. Pin the default
// so a developer's local R2_PUBLIC_BASE_URL cannot change these results.
let savedMediaOrigin: string | undefined;
beforeAll(() => {
  savedMediaOrigin = process.env.R2_PUBLIC_BASE_URL;
  delete process.env.R2_PUBLIC_BASE_URL;
});
afterAll(() => {
  if (savedMediaOrigin === undefined) delete process.env.R2_PUBLIC_BASE_URL;
  else process.env.R2_PUBLIC_BASE_URL = savedMediaOrigin;
});

function offerRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: OFFER_ID,
    offer_name: 'shopee_th',
    offer_name_display: 'Shopee',
    logo_desktop: 'https://media.gogocash.co/offers/shopee-logo.webp',
    banner_mobile: 'https://media.gogocash.co/offers/shopee-banner.webp',
    // Fields a careless projection would leak. The mapper must drop them.
    tracking_link: 'https://invol.co/aff_c?offer_id=1&aff_id=2',
    competitor_rates: [{ name: 'x', rate: '5%' }],
    ...overrides,
  };
}

function couponRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: COUPON_ID,
    name: '  ฿50 off orders over ฿500  ',
    offer_id: OFFER_ID,
    discount: 50,
    discount_type: 'cash',
    discount_currency: 'thb',
    code: 'SECRET50',
    link: 'https://shopee.co.th/voucher',
    ...overrides,
  };
}

describe('flash-sale projections', () => {
  it('never loads a voucher code, a tracking link or a destination', () => {
    for (const select of [FLASH_SALE_COUPON_SELECT, FLASH_SALE_OFFER_SELECT]) {
      const fields = select.split(/\s+/);
      for (const banned of [
        'code',
        'link',
        'tracking_link',
        'destination_url',
        'competitor_rates',
      ]) {
        expect(fields).not.toContain(banned);
      }
    }
  });

  it('loads the fields the Brand presentation and the shop-detail gate read', () => {
    const fields = FLASH_SALE_OFFER_SELECT.split(/\s+/);
    for (const needed of [
      'brand_id',
      'logo_asset',
      'banner_asset',
      'source',
      'offer_id',
      'merchant_id',
    ]) {
      expect(fields).toContain(needed);
    }
  });

  it('loads the member-rate fields resolveOfferCashbackLabel reads for the brand rate, never the partner terms (#3129)', () => {
    const fields = FLASH_SALE_OFFER_SELECT.split(/\s+/);
    expect(fields).toContain('commission_store');
    expect(fields).toContain('product_type');
    expect(fields).not.toContain('commissions');
  });

  it('loads every field isPublicCouponEligible reads', () => {
    const fields = FLASH_SALE_COUPON_SELECT.split(/\s+/);
    for (const needed of [
      'disabled',
      'start_date',
      'start_time',
      'end_date',
      'end_time',
      'quantity',
      'quantity_used',
      'unlimited_amount_enabled',
      'offer_id',
    ]) {
      expect(fields).toContain(needed);
    }
  });
});

describe('flashSaleMediaUrl', () => {
  it('keeps a plain https URL', () => {
    expect(flashSaleMediaUrl(' https://media.gogocash.co/a.webp ')).toBe(
      'https://media.gogocash.co/a.webp',
    );
  });

  it.each([
    ['http (mixed content / downgrade)', 'http://media.gogocash.co/a.webp'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['data URI', 'data:image/png;base64,AAAA'],
    ['embedded credentials', 'https://user:pass@media.gogocash.co/a.webp'],
    ['bare Drive id', '1AbCdEfGhIjKlMnOpQrStUv'],
    ['relative path', '/offers/a.webp'],
    ['blank', '   '],
    ['non-string', 42],
    ['over 2048 chars', `https://media.gogocash.co/${'a'.repeat(2048)}`],
  ])('drops %s', (_label, value) => {
    expect(flashSaleMediaUrl(value)).toBeNull();
  });
});

describe('couponPromoValue', () => {
  it('sends a percent value as-is', () => {
    expect(
      couponPromoValue({ discount: 15, discount_type: 'percent' }),
    ).toEqual({ type: 'percent', percent: 15 });
  });

  it('sends cash as integer hundredths with an upper-case currency', () => {
    expect(
      couponPromoValue({
        discount: 19.99,
        discount_type: 'cash',
        discount_currency: 'thb',
      }),
    ).toEqual({ type: 'cash', amountMinor: 1999, currency: 'THB' });
  });

  it.each([
    ['zero percent', { discount: 0, discount_type: 'percent' }],
    ['over 100 percent', { discount: 150, discount_type: 'percent' }],
    [
      'negative cash',
      { discount: -5, discount_type: 'cash', discount_currency: 'THB' },
    ],
    [
      'zero cash',
      { discount: 0, discount_type: 'cash', discount_currency: 'THB' },
    ],
    ['cash without a currency', { discount: 50, discount_type: 'cash' }],
    [
      'cash with a malformed currency',
      { discount: 50, discount_type: 'cash', discount_currency: 'baht' },
    ],
    ['legacy row without a type', { discount: 50 }],
    ['non-numeric discount', { discount: 'fifty', discount_type: 'percent' }],
    // Same strict money parse as the home feed: never rounded into a figure.
    [
      'cash with more than two decimals',
      { discount: 20.005, discount_type: 'cash', discount_currency: 'THB' },
    ],
    [
      'cash that would round to zero',
      { discount: 0.001, discount_type: 'cash', discount_currency: 'THB' },
    ],
  ])('returns null for %s (no invented or "0% off" tag)', (_label, row) => {
    expect(couponPromoValue(row)).toBeNull();
  });
});

describe('toCouponFlashSaleItem', () => {
  it('builds the card from allowlisted fields only', () => {
    const item = toCouponFlashSaleItem(couponRow(), offerRow());

    expect(item).toEqual({
      kind: 'coupon',
      id: COUPON_ID.toHexString(),
      brandId: OFFER_ID.toHexString(),
      brandName: 'Shopee',
      logoUrl: 'https://media.gogocash.co/offers/shopee-logo.webp',
      imageUrl: 'https://media.gogocash.co/offers/shopee-banner.webp',
      title: '฿50 off orders over ฿500',
      value: { type: 'cash', amountMinor: 5000, currency: 'THB' },
    });
    expect(findForbiddenEngagementFields(item)).toEqual([]);
    expect(JSON.stringify(item)).not.toContain('SECRET50');
    expect(JSON.stringify(item)).not.toContain('invol.co');
  });

  it('never sends a cashbackRate on a coupon, even when the parent offer has one', () => {
    const item = toCouponFlashSaleItem(
      couponRow(),
      offerRow({ commission_store: '8' }),
    );
    expect(item).not.toHaveProperty('cashbackRate');
  });

  it('never sends claimedPct in v1 (the quantity_used writer is unverified)', () => {
    const item = toCouponFlashSaleItem(
      couponRow({ quantity: 100, quantity_used: 40 }),
      offerRow(),
    );
    expect(item).not.toHaveProperty('claimedPct');
  });

  it('falls back to offer_name and null media', () => {
    const item = toCouponFlashSaleItem(
      couponRow(),
      offerRow({
        offer_name_display: '  ',
        logo_desktop: 'http://insecure/logo.png',
        banner_mobile: undefined,
      }),
    );
    expect(item?.brandName).toBe('shopee_th');
    expect(item?.logoUrl).toBeNull();
    expect(item?.imageUrl).toBeNull();
  });

  it('names the card after the linked Brand first, like the home feed', () => {
    const brand = { _id: BRAND_ID, brand_name: '  Shopee Official  ' };
    const offer = offerRow({ brand_id: BRAND_ID });
    expect(toCouponFlashSaleItem(couponRow(), offer, brand)?.brandName).toBe(
      'Shopee Official',
    );
    expect(toBrandFlashSaleItem(offer, brand)).toMatchObject({
      brandName: 'Shopee Official',
      title: 'Shopee Official',
    });
    // A blank Brand name falls back to the offer display name.
    expect(
      toCouponFlashSaleItem(couponRow(), offer, {
        _id: BRAND_ID,
        brand_name: ' ',
      })?.brandName,
    ).toBe('Shopee');
  });

  it('names the card without partner programme text (#2839)', () => {
    expect(
      toCouponFlashSaleItem(
        couponRow(),
        offerRow({ offer_name_display: 'Shopee TH (KOL) - CPS' }),
      )?.brandName,
    ).toBe('Shopee');
    expect(
      toBrandFlashSaleItem(
        offerRow({ offer_name_display: '', offer_name: 'Adidas MY - CPS' }),
      ),
    ).toMatchObject({ brandName: 'Adidas', title: 'Adidas' });
  });

  it('skips a coupon with no usable title or brand name', () => {
    expect(
      toCouponFlashSaleItem(couponRow({ name: '   ' }), offerRow()),
    ).toBeNull();
    expect(
      toCouponFlashSaleItem(
        couponRow(),
        offerRow({ offer_name_display: '', offer_name: '' }),
      ),
    ).toBeNull();
  });
});

describe('flash sale card media (media host + Brand presentation)', () => {
  const PARTNER = 'https://cdn.partner.example';

  it('never sends a partner or CDN logo or banner, even over https', () => {
    const offer = offerRow({
      logo: `${PARTNER}/legacy.png`,
      logo_desktop: `${PARTNER}/x.png`,
      logo_mobile: `${PARTNER}/m.png`,
      logo_circle: `${PARTNER}/c.png`,
      banner: `${PARTNER}/b.png`,
      banner_mobile: `${PARTNER}/bm.png`,
    });
    for (const item of [
      toCouponFlashSaleItem(couponRow(), offer),
      toBrandFlashSaleItem(offer),
    ]) {
      expect(item?.logoUrl).toBeNull();
      expect(item?.imageUrl).toBeNull();
      expect(JSON.stringify(item)).not.toContain('partner.example');
    }
  });

  it('prefers the linked Brand media-host assets over the offer legacy media', () => {
    const brand = {
      _id: BRAND_ID,
      brand_name: 'Shopee Brand',
      logo: 'https://media.gogocash.co/brands/shopee.webp',
      logo_circle: 'https://media.gogocash.co/brands/shopee-circle.webp',
      banner: 'https://media.gogocash.co/brand-banners/shopee.webp',
    };
    const offer = offerRow({ brand_id: BRAND_ID });
    const coupon = toCouponFlashSaleItem(couponRow(), offer, brand);
    const card = toBrandFlashSaleItem(offer, brand);
    for (const item of [coupon, card]) {
      expect(item?.logoUrl).toBe(
        'https://media.gogocash.co/brands/shopee-circle.webp',
      );
      expect(item?.imageUrl).toBe(
        'https://media.gogocash.co/brand-banners/shopee.webp',
      );
    }
  });

  it('drops an untrusted Brand asset and falls back to the trusted offer media', () => {
    const brand = {
      _id: BRAND_ID,
      logo_circle: `${PARTNER}/brand-circle.png`,
      banner: `${PARTNER}/brand-banner.png`,
    };
    const item = toBrandFlashSaleItem(offerRow({ brand_id: BRAND_ID }), brand);
    expect(item?.logoUrl).toBe(
      'https://media.gogocash.co/offers/shopee-logo.webp',
    );
    expect(item?.imageUrl).toBe(
      'https://media.gogocash.co/offers/shopee-banner.webp',
    );
  });

  it('follows R2_PUBLIC_BASE_URL as the one trusted media origin', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://pub-abc.r2.dev';
    try {
      const item = toBrandFlashSaleItem(offerRow());
      expect(item?.logoUrl).toBeNull();
      expect(item?.imageUrl).toBeNull();
    } finally {
      delete process.env.R2_PUBLIC_BASE_URL;
    }
  });
});

describe('toBrandFlashSaleItem', () => {
  it('builds a brand card with no invented value', () => {
    const item = toBrandFlashSaleItem(offerRow());
    expect(item).toEqual({
      kind: 'brand',
      id: OFFER_ID.toHexString(),
      brandId: OFFER_ID.toHexString(),
      brandName: 'Shopee',
      logoUrl: 'https://media.gogocash.co/offers/shopee-logo.webp',
      imageUrl: 'https://media.gogocash.co/offers/shopee-banner.webp',
      title: 'Shopee',
      value: null,
      cashbackRate: null,
    });
    expect(findForbiddenEngagementFields(item)).toEqual([]);
  });

  it("carries the offer's customer cashback text as cashbackRate, never as a value", () => {
    const item = toBrandFlashSaleItem(offerRow({ commission_store: '8' }));
    expect(item?.cashbackRate).toBe('8%');
    expect(item?.value).toBeNull();
    expect(findForbiddenEngagementFields(item)).toEqual([]);
  });

  it('#3129 > given only partner commissions > then the rate is null, never partner x 70%', () => {
    const item = toBrandFlashSaleItem(
      offerRow({ commissions: [{ rate: '10%' }, { rate: '4%' }] }),
    );
    expect(item?.cashbackRate).toBeNull();
    expect(JSON.stringify(item)).not.toMatch(/7%|10%/);
  });

  it('#3129 > given member product-type rows under a 0 headline > then the highest row is the rate', () => {
    const item = toBrandFlashSaleItem(
      offerRow({
        commission_store: 0,
        commissions: [{ rate: '13.37%' }],
        product_type: [
          { name: 'Electronics', pay_in: 'cashback', commission_info: '4.44' },
          { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
        ],
      }),
    );
    expect(item?.cashbackRate).toBe('6.66%');
  });

  it.each([
    ['no economics', {}],
    ['a zero store rate and no commissions', { commission_store: '0' }],
    ['non-numeric commission text', { commissions: [{ rate: 'varies' }] }],
  ])('sends a null rate for %s (no invented number)', (_label, overrides) => {
    expect(toBrandFlashSaleItem(offerRow(overrides))?.cashbackRate).toBeNull();
  });

  it('never turns competitor rates into the brand rate', () => {
    const item = toBrandFlashSaleItem(
      offerRow({ competitor_rates: [{ name: 'rival', rate: '25%' }] }),
    );
    expect(item?.cashbackRate).toBeNull();
    expect(JSON.stringify(item)).not.toContain('25%');
  });

  it('skips an offer without an id or a name', () => {
    expect(toBrandFlashSaleItem(offerRow({ _id: 'not-an-id' }))).toBeNull();
    expect(
      toBrandFlashSaleItem(
        offerRow({ offer_name_display: '', offer_name: '' }),
      ),
    ).toBeNull();
  });
});
