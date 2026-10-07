import {
  PUBLIC_COUPON_SELECT,
  couponBangkokBoundary,
  isPublicCouponEligible,
  parseBoolean,
  parseOptionalNumber,
  pickPublicCoupon,
} from './public-coupon-eligibility';

const MID_JULY = new Date('2026-07-15T12:00:00.000Z');

function coupon(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'c1',
    name: 'Deal',
    start_date: '2026-07-01',
    end_date: '2026-07-31',
    quantity: 0,
    disabled: false,
    ...overrides,
  };
}

describe('public-coupon-eligibility', () => {
  describe('parseBoolean', () => {
    it.each([
      [true, true],
      [false, false],
      ['true', true],
      [' TRUE ', true],
      ['false', false],
    ])('%p -> %p', (value, expected) => {
      expect(parseBoolean(value)).toBe(expected);
    });

    it.each([undefined, null, 1, 0, 'yes', ''])(
      'falls back for %p',
      (value) => {
        expect(parseBoolean(value)).toBe(false);
        expect(parseBoolean(value, true)).toBe(true);
      },
    );
  });

  describe('parseOptionalNumber', () => {
    it.each([
      [5, 5],
      [0, 0],
      ['12.5', 12.5],
      [' 3 ', 3],
    ])('%p -> %p', (value, expected) => {
      expect(parseOptionalNumber(value)).toBe(expected);
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, '', '  ', 'abc', null, {}])(
      'returns null for %p',
      (value) => {
        expect(parseOptionalNumber(value)).toBeNull();
      },
    );
  });

  describe('couponBangkokBoundary', () => {
    it('reads a bare date as the start or the end of that Bangkok day', () => {
      expect(
        new Date(couponBangkokBoundary('2026-07-15', '', false)!).toISOString(),
      ).toBe('2026-07-14T17:00:00.000Z');
      expect(
        new Date(
          couponBangkokBoundary('2026-07-15', undefined, true)!,
        ).toISOString(),
      ).toBe('2026-07-15T16:59:59.999Z');
    });

    it('applies HH:MM and HH:MM:SS as Bangkok wall-clock times', () => {
      expect(
        new Date(
          couponBangkokBoundary('2026-07-15', '22:00', false)!,
        ).toISOString(),
      ).toBe('2026-07-15T15:00:00.000Z');
      // An explicit end time is inclusive to the second, not to 59.999.
      expect(
        new Date(
          couponBangkokBoundary('2026-07-16', '09:30', true)!,
        ).toISOString(),
      ).toBe('2026-07-16T02:30:00.000Z');
      expect(
        new Date(
          couponBangkokBoundary('2026-07-16', ' 09:30:45 ', true)!,
        ).toISOString(),
      ).toBe('2026-07-16T02:30:45.000Z');
    });

    it('uses only the calendar prefix of an ISO timestamp string', () => {
      expect(
        new Date(
          couponBangkokBoundary('2026-07-15T23:00:00.000Z', '', false)!,
        ).toISOString(),
      ).toBe('2026-07-14T17:00:00.000Z');
    });

    it.each([
      ['impossible date', '2026-02-31', ''],
      ['non-string date', 20260715, ''],
      ['missing date', undefined, ''],
      ['garbage date', 'soon', ''],
      ['out-of-range hour', '2026-07-15', '24:00'],
      ['malformed time', '2026-07-15', '9:30'],
    ])('rejects a %s', (_label, date, time) => {
      expect(couponBangkokBoundary(date, time, false)).toBeNull();
      expect(couponBangkokBoundary(date, time, true)).toBeNull();
    });
  });

  describe('isPublicCouponEligible', () => {
    it('accepts a live, enabled coupon with unlimited inventory', () => {
      expect(isPublicCouponEligible(coupon(), MID_JULY)).toBe(true);
    });

    it.each([true, 'true'])('rejects disabled=%p', (disabled) => {
      expect(isPublicCouponEligible(coupon({ disabled }), MID_JULY)).toBe(
        false,
      );
    });

    it('rejects a missing or impossible window', () => {
      expect(
        isPublicCouponEligible(coupon({ start_date: undefined }), MID_JULY),
      ).toBe(false);
      expect(
        isPublicCouponEligible(coupon({ end_date: '2026-06-31' }), MID_JULY),
      ).toBe(false);
    });

    it('rejects an invalid clock', () => {
      expect(isPublicCouponEligible(coupon(), new Date(Number.NaN))).toBe(
        false,
      );
    });

    it('enforces the window inclusively in Bangkok time', () => {
      const timed = coupon({
        start_date: '2026-07-15',
        start_time: '22:00',
        end_date: '2026-07-16',
        end_time: '09:30',
      });
      expect(
        isPublicCouponEligible(timed, new Date('2026-07-15T14:59:59.999Z')),
      ).toBe(false);
      expect(
        isPublicCouponEligible(timed, new Date('2026-07-15T15:00:00.000Z')),
      ).toBe(true);
      expect(
        isPublicCouponEligible(timed, new Date('2026-07-16T02:30:00.000Z')),
      ).toBe(true);
      expect(
        isPublicCouponEligible(timed, new Date('2026-07-16T02:30:00.001Z')),
      ).toBe(false);
    });

    it.each([
      ['implicit unlimited (quantity 0, flag absent)', { quantity: 0 }, true],
      [
        'explicitly limited with no stock',
        { quantity: 0, unlimited_amount_enabled: false },
        false,
      ],
      ['limited with stock left', { quantity: 5, quantity_used: 4 }, true],
      ['limited and exhausted', { quantity: 5, quantity_used: 5 }, false],
      [
        'string quantities',
        {
          quantity: '5',
          quantity_used: '4',
          unlimited_amount_enabled: 'false',
        },
        true,
      ],
      [
        'explicit unlimited ignores usage',
        { quantity: 1, quantity_used: 9, unlimited_amount_enabled: true },
        true,
      ],
    ])('inventory: %s', (_label, overrides, expected) => {
      expect(isPublicCouponEligible(coupon(overrides), MID_JULY)).toBe(
        expected,
      );
    });
  });

  describe('pickPublicCoupon', () => {
    it('projects only the public allowlist and derives inventory', () => {
      const result = pickPublicCoupon(
        coupon({
          link: 'https://legacy.example/unsafe',
          internal_note: 'ops only',
          quantity: 5,
          quantity_used: 4,
          discount: 20,
          discount_type: 'cash',
        }),
      );
      expect(result).toMatchObject({
        _id: 'c1',
        name: 'Deal',
        discount: 20,
        discount_type: 'cash',
        unlimited_amount_enabled: false,
        remaining_quantity: 1,
      });
      expect(result).not.toHaveProperty('disabled');
      expect(result).not.toHaveProperty('quantity_used');
      expect(result).not.toHaveProperty('link');
      expect(result).not.toHaveProperty('internal_note');
    });

    it('hides the code unless code_enabled resolves true', () => {
      expect(
        pickPublicCoupon(coupon({ code: 'SECRET', code_enabled: false })),
      ).toMatchObject({ code: '', code_enabled: false });
      expect(pickPublicCoupon(coupon({ code: ' SAVE20 ' }))).toMatchObject({
        code: 'SAVE20',
        code_enabled: true,
      });
      expect(pickPublicCoupon(coupon({ code: '' }))).toMatchObject({
        code: '',
        code_enabled: false,
      });
    });

    it('reports unlimited inventory as a null remaining quantity', () => {
      expect(pickPublicCoupon(coupon({ quantity: 0 }))).toMatchObject({
        unlimited_amount_enabled: true,
        remaining_quantity: null,
      });
    });

    it('never reports negative remaining inventory', () => {
      expect(
        pickPublicCoupon(
          coupon({
            quantity: 2,
            quantity_used: 5,
            unlimited_amount_enabled: false,
          }),
        ),
      ).toHaveProperty('remaining_quantity', 0);
    });

    it('copies optional flags only when present', () => {
      const bare = pickPublicCoupon(coupon());
      expect(bare).not.toHaveProperty('one_time_use_enabled');
      expect(bare).not.toHaveProperty('max_cap_enabled');
      expect(
        pickPublicCoupon(
          coupon({ one_time_use_enabled: 'true', max_cap_enabled: 'false' }),
        ),
      ).toMatchObject({ one_time_use_enabled: true, max_cap_enabled: false });
    });

    it('allowlists populated offer fields and never publishes the partner link (#3130)', () => {
      const result = pickPublicCoupon(
        coupon({
          offer_id: {
            _id: 'o1',
            offer_name: 'Merchant',
            logo_circle: 'https://cdn.example/logo.png',
            tracking_link: ' https://track.example/exact?aff=1 ',
            commission_store: 12,
          },
        }),
      );
      expect(result.offer_id).toEqual({
        _id: 'o1',
        offer_name: 'Merchant',
        logo_circle: 'https://cdn.example/logo.png',
      });
      expect(result).toHaveProperty('link_available', true);
      expect(result).not.toHaveProperty('destination_url');
      expect(JSON.stringify(result)).not.toContain('track.example');
    });

    // #3130 — the app needs only "can this coupon open", never the partner URL.
    it('reports link_available: true for a populated offer with a safe link', () => {
      const result = pickPublicCoupon(
        coupon({
          offer_id: {
            _id: 'o1',
            tracking_link: ' https://invl.me/exact?aff=1 ',
          },
        }),
      );
      expect(result.link_available).toBe(true);
      expect(JSON.stringify(result)).not.toContain('invl.me');
    });

    it.each([
      'javascript:alert(1)',
      'https://user@track.example/exact',
      undefined,
    ])(
      'reports link_available: false for an unsafe or missing link: %p',
      (link) => {
        const result = pickPublicCoupon(
          coupon({ offer_id: { _id: 'o1', tracking_link: link } }),
        );
        expect(result.link_available).toBe(false);
      },
    );

    it('reports link_available: false for an unpopulated offer reference', () => {
      expect(pickPublicCoupon(coupon({ offer_id: 'o1' }))).toHaveProperty(
        'link_available',
        false,
      );
    });

    it.each([
      'javascript:alert(1)',
      'https://user@track.example/exact',
      undefined,
    ])('omits destination_url for an unsafe or missing link: %p', (link) => {
      const result = pickPublicCoupon(
        coupon({ offer_id: { _id: 'o1', tracking_link: link } }),
      );
      expect(result).not.toHaveProperty('destination_url');
    });

    it('leaves an unpopulated offer id reference untouched', () => {
      expect(pickPublicCoupon(coupon({ offer_id: 'o1' }))).toMatchObject({
        offer_id: 'o1',
      });
    });
  });

  describe('PUBLIC_COUPON_SELECT', () => {
    it('selects the allowlist plus the two fields eligibility needs', () => {
      const fields = PUBLIC_COUPON_SELECT.split(' ');
      expect(fields).toEqual(
        expect.arrayContaining([
          '_id',
          'code',
          'code_enabled',
          'offer_id',
          'start_date',
          'end_date',
          'start_time',
          'end_time',
          'quantity',
          'unlimited_amount_enabled',
          'disabled',
          'quantity_used',
        ]),
      );
      expect(fields).not.toContain('link');
      expect(new Set(fields).size).toBe(fields.length);
    });
  });
});
