import {
  normalizeQuestType,
  questTypeMatch,
  questWindowOverlapScope,
} from './quest-type';

/**
 * GGQ is the monthly campaign and runs one at a time. Sponsor quests are a
 * different kind of campaign: they may run alongside GGQ and alongside each
 * other, because a sponsor is buying their own competition, not a slot in the
 * monthly one.
 *
 * The whole feature turns on one thing being right: EVERY QUEST THAT EXISTS
 * TODAY has no `quest_type` field, and every one of them is a GGQ. A filter
 * that matches only the literal string silently stops seeing them — which
 * would let a second GGQ go live, the exact silent failure the overlap rule
 * was written to prevent (see quest-window-overlap.ts).
 */
describe('normalizeQuestType', () => {
  it('given a quest saved before this field existed > then it is a GGQ', () => {
    expect(normalizeQuestType(undefined)).toBe('ggq');
    expect(normalizeQuestType(null)).toBe('ggq');
  });

  it('given a stored type > then it survives', () => {
    expect(normalizeQuestType('ggq')).toBe('ggq');
    expect(normalizeQuestType('sponsor')).toBe('sponsor');
  });

  it('given anything else > then it falls back to GGQ rather than inventing a kind', () => {
    // Failing to 'sponsor' would exempt a corrupt row from the overlap rule.
    // Failing to 'ggq' is the strict direction.
    expect(normalizeQuestType('SPONSOR')).toBe('ggq');
    expect(normalizeQuestType('')).toBe('ggq');
    expect(normalizeQuestType(7)).toBe('ggq');
    expect(normalizeQuestType({ quest_type: 'sponsor' })).toBe('ggq');
  });
});

describe('questTypeMatch', () => {
  /**
   * `$in: [..., null]` is the one form that matches a MISSING field as well as
   * an explicitly null one. `{ quest_type: 'ggq' }` alone would skip every
   * quest in the database right now.
   */
  it('given GGQ > then it also matches quests saved before the field existed', () => {
    expect(questTypeMatch('ggq')).toEqual({
      quest_type: { $in: ['ggq', null] },
    });
  });

  it('given sponsor > then it matches only quests explicitly marked sponsor', () => {
    // A quest with no field is a GGQ, never a sponsor quest.
    expect(questTypeMatch('sponsor')).toEqual({ quest_type: 'sponsor' });
  });

  it('given any type > then the clause is a single flat key', () => {
    // It gets spread into filters that already own `$and` and `$or` — a second
    // top-level `$or` would silently replace theirs.
    for (const type of ['ggq', 'sponsor'] as const) {
      const keys = Object.keys(questTypeMatch(type));
      expect(keys).toEqual(['quest_type']);
    }
  });
});

describe('questWindowOverlapScope', () => {
  it('given a GGQ > then only other GGQs block its window', () => {
    expect(questWindowOverlapScope('ggq')).toEqual({
      quest_type: { $in: ['ggq', null] },
    });
  });

  /**
   * Sponsor quests overlap each other AND the monthly campaign, deliberately.
   * Null means "do not run the check at all" rather than "match nothing",
   * because a filter matching nothing is one typo away from matching
   * everything.
   */
  it('given a sponsor quest > then the window check does not apply', () => {
    expect(questWindowOverlapScope('sponsor')).toBeNull();
  });
});
