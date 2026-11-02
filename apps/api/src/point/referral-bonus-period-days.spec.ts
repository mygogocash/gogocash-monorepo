import {
  bonusPeriodDateForAdmin,
  bonusPeriodEndsAt,
  bonusPeriodStartsAt,
} from './referral-bonus-period-days';

describe('referral bonus period days (#5239)', () => {
  it('given a date-only start > then 00:00:00.000 Bangkok time that day', () => {
    expect(bonusPeriodStartsAt('2026-11-01')).toEqual(
      new Date('2026-10-31T17:00:00.000Z'),
    );
  });

  it('given a date-only end > then 23:59:59.999 Bangkok time that day', () => {
    expect(bonusPeriodEndsAt('2026-11-30')).toEqual(
      new Date('2026-11-30T16:59:59.999Z'),
    );
  });

  it('PIN: given a date-time with its zone > then exactly that instant, start or end', () => {
    expect(bonusPeriodStartsAt('2026-11-01T09:30:00+07:00')).toEqual(
      new Date('2026-11-01T02:30:00.000Z'),
    );
    expect(bonusPeriodEndsAt('2026-11-30T16:59:59.999Z')).toEqual(
      new Date('2026-11-30T16:59:59.999Z'),
    );
  });

  it('given a day that does not exist or no date at all > then null, so the save refuses it', () => {
    expect(bonusPeriodStartsAt('2026-02-30')).toBeNull();
    expect(bonusPeriodEndsAt('2026-02-30')).toBeNull();
    expect(bonusPeriodStartsAt('end of the month')).toBeNull();
    expect(bonusPeriodEndsAt(undefined)).toBeNull();
  });

  it('given a stored boundary > then the admin reads it in Bangkok time, the typed day first', () => {
    expect(bonusPeriodDateForAdmin(new Date('2026-10-31T17:00:00.000Z'))).toBe(
      '2026-11-01T00:00:00.000+07:00',
    );
    expect(bonusPeriodDateForAdmin(new Date('2026-11-30T16:59:59.999Z'))).toBe(
      '2026-11-30T23:59:59.999+07:00',
    );
    expect(bonusPeriodDateForAdmin(null)).toBeNull();
  });
});
