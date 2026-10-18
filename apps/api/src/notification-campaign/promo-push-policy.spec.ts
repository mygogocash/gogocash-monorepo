import {
  DEFAULT_PROMO_PUSH_DAILY_CAP,
  DEFAULT_PROMO_QUIET_HOURS,
  isPromoQuietTime,
  parsePromoPushDailyCap,
  parsePromoQuietHours,
  promoPushCapKeys,
  promoPushTiming,
  promoQuietHoursEnd,
  readPromoPushPolicy,
} from './promo-push-policy';

/**
 * Bangkok wall-clock time to the UTC instant it names. Asia/Bangkok is a fixed
 * UTC+07:00, so 21:00 in Bangkok is 14:00Z on the same calendar date.
 */
function bangkok(iso: string): Date {
  return new Date(`${iso}+07:00`);
}

describe('promo push policy: quiet hours', () => {
  it('given the defaults > then quiet hours are 21:00 to 09:00 and the cap is one', () => {
    expect(DEFAULT_PROMO_QUIET_HOURS).toEqual({ startHour: 21, endHour: 9 });
    expect(DEFAULT_PROMO_PUSH_DAILY_CAP).toBe(1);
  });

  it.each([
    ['20:59', '2026-10-18T20:59:00', false],
    ['20:59:59.999', '2026-10-18T20:59:59.999', false],
    ['21:00', '2026-10-18T21:00:00', true],
    ['23:59', '2026-10-18T23:59:00', true],
    ['00:00 (midnight)', '2026-10-19T00:00:00', true],
    ['08:59', '2026-10-19T08:59:00', true],
    ['08:59:59.999', '2026-10-19T08:59:59.999', true],
    ['09:00', '2026-10-19T09:00:00', false],
    ['12:00', '2026-10-19T12:00:00', false],
  ])('given %s Bangkok > then quiet is %s', (_label, wallClock, quiet) => {
    expect(isPromoQuietTime(bangkok(wallClock))).toBe(quiet);
  });

  it.each([
    // Before midnight: the window ends on the NEXT Bangkok day.
    ['21:00', '2026-10-18T21:00:00', '2026-10-19T09:00:00'],
    ['23:30', '2026-10-18T23:30:00', '2026-10-19T09:00:00'],
    // After midnight: the window ends later the SAME Bangkok day.
    ['00:00', '2026-10-19T00:00:00', '2026-10-19T09:00:00'],
    ['08:59', '2026-10-19T08:59:00', '2026-10-19T09:00:00'],
    // Month and year boundaries cross cleanly.
    ['month end', '2026-10-31T22:00:00', '2026-11-01T09:00:00'],
    ['year end', '2026-12-31T23:59:00', '2027-01-01T09:00:00'],
  ])(
    'given %s Bangkok inside quiet hours > then the push is deferred to the next 09:00',
    (_label, wallClock, resumes) => {
      expect(promoQuietHoursEnd(bangkok(wallClock))).toEqual(bangkok(resumes));
    },
  );

  it.each([
    ['20:59', '2026-10-18T20:59:00'],
    ['09:00', '2026-10-19T09:00:00'],
  ])(
    'given %s Bangkok outside quiet hours > then nothing is deferred',
    (_label, wallClock) => {
      expect(promoQuietHoursEnd(bangkok(wallClock))).toBeNull();
    },
  );

  it('given a window that does not cross midnight > then it is a same-day range', () => {
    const hours = { startHour: 13, endHour: 15 };

    expect(isPromoQuietTime(bangkok('2026-10-18T12:59:00'), hours)).toBe(false);
    expect(isPromoQuietTime(bangkok('2026-10-18T13:00:00'), hours)).toBe(true);
    expect(isPromoQuietTime(bangkok('2026-10-18T14:59:00'), hours)).toBe(true);
    expect(isPromoQuietTime(bangkok('2026-10-18T15:00:00'), hours)).toBe(false);
    expect(promoQuietHoursEnd(bangkok('2026-10-18T13:30:00'), hours)).toEqual(
      bangkok('2026-10-18T15:00:00'),
    );
  });

  it('given a server in another timezone > then the answer is still Bangkok time', () => {
    const original = process.env.TZ;
    try {
      // 21:00 Bangkok is 10:00 in New York (EDT). A host-timezone bug would
      // read 10 and let the push through.
      process.env.TZ = 'America/New_York';
      expect(isPromoQuietTime(bangkok('2026-10-18T21:00:00'))).toBe(true);
      expect(promoQuietHoursEnd(bangkok('2026-10-18T21:00:00'))).toEqual(
        bangkok('2026-10-19T09:00:00'),
      );
      process.env.TZ = 'Pacific/Kiritimati';
      expect(isPromoQuietTime(bangkok('2026-10-18T20:59:00'))).toBe(false);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});

describe('promo push policy: timing with an expiry', () => {
  it('given quiet hours and an expiry after 09:00 > then the push is deferred to 09:00', () => {
    expect(
      promoPushTiming(
        bangkok('2026-10-18T22:00:00'),
        DEFAULT_PROMO_QUIET_HOURS,
        bangkok('2026-10-19T12:00:00'),
      ),
    ).toEqual({ kind: 'defer', until: bangkok('2026-10-19T09:00:00') });
  });

  it('given quiet hours and a promotion that ends before 09:00 > then it is not pushed late', () => {
    // "Tonight only" must not arrive the next morning, after it is over.
    expect(
      promoPushTiming(
        bangkok('2026-10-18T22:00:00'),
        DEFAULT_PROMO_QUIET_HOURS,
        bangkok('2026-10-18T23:59:00'),
      ),
    ).toEqual({ kind: 'expired' });
  });

  it('given a promotion that ends exactly at 09:00 > then it is over by the time it could send', () => {
    expect(
      promoPushTiming(
        bangkok('2026-10-19T03:00:00'),
        DEFAULT_PROMO_QUIET_HOURS,
        bangkok('2026-10-19T09:00:00'),
      ),
    ).toEqual({ kind: 'expired' });
  });

  it('given daytime and an already-expired promotion > then it is not pushed', () => {
    expect(
      promoPushTiming(
        bangkok('2026-10-18T12:00:00'),
        DEFAULT_PROMO_QUIET_HOURS,
        bangkok('2026-10-18T11:00:00'),
      ),
    ).toEqual({ kind: 'expired' });
  });

  it.each([
    ['no expiry', undefined],
    ['a null expiry', null],
    ['an unreadable expiry', new Date('not a date')],
  ])('given daytime and %s > then it sends now', (_label, expiresAt) => {
    expect(
      promoPushTiming(
        bangkok('2026-10-18T12:00:00'),
        DEFAULT_PROMO_QUIET_HOURS,
        expiresAt,
      ),
    ).toEqual({ kind: 'send_now' });
  });
});

describe('promo push policy: daily cap', () => {
  const userId = '64b7f0c2a1b2c3d4e5f60718';

  it('given a cap of one > then there is a single slot for the Bangkok day', () => {
    expect(promoPushCapKeys(userId, bangkok('2026-10-18T10:00:00'), 1)).toEqual(
      [`promo_push_cap:2026-10-18:${userId}:1`],
    );
  });

  it('given a cap of three > then there are three distinct slots', () => {
    expect(promoPushCapKeys(userId, bangkok('2026-10-18T10:00:00'), 3)).toEqual(
      [
        `promo_push_cap:2026-10-18:${userId}:1`,
        `promo_push_cap:2026-10-18:${userId}:2`,
        `promo_push_cap:2026-10-18:${userId}:3`,
      ],
    );
  });

  it('given a cap of zero > then there is no slot, so no promotional push sends', () => {
    expect(promoPushCapKeys(userId, bangkok('2026-10-18T10:00:00'), 0)).toEqual(
      [],
    );
  });

  it('given the Bangkok day turns over at midnight > then the slot key changes', () => {
    // 23:59:59.999 and 00:00 Bangkok are 16:59:59.999Z and 17:00Z: the same UTC
    // date, two different Bangkok days. A UTC-day key would merge them.
    const before = promoPushCapKeys(
      userId,
      bangkok('2026-10-18T23:59:59.999'),
      1,
    );
    const after = promoPushCapKeys(userId, bangkok('2026-10-19T00:00:00'), 1);

    expect(before).toEqual([`promo_push_cap:2026-10-18:${userId}:1`]);
    expect(after).toEqual([`promo_push_cap:2026-10-19:${userId}:1`]);
  });

  it('given 08:59 and 09:00 Bangkok > then both count against the same day', () => {
    // A push deferred out of quiet hours lands at 09:00 on the day it was held
    // into, so it competes with that day's other promotional pushes.
    expect(promoPushCapKeys(userId, bangkok('2026-10-19T08:59:00'), 1)).toEqual(
      promoPushCapKeys(userId, bangkok('2026-10-19T09:00:00'), 1),
    );
  });
});

describe('promo push policy: configuration', () => {
  it.each([
    ['21-9', { startHour: 21, endHour: 9 }],
    ['22-7', { startHour: 22, endHour: 7 }],
    ['0-6', { startHour: 0, endHour: 6 }],
    ['13-15', { startHour: 13, endHour: 15 }],
    ['23-0', { startHour: 23, endHour: 0 }],
  ])('given PROMO_QUIET_HOURS=%s > then it is used', (raw, expected) => {
    expect(parsePromoQuietHours(raw)).toEqual(expected);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['padded', ' 21-9 '],
    ['an hour out of range', '24-9'],
    ['a negative hour', '-1-9'],
    ['an empty window', '9-9'],
    ['one number', '21'],
    ['minutes', '21:00-09:00'],
    ['three parts', '21-9-3'],
    ['words', 'night'],
  ])(
    'given PROMO_QUIET_HOURS %s > then the 21-9 default applies, never "no quiet hours"',
    (_label, raw) => {
      expect(parsePromoQuietHours(raw)).toEqual(DEFAULT_PROMO_QUIET_HOURS);
    },
  );

  it.each([
    ['1', 1],
    ['3', 3],
    ['0', 0],
  ])('given PROMO_PUSH_DAILY_CAP=%s > then the cap is %s', (raw, expected) => {
    expect(parsePromoPushDailyCap(raw)).toBe(expected);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['negative', '-1'],
    ['fractional', '1.5'],
    ['padded', ' 2 '],
    ['words', 'two'],
    ['absurdly high', '1000'],
  ])(
    'given PROMO_PUSH_DAILY_CAP %s > then the default cap of one applies',
    (_label, raw) => {
      expect(parsePromoPushDailyCap(raw)).toBe(DEFAULT_PROMO_PUSH_DAILY_CAP);
    },
  );

  it('given an environment > then both settings are read from it at call time', () => {
    expect(
      readPromoPushPolicy({
        PROMO_QUIET_HOURS: '22-8',
        PROMO_PUSH_DAILY_CAP: '2',
      }),
    ).toEqual({ quietHours: { startHour: 22, endHour: 8 }, dailyCap: 2 });
    expect(readPromoPushPolicy({})).toEqual({
      quietHours: DEFAULT_PROMO_QUIET_HOURS,
      dailyCap: DEFAULT_PROMO_PUSH_DAILY_CAP,
    });
  });
});
