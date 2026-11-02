import {
  applyAutoBrandCardTags,
  autoExtraCashbackTag,
  autoGrabCouponTag,
  formatUpsizeDateRange,
  isLiveGrabCoupon,
  resolveUpsizeTagStatus,
  rollupBrandCoupons,
  rollupBrandUpsize,
} from './auto-brand-card-tags';
import { isAutoBrandCardTagsEnabled } from './auto-brand-card-tags.enabled';

/** 11 Nov 2026 12:00 Bangkok — inside a typical 11–12 Nov window. */
const INSIDE = Date.parse('2026-11-11T05:00:00.000Z');
/** Just before 11 Nov 00:00 Bangkok. */
const BEFORE = Date.parse('2026-11-10T16:59:59.999Z');
/** Just after 12 Nov 23:59:59 Bangkok. */
const AFTER = Date.parse('2026-11-12T17:00:00.001Z');
/** Bangkok midnight edge: 11 Nov 00:00:00 exactly. */
const AT_START = Date.parse('2026-11-10T17:00:00.000Z');
/** Bangkok end-of-day edge: 12 Nov 23:59:59. */
const AT_END = Date.parse('2026-11-12T16:59:59.000Z');

const WINDOW = {
  _id: 'offer-app',
  offer_name: 'Shopee TH - App',
  upsize_start_date: '2026-11-11',
  upsize_end_date: '2026-11-12',
  upsize_special_commission: 8,
};

function coupon(partial: Record<string, unknown>) {
  return {
    disabled: false,
    start_date: '2026-11-01',
    end_date: '2026-11-30',
    quantity: 10,
    quantity_used: 0,
    code: 'SAVE10',
    code_enabled: true,
    offer_id: 'offer-cps',
    ...partial,
  };
}

describe('isAutoBrandCardTagsEnabled (#3984)', () => {
  const saved = process.env.AUTO_BRAND_CARD_TAGS_ENABLED;

  afterEach(() => {
    if (saved === undefined) delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
    else process.env.AUTO_BRAND_CARD_TAGS_ENABLED = saved;
  });

  it('is off unless the env is the literal 1', () => {
    delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
    expect(isAutoBrandCardTagsEnabled()).toBe(false);
    process.env.AUTO_BRAND_CARD_TAGS_ENABLED = 'true';
    expect(isAutoBrandCardTagsEnabled()).toBe(false);
    process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '0';
    expect(isAutoBrandCardTagsEnabled()).toBe(false);
    process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
    expect(isAutoBrandCardTagsEnabled()).toBe(true);
  });
});

describe('resolveUpsizeTagStatus (#3984)', () => {
  it('returns scheduled before the Bangkok start, live inside, and null after the end', () => {
    expect(resolveUpsizeTagStatus(WINDOW, BEFORE)).toBe('scheduled');
    expect(resolveUpsizeTagStatus(WINDOW, AT_START)).toBe('live');
    expect(resolveUpsizeTagStatus(WINDOW, INSIDE)).toBe('live');
    expect(resolveUpsizeTagStatus(WINDOW, AT_END)).toBe('live');
    expect(resolveUpsizeTagStatus(WINDOW, AFTER)).toBeNull();
  });

  it('drops an offer with no upsize fields', () => {
    expect(resolveUpsizeTagStatus({ _id: 'x' }, INSIDE)).toBeNull();
  });

  it('treats a date-only window as 00:00:00–23:59:59 Bangkok', () => {
    const dateOnly = {
      ...WINDOW,
      upsize_start_time: undefined,
      upsize_end_time: undefined,
    };
    expect(resolveUpsizeTagStatus(dateOnly, AT_START)).toBe('live');
    expect(resolveUpsizeTagStatus(dateOnly, AT_END)).toBe('live');
    expect(
      resolveUpsizeTagStatus(dateOnly, Date.parse('2026-11-12T17:00:00.001Z')),
    ).toBeNull();
  });
});

describe('rollupBrandUpsize (#3984)', () => {
  it('prefers a Live program over a Scheduled one', () => {
    const live = {
      ...WINDOW,
      _id: 'live',
      offer_name: 'Shopee TH - App',
      upsize_start_date: '2026-11-01',
      upsize_end_date: '2026-11-30',
    };
    const scheduled = {
      ...WINDOW,
      _id: 'soon',
      offer_name: 'Shopee TH - CPS',
      upsize_start_date: '2026-12-01',
      upsize_end_date: '2026-12-02',
    };
    expect(rollupBrandUpsize([scheduled, live], INSIDE)).toEqual({
      status: 'live',
      program: 'Shopee TH - App',
      start_date: '2026-11-01',
      end_date: '2026-11-30',
      offer_id: 'live',
    });
  });

  it('ignores an ended upsize', () => {
    expect(
      rollupBrandUpsize(
        [
          {
            ...WINDOW,
            upsize_start_date: '2026-10-01',
            upsize_end_date: '2026-10-02',
          },
        ],
        INSIDE,
      ),
    ).toBeNull();
  });
});

describe('isLiveGrabCoupon (#3984)', () => {
  const now = new Date(INSIDE);

  it('counts a shop-visible coupon that has a code', () => {
    expect(isLiveGrabCoupon(coupon({}), now)).toBe(true);
  });

  it('rejects an expired coupon, a coupon without a code, and a disabled code', () => {
    expect(
      isLiveGrabCoupon(
        coupon({ end_date: '2026-11-01', end_time: '00:00:00' }),
        now,
      ),
    ).toBe(false);
    expect(isLiveGrabCoupon(coupon({ code: '  ' }), now)).toBe(false);
    expect(isLiveGrabCoupon(coupon({ code_enabled: false }), now)).toBe(false);
    expect(isLiveGrabCoupon(coupon({ disabled: true }), now)).toBe(false);
  });
});

describe('rollupBrandCoupons / autoGrabCouponTag (#3984)', () => {
  const now = new Date(INSIDE);

  it('rolls live coupons onto the program with the most, and totals every live code', () => {
    const summary = rollupBrandCoupons({
      coupons: [
        coupon({ offer_id: 'cps', code: 'A' }),
        coupon({ offer_id: 'cps', code: 'B' }),
        coupon({ offer_id: 'app', code: 'C' }),
        coupon({ offer_id: 'cps', code: '', code_enabled: true }),
      ],
      offersById: new Map([
        ['cps', { name: 'Shopee TH - CPS' }],
        ['app', { name: 'Shopee TH - App' }],
      ]),
      now,
    });
    expect(summary).toEqual({
      live_count: 3,
      program: 'Shopee TH - CPS',
      offer_id: 'cps',
    });
  });

  it('autoGrabCouponTag is true only when at least one live coded coupon exists', () => {
    expect(autoGrabCouponTag([coupon({})], now)).toBe(true);
    expect(autoGrabCouponTag([coupon({ code: '' })], now)).toBe(false);
  });
});

describe('applyAutoBrandCardTags (#3984)', () => {
  it('leaves hand-set tags alone when the switch is off', () => {
    expect(
      applyAutoBrandCardTags({
        stored: {
          extra_cashback_tag: true,
          grab_coupon_tag: false,
          brand_category_enabled: true,
          brand_category_label: 'Marketplace',
        },
        autoEnabled: false,
        extraCashback: false,
        grabCoupon: true,
      }),
    ).toMatchObject({
      extra_cashback_tag: true,
      grab_coupon_tag: false,
      brand_category_label: 'Marketplace',
    });
  });

  it('replaces Extra cashback and Grab Coupon when the switch is on', () => {
    expect(
      applyAutoBrandCardTags({
        stored: {
          extra_cashback_tag: false,
          grab_coupon_tag: false,
          brand_category_enabled: true,
          brand_category_label: 'Marketplace',
        },
        autoEnabled: true,
        extraCashback: true,
        grabCoupon: true,
      }),
    ).toMatchObject({
      extra_cashback_tag: true,
      grab_coupon_tag: true,
      brand_category_label: 'Marketplace',
    });
  });

  it('Extra cashback follows Live only, not Scheduled', () => {
    expect(autoExtraCashbackTag(WINDOW, BEFORE)).toBe(false);
    expect(autoExtraCashbackTag(WINDOW, INSIDE)).toBe(true);
    expect(autoExtraCashbackTag(WINDOW, AFTER)).toBe(false);
  });
});

describe('formatUpsizeDateRange (#3984)', () => {
  it('formats as dd/mm/yyyy the way Brand info draws it', () => {
    expect(formatUpsizeDateRange('2026-11-11', '2026-11-12')).toBe(
      '11/11/2026 to 12/11/2026',
    );
  });
});
