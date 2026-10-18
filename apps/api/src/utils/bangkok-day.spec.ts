import {
  BANGKOK_UTC_OFFSET_MS,
  bangkokDayKey,
  nextBangkokDayStart,
} from './bangkok-day';

describe('bangkok-day', () => {
  it('BANGKOK_UTC_OFFSET_MS is a fixed UTC+7 (Thailand has no DST)', () => {
    expect(BANGKOK_UTC_OFFSET_MS).toBe(7 * 60 * 60 * 1000);
  });

  describe('bangkokDayKey', () => {
    it.each([
      // The day turns over at 17:00:00.000Z, not at UTC midnight.
      ['2026-09-02T16:59:59.999Z', '2026-09-02'],
      ['2026-09-02T17:00:00.000Z', '2026-09-03'],
      // Month rollover.
      ['2026-01-31T16:59:59.999Z', '2026-01-31'],
      ['2026-01-31T17:00:00.000Z', '2026-02-01'],
      // Year rollover: 00:00 Bangkok on 1 January is 17:00Z on 31 December.
      ['2026-12-31T16:59:59.999Z', '2026-12-31'],
      ['2026-12-31T17:00:00.000Z', '2027-01-01'],
      // Leap day.
      ['2028-02-28T17:00:00.000Z', '2028-02-29'],
      ['2028-02-29T17:00:00.000Z', '2028-03-01'],
    ])('%s is Bangkok day %s', (instant, dayKey) => {
      expect(bangkokDayKey(new Date(instant))).toBe(dayKey);
    });

    it('zero-pads month and day', () => {
      expect(bangkokDayKey(new Date('2026-03-04T05:00:00.000Z'))).toBe(
        '2026-03-04',
      );
    });
  });

  describe('nextBangkokDayStart', () => {
    it('is the next 17:00Z, strictly after now', () => {
      expect(
        nextBangkokDayStart(new Date('2026-09-02T16:59:59.999Z')).toISOString(),
      ).toBe('2026-09-02T17:00:00.000Z');
      // Exactly at the boundary the current day has just started, so the next
      // reset is a full day away rather than "now".
      expect(
        nextBangkokDayStart(new Date('2026-09-02T17:00:00.000Z')).toISOString(),
      ).toBe('2026-09-03T17:00:00.000Z');
      expect(
        nextBangkokDayStart(new Date('2026-09-02T02:00:00.000Z')).toISOString(),
      ).toBe('2026-09-02T17:00:00.000Z');
    });

    it('rolls over month and year boundaries', () => {
      expect(
        nextBangkokDayStart(new Date('2026-01-31T18:00:00.000Z')).toISOString(),
      ).toBe('2026-02-01T17:00:00.000Z');
      expect(
        nextBangkokDayStart(new Date('2026-12-31T12:00:00.000Z')).toISOString(),
      ).toBe('2026-12-31T17:00:00.000Z');
      expect(
        nextBangkokDayStart(new Date('2026-12-31T17:00:00.000Z')).toISOString(),
      ).toBe('2027-01-01T17:00:00.000Z');
    });

    it('lands on the instant where bangkokDayKey changes', () => {
      const now = new Date('2026-09-02T09:15:00.000Z');
      const next = nextBangkokDayStart(now);
      expect(bangkokDayKey(now)).toBe('2026-09-02');
      expect(bangkokDayKey(new Date(next.getTime() - 1))).toBe('2026-09-02');
      expect(bangkokDayKey(next)).toBe('2026-09-03');
    });

    it('throws on an invalid date instead of returning Invalid Date', () => {
      expect(() => nextBangkokDayStart(new Date(Number.NaN))).toThrow(
        RangeError,
      );
    });
  });
});
