import {
  DAILY_CHECKIN_ENABLED_ENV,
  DAILY_CHECKIN_SCHEDULE_ENV,
  isDailyCheckinEnabled,
  resolveDailyCheckinConfig,
} from './daily-checkin-enabled';

const APPROVED = '5,10,15,20,25,35,50';

describe('Daily Rewards server switches', () => {
  it.each([undefined, '', '0', 'true', 'TRUE', 'yes', 'on', ' 1', '1 ', '01'])(
    'keeps DAILY_CHECKIN_ENABLED off for %p (only the literal "1" is on)',
    (value) => {
      expect(
        isDailyCheckinEnabled({ [DAILY_CHECKIN_ENABLED_ENV]: value }),
      ).toBe(false);
    },
  );

  it('turns the switch on only at the literal "1"', () => {
    expect(isDailyCheckinEnabled({ [DAILY_CHECKIN_ENABLED_ENV]: '1' })).toBe(
      true,
    );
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
  it('accepts the owner-approved schedule', () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
    });
    expect(result).toEqual({
      ok: true,
      config: {
        schedule: [5, 10, 15, 20, 25, 35, 50],
        scheduleVersion: '5-10-15-20-25-35-50',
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

  it('returns a schedule the caller cannot mutate', () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
    });
    if (!result.ok) throw new Error('expected a valid config');
    expect(Object.isFrozen(result.config.schedule)).toBe(true);
  });

  // Production port: v2's Day-7 coupon settings are not ported (they issue
  // withdraw-fee coupons). Setting them changes nothing.
  it("ignores v2's coupon settings: no coupon brake, TTL or alert is read", () => {
    const result = resolveDailyCheckinConfig({
      [DAILY_CHECKIN_SCHEDULE_ENV]: APPROVED,
      DAILY_CHECKIN_COUPON_ENABLED: '1',
      DAILY_CHECKIN_COUPON_TTL_DAYS: '0',
      DAILY_CHECKIN_COUPON_DAILY_ALERT: 'nonsense',
    });
    expect(result).toEqual({
      ok: true,
      config: {
        schedule: [5, 10, 15, 20, 25, 35, 50],
        scheduleVersion: '5-10-15-20-25-35-50',
      },
    });
  });
});
