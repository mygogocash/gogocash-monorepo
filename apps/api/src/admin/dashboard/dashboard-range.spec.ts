import { bangkokDayKey } from 'src/utils/bangkok-day';

import { dashboardRange } from './dashboard-range';

/**
 * #5540 (founder, 4 Nov 2026, batch 4 item 1, answer B): 7d, 30d and 90d
 * count whole Bangkok days and are compared like for like.
 *
 * - The window runs from 00:00 Bangkok on its first day (today minus N - 1
 *   days) up to now.
 * - The period before covers the same dates one period earlier, up to the
 *   same minute. What happened between the two is in neither.
 *
 * Every instant is a literal. Bangkok is UTC+7 with no DST, so 00:00 in
 * Bangkok is 17:00Z on the UTC day before. Jest cannot switch the time zone
 * inside a test, so run this file under TZ=UTC and under TZ=Asia/Bangkok: the
 * window must not move with the server's zone.
 */

describe('dashboardRange presets: whole Bangkok days, like for like (#5540)', () => {
  // 15/10/2026 at midnight, one minute past, noon and 23:59 in Bangkok. Then
  // the month edges: 7d over October into November one minute after
  // midnight, while UTC still reads 2 November; 30d back over a 28-day
  // February; and 7d over a year's end.
  it.each`
    range    | clock                 | now                           | from                          | priorFrom                     | priorTo
    ${'7d'}  | ${'15/10/2026 00:00'} | ${'2026-10-14T17:00:00.000Z'} | ${'2026-10-08T17:00:00.000Z'} | ${'2026-10-01T17:00:00.000Z'} | ${'2026-10-07T17:00:00.000Z'}
    ${'7d'}  | ${'15/10/2026 00:01'} | ${'2026-10-14T17:01:00.000Z'} | ${'2026-10-08T17:00:00.000Z'} | ${'2026-10-01T17:00:00.000Z'} | ${'2026-10-07T17:01:00.000Z'}
    ${'7d'}  | ${'15/10/2026 12:00'} | ${'2026-10-15T05:00:00.000Z'} | ${'2026-10-08T17:00:00.000Z'} | ${'2026-10-01T17:00:00.000Z'} | ${'2026-10-08T05:00:00.000Z'}
    ${'7d'}  | ${'15/10/2026 23:59'} | ${'2026-10-15T16:59:00.000Z'} | ${'2026-10-08T17:00:00.000Z'} | ${'2026-10-01T17:00:00.000Z'} | ${'2026-10-08T16:59:00.000Z'}
    ${'30d'} | ${'15/10/2026 00:00'} | ${'2026-10-14T17:00:00.000Z'} | ${'2026-09-15T17:00:00.000Z'} | ${'2026-08-16T17:00:00.000Z'} | ${'2026-09-14T17:00:00.000Z'}
    ${'30d'} | ${'15/10/2026 00:01'} | ${'2026-10-14T17:01:00.000Z'} | ${'2026-09-15T17:00:00.000Z'} | ${'2026-08-16T17:00:00.000Z'} | ${'2026-09-14T17:01:00.000Z'}
    ${'30d'} | ${'15/10/2026 12:00'} | ${'2026-10-15T05:00:00.000Z'} | ${'2026-09-15T17:00:00.000Z'} | ${'2026-08-16T17:00:00.000Z'} | ${'2026-09-15T05:00:00.000Z'}
    ${'30d'} | ${'15/10/2026 23:59'} | ${'2026-10-15T16:59:00.000Z'} | ${'2026-09-15T17:00:00.000Z'} | ${'2026-08-16T17:00:00.000Z'} | ${'2026-09-15T16:59:00.000Z'}
    ${'90d'} | ${'15/10/2026 00:00'} | ${'2026-10-14T17:00:00.000Z'} | ${'2026-07-17T17:00:00.000Z'} | ${'2026-04-18T17:00:00.000Z'} | ${'2026-07-16T17:00:00.000Z'}
    ${'90d'} | ${'15/10/2026 00:01'} | ${'2026-10-14T17:01:00.000Z'} | ${'2026-07-17T17:00:00.000Z'} | ${'2026-04-18T17:00:00.000Z'} | ${'2026-07-16T17:01:00.000Z'}
    ${'90d'} | ${'15/10/2026 12:00'} | ${'2026-10-15T05:00:00.000Z'} | ${'2026-07-17T17:00:00.000Z'} | ${'2026-04-18T17:00:00.000Z'} | ${'2026-07-17T05:00:00.000Z'}
    ${'90d'} | ${'15/10/2026 23:59'} | ${'2026-10-15T16:59:00.000Z'} | ${'2026-07-17T17:00:00.000Z'} | ${'2026-04-18T17:00:00.000Z'} | ${'2026-07-17T16:59:00.000Z'}
    ${'7d'}  | ${'03/11/2026 00:01'} | ${'2026-11-02T17:01:00.000Z'} | ${'2026-10-27T17:00:00.000Z'} | ${'2026-10-20T17:00:00.000Z'} | ${'2026-10-26T17:01:00.000Z'}
    ${'30d'} | ${'01/03/2027 00:01'} | ${'2027-02-28T17:01:00.000Z'} | ${'2027-01-30T17:00:00.000Z'} | ${'2026-12-31T17:00:00.000Z'} | ${'2027-01-29T17:01:00.000Z'}
    ${'7d'}  | ${'03/01/2027 12:00'} | ${'2027-01-03T05:00:00.000Z'} | ${'2026-12-27T17:00:00.000Z'} | ${'2026-12-20T17:00:00.000Z'} | ${'2026-12-27T05:00:00.000Z'}
  `(
    '$range at $clock in Bangkok runs from 00:00 on its first day to now, against the same dates one period earlier up to the same minute',
    ({
      range,
      now,
      from,
      priorFrom,
      priorTo,
    }: Record<'range' | 'now' | 'from' | 'priorFrom' | 'priorTo', string>) => {
      expect(dashboardRange(range, new Date(now))).toEqual({
        range,
        current: { from: new Date(from), to: new Date(now) },
        prior: { from: new Date(priorFrom), to: new Date(priorTo) },
      });
    },
  );

  it('names 30 dates for 30d on 15/10/2026 at noon, 16/09 to 15/10, not 15/09', () => {
    const { current, prior } = dashboardRange(
      '30d',
      new Date('2026-10-15T05:00:00.000Z'),
    );
    expect([bangkokDayKey(current.from), bangkokDayKey(current.to)]).toEqual([
      '2026-09-16',
      '2026-10-15',
    ]);
    expect([bangkokDayKey(prior!.from), bangkokDayKey(prior!.to)]).toEqual([
      '2026-08-17',
      '2026-09-15',
    ]);
  });

  it('starts the window at 00:00 on its first day at any minute of today, and moves it only at Bangkok midnight', () => {
    const fromAt = (now: string) =>
      dashboardRange('7d', new Date(now)).current.from.toISOString();
    // 00:00 and 23:59:59.999 on 15/10 are the same Bangkok day.
    expect(fromAt('2026-10-14T17:00:00.000Z')).toBe('2026-10-08T17:00:00.000Z');
    expect(fromAt('2026-10-15T16:59:59.999Z')).toBe('2026-10-08T17:00:00.000Z');
    // 00:00 on 16/10 drops 09/10.
    expect(fromAt('2026-10-15T17:00:00.000Z')).toBe('2026-10-09T17:00:00.000Z');
  });

  it('keeps the dashboard default, a custom window and all time as they were', () => {
    const now = new Date('2026-10-15T05:00:00.000Z');
    expect(dashboardRange(undefined, now)).toEqual(dashboardRange('30d', now));
    expect(dashboardRange('7D', now).range).toBe('30d');
    expect(dashboardRange('custom:2026-09-01:2026-09-30', now)).toEqual({
      range: 'custom:2026-09-01:2026-09-30',
      current: {
        from: new Date('2026-08-31T17:00:00.000Z'),
        to: new Date('2026-09-30T16:59:59.999Z'),
      },
      prior: {
        from: new Date('2026-08-01T17:00:00.000Z'),
        to: new Date('2026-08-31T16:59:59.999Z'),
      },
    });
    expect(dashboardRange('all', now)).toEqual({
      range: 'all',
      current: { from: new Date(0), to: now },
      prior: null,
    });
  });
});
