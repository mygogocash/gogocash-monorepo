import { questPayoutDueAt, questWinnerSettleAt } from './quest-payout-schedule';

/**
 * When a quest's prize is due, and for how long its board keeps counting.
 *
 * One date, taken from the quest's OWN end (founder call 2026-09-02): the base
 * is always the end date, and the delay is the time the points need to finish
 * arriving. For a calendar-month GoGoQuest ending on the 30th with a 7-day
 * delay that lands on the 7th of the following month, which is the promise the
 * admin screen has always printed.
 *
 * Before this, the delay could only WITHHOLD a payment past a fixed monthly
 * run — it could never bring one to the day the operator chose, so a quest
 * ending mid-month paid on a date nobody had asked for.
 */
describe('questPayoutDueAt', () => {
  const end = new Date('2026-09-30T17:00:00.000Z');

  it('given a delay in days > then the prize is due that many days after the quest ends', () => {
    expect(
      questPayoutDueAt({
        end_date: end,
        reward_distribution_mode: 'after_days',
        reward_distribution_delay_days: 7,
      })?.toISOString(),
    ).toBe('2026-10-07T17:00:00.000Z');
  });

  it('given campaign_end > then the prize is due when the quest ends', () => {
    // No waiting for arrivals was asked for, so there is none to wait for.
    expect(
      questPayoutDueAt({
        end_date: end,
        reward_distribution_mode: 'campaign_end',
        reward_distribution_delay_days: 7,
      })?.toISOString(),
    ).toBe(end.toISOString());
  });

  it('given no mode at all > then it behaves like campaign_end', () => {
    // Every quest that predates the field. Reading absence as "pay at the end"
    // keeps them on the schedule they already had.
    expect(questPayoutDueAt({ end_date: end })?.toISOString()).toBe(
      end.toISOString(),
    );
  });

  it('given manual distribution > then nothing is ever automatically due', () => {
    // The operator pays these by hand; a date here would pay them twice.
    expect(
      questPayoutDueAt({
        end_date: end,
        reward_distribution_mode: 'manual',
        reward_distribution_delay_days: 7,
      }),
    ).toBeNull();
  });

  it('given a delay that is not a sane number of days > then it is treated as none', () => {
    // A prize date is not the place to extrapolate from nonsense. Falling back
    // to the quest's own end is the conservative reading: it pays on time
    // rather than at some computed date nobody chose.
    for (const delay of [-3, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      expect(
        questPayoutDueAt({
          end_date: end,
          reward_distribution_mode: 'after_days',
          reward_distribution_delay_days: delay,
        })?.toISOString(),
      ).toBe(end.toISOString());
    }
  });

  it('given a delay beyond a year > then it is refused rather than scheduling a payout nobody meant', () => {
    expect(
      questPayoutDueAt({
        end_date: end,
        reward_distribution_mode: 'after_days',
        reward_distribution_delay_days: 400,
      }),
    ).toBeNull();
  });

  it('given an unusable end date > then there is no due date at all', () => {
    // The base is the end date. Without one there is nothing to count from,
    // and guessing would move real money on a made-up day.
    for (const value of [undefined, null, 'not-a-date', new Date('nope')]) {
      expect(
        questPayoutDueAt({
          end_date: value,
          reward_distribution_mode: 'after_days',
          reward_distribution_delay_days: 7,
        }),
      ).toBeNull();
    }
  });

  it('given an end date as a string > then it is read the same way', () => {
    expect(
      questPayoutDueAt({
        end_date: '2026-09-30T17:00:00.000Z',
        reward_distribution_mode: 'after_days',
        reward_distribution_delay_days: 7,
      })?.toISOString(),
    ).toBe('2026-10-07T17:00:00.000Z');
  });
});

describe('questWinnerSettleAt', () => {
  const end = new Date('2026-08-31T17:00:00.000Z');

  it('given a stored scheduled instant > then that instant wins over arithmetic', () => {
    expect(
      questWinnerSettleAt({
        end_date: end,
        reward_distribution_delay_days: 7,
        reward_distribution_scheduled_at: '2026-09-07T00:00:00.000Z',
      })?.toISOString(),
    ).toBe('2026-09-07T00:00:00.000Z');
  });

  it('given no scheduled instant > then it settles at 09:00 Bangkok time after the delay (#3370)', () => {
    expect(
      questWinnerSettleAt({
        end_date: end,
        reward_distribution_delay_days: 7,
      })?.toISOString(),
    ).toBe('2026-09-07T02:00:00.000Z');
  });

  it('given manual distribution > then the list still waits to settle at 09:00 Bangkok time', () => {
    expect(
      questWinnerSettleAt({
        end_date: end,
        reward_distribution_mode: 'manual',
        reward_distribution_delay_days: 7,
      })?.toISOString(),
    ).toBe('2026-09-07T02:00:00.000Z');
  });

  it('given no delay stored > then it uses the 7-day settling window at 09:00 Bangkok time', () => {
    expect(questWinnerSettleAt({ end_date: end })?.toISOString()).toBe(
      '2026-09-07T02:00:00.000Z',
    );
  });

  it('given provisional_scoring.arrival_grace_end_at later than delay > then it waits for grace end (#3501)', () => {
    expect(
      questWinnerSettleAt({
        end_date: new Date('2026-10-31T16:00:00.000Z'),
        reward_distribution_mode: 'manual',
        reward_distribution_delay_days: 0,
        provisional_scoring: {
          arrival_grace_end_at: new Date('2026-11-06T17:00:00.000Z'),
        },
      })?.toISOString(),
    ).toBe('2026-11-06T17:00:00.000Z');
  });
});
