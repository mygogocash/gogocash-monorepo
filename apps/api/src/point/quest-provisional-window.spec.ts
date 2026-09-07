import {
  buildQuestProvisionalWindow,
  graceOutlastsPayout,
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
 * Grace must close before the prize is worked out.
 *
 * The payout date is the QUEST'S own: end date + the delay the prize step asks
 * for (`questPayoutDueAt`). Grace that runs past it means the frozen payout
 * manifest is computed from standings the board is still changing underneath.
 *
 * This is not hypothetical: "seven days after month end" is the obvious reading
 * of the product rule, and a seven-day grace on a quest paying seven days after
 * it ends lands on exactly the same instant — a tie the board loses.
 */
describe('graceOutlastsPayout', () => {
  const augustQuest = {
    end_date: new Date('2026-08-31T17:00:00.000Z'),
    reward_distribution_mode: 'after_days',
    reward_distribution_delay_days: 7,
  };

  it('given a grace as long as the payout delay > then it runs to the payout instant', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 7,
      state: 'live',
    });

    // 31 Aug 17:00Z + 7d, from both sides. A tie still freezes the manifest
    // against a board that accepted arrivals up to that same moment.
    expect(w.arrival_grace_end_at).toEqual(
      new Date('2026-09-07T17:00:00.000Z'),
    );
    expect(graceOutlastsPayout(w, augustQuest)).toBe(true);
  });

  it('given a grace shorter than the payout delay > then it closes first', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 6,
      state: 'live',
    });

    expect(w.arrival_grace_end_at).toEqual(
      new Date('2026-09-06T17:00:00.000Z'),
    );
    expect(graceOutlastsPayout(w, augustQuest)).toBe(false);
  });

  it('given a quest paid by hand > then there is no scheduled freeze to outrun', () => {
    // The operator picks the moment and can see the board when they do. There
    // is no cron racing the grace tail, so this guard has nothing to refuse.
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 30,
      state: 'live',
    });

    expect(
      graceOutlastsPayout(w, {
        ...augustQuest,
        reward_distribution_mode: 'manual',
      }),
    ).toBe(false);
  });

  it('given a quest that pays the day it ends > then any grace at all outlasts it', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-08',
      graceDays: 1,
      state: 'live',
    });

    expect(
      graceOutlastsPayout(w, {
        end_date: augustQuest.end_date,
        reward_distribution_mode: 'campaign_end',
      }),
    ).toBe(true);
  });

  /**
   * Production GGQ September 2026 (verified 2026-09-04): campaign_end at
   * 2026-09-30T16:59Z. The official configure script refuses --grace-days 6
   * until payout moves to after_days (the 7th), because grace always ends
   * after campaign_end.
   */
  it('given GGQ September 2026 campaign_end > then the standard 6-day grace is refused', () => {
    const w = buildQuestProvisionalWindow({
      month: '2026-09',
      graceDays: 6,
      state: 'live',
    });

    expect(
      graceOutlastsPayout(w, {
        end_date: new Date('2026-09-30T16:59:00.000Z'),
        reward_distribution_mode: 'campaign_end',
        reward_distribution_delay_days: 0,
      }),
    ).toBe(true);
  });
});
