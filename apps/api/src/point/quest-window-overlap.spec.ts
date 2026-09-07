import {
  QUEST_WINDOW_OVERLAP,
  overlappingQuestFilter,
  questWindowOverlapConflict,
} from './quest-window-overlap';

/**
 * The GGQ rhythm is 1st of the month 00:01 to the last day 23:59. The most
 * important property here is the NEGATIVE one: September and October are
 * back-to-back with a two-minute gap and must never be treated as
 * overlapping, or creating next month's quest would be refused every time.
 */
const sept = {
  start: new Date('2026-09-01T00:01:00+07:00'),
  end: new Date('2026-09-30T23:59:00+07:00'),
};
const oct = {
  start: new Date('2026-10-01T00:01:00+07:00'),
  end: new Date('2026-10-31T23:59:00+07:00'),
};

/** Does a stored quest window match the filter built for a candidate window? */
function matches(
  stored: { start: Date; end: Date },
  candidate: { start: Date; end: Date },
): boolean {
  const filter = overlappingQuestFilter(candidate.start, candidate.end) as {
    start_date: { $lte: Date };
    end_date: { $gte: Date };
  };
  return (
    stored.start.getTime() <= filter.start_date.$lte.getTime() &&
    stored.end.getTime() >= filter.end_date.$gte.getTime()
  );
}

describe('overlappingQuestFilter', () => {
  it('given consecutive months > then they do not overlap', () => {
    expect(matches(sept, oct)).toBe(false);
    expect(matches(oct, sept)).toBe(false);
  });

  it('given the identical window > then it overlaps', () => {
    expect(matches(sept, sept)).toBe(true);
  });

  it('given a window fully inside another > then it overlaps', () => {
    const midSept = {
      start: new Date('2026-09-10T00:00:00+07:00'),
      end: new Date('2026-09-20T00:00:00+07:00'),
    };
    expect(matches(sept, midSept)).toBe(true);
    expect(matches(midSept, sept)).toBe(true);
  });

  it('given a window that straddles the boundary > then it overlaps', () => {
    const straddle = {
      start: new Date('2026-09-25T00:00:00+07:00'),
      end: new Date('2026-10-05T00:00:00+07:00'),
    };
    expect(matches(sept, straddle)).toBe(true);
    expect(matches(oct, straddle)).toBe(true);
  });

  it('given windows touching at a single instant > then they overlap', () => {
    // Deliberate: an end and a start on the same instant means both are live
    // for that instant, which is exactly the state the rule exists to prevent.
    const touching = {
      start: sept.end,
      end: new Date('2026-10-05T00:00:00+07:00'),
    };
    expect(matches(sept, touching)).toBe(true);
  });

  it('excludes drafts and closed quests, and the quest being edited', () => {
    const filter = overlappingQuestFilter(sept.start, sept.end, {
      excludeQuestId: 'quest-1',
    });
    expect(filter).toMatchObject({
      publication_status: { $ne: 'draft' },
      status: { $ne: 'close' },
      _id: { $ne: 'quest-1' },
    });
  });

  it('given no quest id to exclude > then no _id clause is added', () => {
    expect(overlappingQuestFilter(sept.start, sept.end)).not.toHaveProperty(
      '_id',
    );
  });

  /**
   * Sponsor quests are allowed to overlap each other. The scope carries the
   * quest kind so the rule narrows instead of being rewritten (Phase 2).
   */
  it('given a scope > then the check is narrowed to that quest kind', () => {
    expect(
      overlappingQuestFilter(sept.start, sept.end, {
        scope: { quest_type: 'ggq' },
      }),
    ).toMatchObject({ quest_type: 'ggq' });
  });
});

describe('questWindowOverlapConflict', () => {
  it('names the clashing quest so the operator knows which one to look at', () => {
    const error = questWindowOverlapConflict('GGQ September 2026');
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: QUEST_WINDOW_OVERLAP,
      message:
        'Another quest "GGQ September 2026" already runs during these dates. Choose dates that don\'t overlap.',
    });
  });

  it('given an unnamed quest > then the message still reads as a sentence', () => {
    expect(questWindowOverlapConflict(null).getResponse()).toMatchObject({
      message:
        "Another quest already runs during these dates. Choose dates that don't overlap.",
    });
  });
});
