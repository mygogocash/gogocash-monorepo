import {
  couponBangkokBoundary,
  isPublicCouponEligible,
  parseBoolean,
  parseOptionalNumber,
} from './public-coupon-eligibility';

// Production port: only the eligibility half of v2's module is ported (the
// projection stays in offer.service.ts), so v2's `pickPublicCoupon` and
// `PUBLIC_COUPON_SELECT` blocks are left out.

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
});
