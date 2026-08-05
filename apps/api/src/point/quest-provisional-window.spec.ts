import {
  buildQuestProvisionalWindow,
  graceOutlastsPayout,
  rankPayoutFiresAt,
} from './quest-provisional-window';

describe('buildQuestProvisionalWindow', () => {
  it('given a month > then opens and closes at Bangkok midnight, not UTC', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 6,
      state: 'live',
    });

    // 1 Aug 00:00 in Bangkok is 31 Jul 17:00Z. Using UTC midnight here would
    // shift the whole board by seven hours and drop the first evening of the
    // month into July.
    expect(w.window_start_at).toEqual(new Date('2026-07-31T17:00:00.000Z'));
    expect(w.window_end_exclusive_at).toEqual(
      new Date('2026-08-31T17:00:00.000Z'),
    );
  });

  it('given December > then rolls the year over correctly', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-12',
      graceDays: 6,
      state: 'live',
    });

    expect(w.window_start_at).toEqual(new Date('2026-11-30T17:00:00.000Z'));
    expect(w.window_end_exclusive_at).toEqual(
      new Date('2026-12-31T17:00:00.000Z'),
    );
  });

  it('given February in a leap year > then ends on the 29th', () => {
    const w = buildQuestProvisionalWindow({
      month: '2028-02',
      graceDays: 6,
      state: 'live',
    });

    // 1 Mar 00:00 Bangkok — proves the month length came from the calendar
    // rather than a hardcoded 28 or 30.
    expect(w.window_end_exclusive_at).toEqual(
      new Date('2028-02-29T17:00:00.000Z'),
    );
  });

  it('emits the exact shape the read service admits', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 6,
      state: 'shadow',
    });

    expect(w.policy).toBe('tracked_pending_v1');
    expect(w.projection_version).toBe(1);
    expect(w.state).toBe('shadow');
    expect(w.window_start_at < w.window_end_exclusive_at).toBe(true);
    expect(w.window_end_exclusive_at < w.arrival_grace_end_at).toBe(true);
  });

  it.each([['2026-13'], ['2026-00'], ['26-08'], ['August'], ['']])(
    'rejects the unusable month %s',
    (month) => {
      expect(() =>
        buildQuestProvisionalWindow({ month, graceDays: 6, state: 'live' }),
      ).toThrow();
    },
  );

  it.each([[0], [-1], [1.5]])('rejects graceDays %s', (graceDays) => {
    expect(() =>
      buildQuestProvisionalWindow({
        month: '2026-08',
        graceDays,
        state: 'live',
      }),
    ).toThrow();
  });
});

/*
 * The rank-payout cron is `@Cron('0 1 0 7 * *')` — 00:01 on the 7th, SERVER time
 * (UTC). Grace that runs past it means the frozen payout manifest is computed
 * from standings the board is still changing underneath.
 *
 * This is not hypothetical: "seven days after month end" is the obvious reading
 * of the product rule, and for a Bangkok month it lands SEVEN HOURS PAST the
 * cron. The natural default is the wrong one.
 */
describe('graceOutlastsPayout', () => {
  it('given the intuitive 7-day grace > then it runs PAST the payout cron', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 7,
      state: 'live',
    });

    // 31 Aug 17:00Z + 7d = 7 Sep 17:00Z, but the cron fires 7 Sep 00:01Z.
    expect(w.arrival_grace_end_at).toEqual(
      new Date('2026-09-07T17:00:00.000Z'),
    );
    expect(rankPayoutFiresAt('2026-08')).toEqual(
      new Date('2026-09-07T00:01:00.000Z'),
    );
    expect(graceOutlastsPayout(w, '2026-08')).toBe(true);
  });

  it('given 6 days > then grace closes before the cron fires', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 6,
      state: 'live',
    });

    expect(w.arrival_grace_end_at).toEqual(
      new Date('2026-09-06T17:00:00.000Z'),
    );
    expect(graceOutlastsPayout(w, '2026-08')).toBe(false);
  });
});
