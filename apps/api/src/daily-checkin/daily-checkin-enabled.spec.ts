import {
  DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV,
  DAILY_CHECKIN_COUPON_ENABLED_ENV,
  DAILY_CHECKIN_COUPON_TTL_DAYS_ENV,
  DAILY_CHECKIN_ENABLED_ENV,
  DAILY_CHECKIN_SCHEDULE_ENV,
  isDailyCheckinCouponEnabled,
  isDailyCheckinEnabled,
  resolveDailyCheckinConfig,
  resolveDailyCheckinCouponDailyAlert,
} from './daily-checkin-enabled';

const APPROVED = '5,10,15,20,25,35,50';

describe('Daily Rewards server switches', () => {
  it.each([undefined, '', '0', 'true', 'TRUE', 'yes', 'on', ' 1', '1 ', '01'])(
    'keeps DAILY_CHECKIN_ENABLED off for %p (only the literal "1" is on)',
    (value) => {
      expect(
        isDailyCheckinEnabled({ [DAILY_CHECKIN_ENABLED_ENV]: value }),
      ).toBe(false);
      expect(
        isDailyCheckinCouponEnabled({
          [DAILY_CHECKIN_COUPON_ENABLED_ENV]: value,
        }),
      ).toBe(false);
    },
  );

  it('turns each switch on only at the literal "1", independently', () => {
    expect(isDailyCheckinEnabled({ [DAILY_CHECKIN_ENABLED_ENV]: '1' })).toBe(
      true,
    );
    expect(
      isDailyCheckinCouponEnabled({ [DAILY_CHECKIN_ENABLED_ENV]: '1' }),
    ).toBe(false);
    expect(
      isDailyCheckinCouponEnabled({ [DAILY_CHECKIN_COUPON_ENABLED_ENV]: '1' }),
    ).toBe(true);
  });

  it('reads process.env per call, so a flip needs no restart', () => {
    const previous = process.env[DAILY_CHECKIN_ENABLED_ENV];
    try {
      delete process.env[DAILY_CHECKIN_ENABLED_ENV];
      expect(isDailyCheckinEnabled()).toBe(false);
      process.env[DAILY_CHECKIN_ENABLED_ENV] = '1';
      expect(isDailyCheckinEnabled()).toBe(true);
      process.env[DAILY_CHECKIN_ENABLED_ENV] = '0';
      expect(isDailyCheckinEnabled()).toBe(false);
    } finally {
      if (previous === undefined) delete process.env[DAILY_CHECKIN_ENABLED_ENV];
      else process.env[DAILY_CHECKIN_ENABLED_ENV] = previous;
    }
  });
});

describe('resolveDailyCheckinConfig', () => {
  it('accepts the owner-approved schedule and defaults the coupon TTL to 30 days', () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
    });
    expect(result).toEqual({
      ok: true,
      config: {
        schedule: [5, 10, 15, 20, 25, 35, 50],
        scheduleVersion: '5-10-15-20-25-35-50',
        couponEnabled: false,
        couponTtlDays: 30,
      },
    });
  });

  it('never compiles in a fallback schedule: unset is misconfigured', () => {
    expect(resolveDailyCheckinConfig({})).toEqual({
      ok: false,
      reason: 'schedule',
    });
  });

  it.each([
    '5,10,15,20,25,35',
    '5,10,15,20,25,35,50,50',
    '0,10,15,20,25,35,50',
    '5,10,15,20,25,35,51',
    '5,10,15,20,25,35,5.5',
    '5,10,15,20,25,35,-5',
    'five,10,15,20,25,35,50',
    '5,,15,20,25,35,50',
  ])('rejects schedule %p', (raw) => {
    expect(
      resolveDailyCheckinConfig({ [DAILY_CHECKIN_SCHEDULE_ENV]: raw }),
    ).toEqual({ ok: false, reason: 'schedule' });
  });

  it.each(['7', '30', '365', ' 45 '])('accepts coupon TTL %p', (raw) => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
      [DAILY_CHECKIN_COUPON_TTL_DAYS_ENV]: raw,
    });
    expect(result.ok && result.config.couponTtlDays).toBe(Number(raw.trim()));
  });

  it.each(['0', '366', '-1', '1.5', 'thirty', '30d', '030'])(
    'rejects coupon TTL %p even while the coupon brake is off',
    (raw) => {
      expect(
        resolveDailyCheckinConfig({
          [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
          [DAILY_CHECKIN_COUPON_TTL_DAYS_ENV]: raw,
        }),
      ).toEqual({ ok: false, reason: 'coupon_ttl' });
    },
  );

  it('treats a blank coupon TTL as the 30-day default', () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
      [DAILY_CHECKIN_COUPON_TTL_DAYS_ENV]: '  ',
    });
    expect(result.ok && result.config.couponTtlDays).toBe(30);
  });

  it('carries the coupon brake into the resolved config', () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
      [DAILY_CHECKIN_COUPON_ENABLED_ENV]: '1',
    });
    expect(result.ok && result.config.couponEnabled).toBe(true);
  });

  it('returns a schedule the caller cannot mutate', () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
    });
    if (!result.ok) throw new Error('expected a valid config');
    expect(Object.isFrozen(result.config.schedule)).toBe(true);
  });
});

describe('resolveDailyCheckinCouponDailyAlert (D8 budget alert threshold)', () => {
  it('defaults to the owner-chosen 50 coupons a Bangkok day when unset or blank', () => {
    expect(resolveDailyCheckinCouponDailyAlert({})).toEqual({
      threshold: 50,
      fallback: false,
    });
    expect(
      resolveDailyCheckinCouponDailyAlert({
        [DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV]: '  ',
      }),
    ).toEqual({ threshold: 50, fallback: false });
  });

  it.each([
    ['1', 1],
    ['10', 10],
    [' 75 ', 75],
    ['500', 500],
  ])('accepts the positive integer %p', (raw, threshold) => {
    expect(
      resolveDailyCheckinCouponDailyAlert({
        [DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV]: raw,
      }),
    ).toEqual({ threshold, fallback: false });
  });

  it.each([
    '0',
    '-5',
    '1.5',
    'fifty',
    '50 coupons',
    '050',
    '1e3',
    '9'.repeat(20),
  ])(
    'falls back to 50 for %p and says so, instead of failing the claim',
    (raw) => {
      expect(
        resolveDailyCheckinCouponDailyAlert({
          [DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV]: raw,
        }),
      ).toEqual({ threshold: 50, fallback: true });
    },
  );

  it('never makes the Daily Rewards config fail: the alert is not a brake', () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
      [DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV]: 'nonsense',
    });
    expect(result.ok).toBe(true);
  });
});
