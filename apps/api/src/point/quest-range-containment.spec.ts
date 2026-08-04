import { questCoveringRangeFilter } from './quest-range-containment';

/*
 * The leaderboard route carries two date strings the CLIENT computed in Bangkok
 * time, but the server parsed them as UTC.
 *
 * `apps/app/src/quest/questRankMapper.ts:130-134` already documents the app half
 * of this: "Its July window begins at 2026-06-30T17:00Z, which is July 1 in
 * Bangkok; formatting that instant as UTC would query the wrong day." The client
 * was taught to speak Bangkok. The server's containment check was not.
 *
 * `Quest.timezone` is pinned to the single enum value 'Asia/Bangkok'
 * (quest.schema.ts:278-284) and the admin writes start_date/end_date through a
 * Bangkok datetime-local input (QuestTable.tsx:353-354). So a quest ending at
 * Bangkok midnight on 31 Aug is stored as 2026-08-30T17:00:00Z — seven hours
 * BEFORE the UTC-parsed 2026-08-31T00:00:00Z the old filter demanded. The lookup
 * missed, and getQuestRankListOfPoint fell through to the legacy aggregation
 * without a word.
 *
 * The rule: a quest covers the range when its dates land on (or outside) the
 * requested Bangkok CALENDAR DAYS. Widen each bound to that day's Bangkok
 * boundary so every representation of the same day matches, while a genuinely
 * different day still does not.
 */
describe('questCoveringRangeFilter', () => {
  it('given a start day > then admits a quest starting any time that Bangkok day', () => {
    // End of 1 Aug in Bangkok === 2026-08-01T16:59:59.999Z.
    expect(
      questCoveringRangeFilter('2026-08-01', '2026-08-31').start_date.$lte,
    ).toEqual(new Date('2026-08-01T16:59:59.999Z'));
  });

  it('given an end day > then admits a quest ending any time that Bangkok day', () => {
    // Start of 31 Aug in Bangkok === 2026-08-30T17:00:00.000Z. This is the bound
    // that was off by seven hours and silently disqualified the live quest.
    expect(
      questCoveringRangeFilter('2026-08-01', '2026-08-31').end_date.$gte,
    ).toEqual(new Date('2026-08-30T17:00:00.000Z'));
  });

  it('still excludes drafts', () => {
    expect(questCoveringRangeFilter('2026-08-01', '2026-08-31')).toMatchObject({
      publication_status: { $ne: 'draft' },
    });
  });

  it('given a quest ending the previous Bangkok day > then the bound still excludes it', () => {
    // The relaxation must not swallow a genuinely earlier quest: one ending at
    // Bangkok midnight on 30 Aug (2026-08-29T17:00Z) is before the 31 Aug bound.
    const { end_date } = questCoveringRangeFilter('2026-08-01', '2026-08-31');
    expect(new Date('2026-08-29T17:00:00.000Z') >= end_date.$gte).toBe(false);
  });
});
