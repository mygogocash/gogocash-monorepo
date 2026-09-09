import {
  formatBangkokQuestDate,
  questCoveringRangeFilter,
} from './quest-range-containment';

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
describe('formatBangkokQuestDate', () => {
  it('given a Bangkok-inset GGQ start > then it is the Bangkok calendar day, not UTC', () => {
    // August 2026 GGQ starts 2026-07-31T17:01Z === 1 Aug 00:01 in Bangkok.
    // Formatting that instant as UTC queried 31 Jul and returned no winners.
    expect(formatBangkokQuestDate(new Date('2026-07-31T17:01:00.000Z'))).toBe(
      '2026-08-01',
    );
  });

  it('given a Bangkok-inset GGQ end > then it stays the last Bangkok day of the month', () => {
    expect(formatBangkokQuestDate(new Date('2026-08-31T16:59:00.000Z'))).toBe(
      '2026-08-31',
    );
  });
});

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

/**
 * This lookup feeds TWO money-path readers: the public leaderboard and
 * `getQuestExtraPointTasksForRange`, which builds frozen payout manifests.
 * Both take the newest by start date.
 *
 * A sponsor quest may cover the same dates as the monthly campaign on purpose,
 * and it will usually have the NEWER start date — so without narrowing, the
 * first sponsor quest created would silently take over the GGQ leaderboard and
 * the GGQ payout manifest. Same class of failure as the two-live-GGQ bug, but
 * on money rather than display.
 */
describe('questCoveringRangeFilter > quest kind', () => {
  it('given the GGQ kind > then it also matches quests saved before the field existed', () => {
    const filter = questCoveringRangeFilter('2026-07-01', '2026-07-31', {
      questType: 'ggq',
    });

    expect(filter.quest_type).toEqual({ $in: ['ggq', null] });
  });

  it('given no kind asked for > then the filter is unchanged', () => {
    expect(
      questCoveringRangeFilter('2026-07-01', '2026-07-31'),
    ).not.toHaveProperty('quest_type');
  });

  it('given the GGQ kind > then the date and draft clauses still apply', () => {
    const filter = questCoveringRangeFilter('2026-07-01', '2026-07-31', {
      questType: 'ggq',
    });

    expect(filter.publication_status).toEqual({ $ne: 'draft' });
    expect(filter.start_date).toBeDefined();
    expect(filter.end_date).toBeDefined();
  });
});
