import {
  isQuestAutoCloseEnabled,
  questAutoCloseExpectedRevision,
  shouldAutoCloseQuest,
} from './quest-auto-close';

/**
 * Issue: July 2026 ran past its end date still stored as `status: 'open'`, so
 * the rank-payout cron — which matches on the STORED field — never saw it and
 * the month's prizes silently went unpaid.
 *
 * The admin screen showed "Closed" the whole time because it DERIVES status
 * from the dates. Two ideas of closed, no way to see the gap. These tests pin
 * the rule that the auto-close writes exactly when the screen would say closed.
 */
describe('shouldAutoCloseQuest', () => {
  const JULY_END = new Date('2026-07-31T16:59:00.000Z'); // 23:59 Bangkok
  const start = new Date('2026-07-01T17:01:00.000Z'); // 1 Jul 00:01 Bangkok

  it('given a quest past its end date still stored open > closes it', () => {
    expect(
      shouldAutoCloseQuest(
        { status: 'open', start_date: start, end_date: JULY_END },
        new Date('2026-08-01T00:00:00.000Z'),
      ),
    ).toBe(true);
  });

  it('given a quest still inside its window > leaves it alone', () => {
    expect(
      shouldAutoCloseQuest(
        { status: 'open', start_date: start, end_date: JULY_END },
        new Date('2026-07-15T00:00:00.000Z'),
      ),
    ).toBe(false);
  });

  it('given a quest already stored closed > does not write again', () => {
    expect(
      shouldAutoCloseQuest(
        { status: 'close', start_date: start, end_date: JULY_END },
        new Date('2026-08-01T00:00:00.000Z'),
      ),
    ).toBe(false);
  });

  it('given a scheduled quest that has not started > leaves it alone', () => {
    expect(
      shouldAutoCloseQuest(
        { status: 'open', start_date: start, end_date: JULY_END },
        new Date('2026-06-01T00:00:00.000Z'),
      ),
    ).toBe(false);
  });

  /**
   * The exact boundary matters: `deriveQuestStatus` (the screen) only flips to
   * close once now is STRICTLY past end_date. Writing a second early would show
   * "Active" on screen while the database said closed — the same class of
   * mismatch this whole change exists to remove.
   */
  it('given now exactly at end_date > still open, matching the screen', () => {
    expect(
      shouldAutoCloseQuest(
        { status: 'open', start_date: start, end_date: JULY_END },
        JULY_END,
      ),
    ).toBe(false);
  });

  it('given one millisecond past end_date > closes', () => {
    expect(
      shouldAutoCloseQuest(
        { status: 'open', start_date: start, end_date: JULY_END },
        new Date(JULY_END.getTime() + 1),
      ),
    ).toBe(true);
  });

  /**
   * Fail closed. A quest we cannot date is a quest we must not close — an
   * unreadable date must never be treated as "expired" and arm a payout.
   */
  it.each([
    ['missing', undefined],
    ['unparseable', 'not-a-date'],
  ])('given a %s end_date > refuses to close', (_label, endDate) => {
    expect(
      shouldAutoCloseQuest(
        {
          status: 'open',
          start_date: start,
          end_date: endDate as unknown as Date,
        },
        new Date('2026-08-01T00:00:00.000Z'),
      ),
    ).toBe(false);
  });
});

describe('questAutoCloseExpectedRevision', () => {
  /**
   * closeQuest guards on campaign_revision so two API stacks cannot both write.
   * Legacy quests (July, June and older) predate the field entirely; the
   * service's revisionClause treats expected 0 as "0 or absent", so a legacy
   * row must resolve to 0 or the guarded update matches nothing and the quest
   * stays stuck — the exact silent no-op being fixed.
   */
  it('given a legacy quest with no campaign_revision > expects 0', () => {
    expect(questAutoCloseExpectedRevision({})).toBe(0);
  });

  it('given a quest carrying a revision > expects that revision', () => {
    expect(questAutoCloseExpectedRevision({ campaign_revision: 5 })).toBe(5);
  });
});

describe('isQuestAutoCloseEnabled', () => {
  it('given no configuration > defaults on', () => {
    expect(isQuestAutoCloseEnabled(undefined)).toBe(true);
  });

  it('given the literal "false" > is disabled', () => {
    expect(isQuestAutoCloseEnabled('false')).toBe(false);
  });

  it('given any other value > stays on, matching the house idiom', () => {
    expect(isQuestAutoCloseEnabled('true')).toBe(true);
    expect(isQuestAutoCloseEnabled('')).toBe(true);
  });
});
