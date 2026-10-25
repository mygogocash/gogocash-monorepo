import { HttpException } from '@nestjs/common';
import {
  assertQuestRangeWindow,
  QUEST_RANGE_MAX_DAYS,
} from './quest-range-window';

const statusOf = (start: unknown, end: unknown): number | null => {
  try {
    assertQuestRangeWindow(start, end);
    return null;
  } catch (error) {
    if (error instanceof HttpException) return error.getStatus();
    throw error;
  }
};

/** Same rule as the app's questMonthWindow: UTC day 1 to day 0 of the next month. */
const monthWindow = (year: number, monthIndex: number) => [
  new Date(Date.UTC(year, monthIndex, 1)).toISOString().slice(0, 10),
  new Date(Date.UTC(year, monthIndex + 1, 0)).toISOString().slice(0, 10),
];

describe('assertQuestRangeWindow', () => {
  describe('every window the customer app sends (apps/app/src/quest/questHistoryPeriods.ts)', () => {
    it.each([2024, 2026])(
      'given each calendar month of %i > then it is accepted',
      (year) => {
        for (let month = 0; month < 12; month += 1) {
          const [start, end] = monthWindow(year, month);
          expect(statusOf(start, end)).toBeNull();
        }
      },
    );

    it.each([
      ['a round that straddles two months', '2026-08-14', '2026-09-13'],
      [
        'a monthly round rendered in UTC from Bangkok-midnight dates',
        '2026-07-31',
        '2026-08-31',
      ],
      ['a one-day round', '2026-09-01', '2026-09-01'],
    ])('given %s > then it is accepted', (_label, start, end) => {
      expect(statusOf(start, end)).toBeNull();
    });
  });

  it(`given exactly ${QUEST_RANGE_MAX_DAYS} days counting both ends > then it is accepted`, () => {
    expect(statusOf('2026-01-01', '2026-03-03')).toBeNull();
  });

  it(`given ${QUEST_RANGE_MAX_DAYS + 1} days > then it is refused with 400`, () => {
    expect(statusOf('2026-01-01', '2026-03-04')).toBe(400);
  });

  it('given a multi-year window > then it is refused with 400', () => {
    expect(statusOf('2020-01-01', '2026-12-31')).toBe(400);
  });

  it.each([
    ['an ISO timestamp', '2026-03-02T10:00:00Z', '2026-03-03'],
    ['a timestamp as the end', '2026-03-02', '2026-03-02T11:00:00.000Z'],
    ['an unpadded date', '2026-3-2', '2026-03-03'],
    ['a compact date', '20260302', '20260303'],
    ['a day that does not exist', '2026-02-30', '2026-03-03'],
    ['an empty segment', '', '2026-03-03'],
    ['a non-string', undefined, '2026-03-03'],
  ])('given %s > then it is refused with 400', (_label, start, end) => {
    expect(statusOf(start, end)).toBe(400);
  });

  it('given an end before the start > then it is refused with 400', () => {
    expect(statusOf('2026-03-31', '2026-03-01')).toBe(400);
  });
});
