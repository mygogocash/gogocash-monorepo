import { activeQuestFilter, isActiveQuestRecord } from './quest-active-filter';

describe('activeQuestFilter', () => {
  const now = new Date('2026-07-23T12:00:00.000Z');

  it('excludes unpublished drafts and explicitly closed quests', () => {
    expect(activeQuestFilter(now)).toMatchObject({
      publication_status: { $ne: 'draft' },
      status: { $ne: 'close' },
      $and: expect.any(Array),
    });
  });

  it('allows a published scheduled revision to become active by date', () => {
    expect(
      isActiveQuestRecord(
        {
          publication_status: 'published',
          status: 'scheduled',
          start_date: '2026-07-01T00:00:00.000Z',
          end_date: '2026-07-31T23:59:59.999Z',
        },
        now,
      ),
    ).toBe(true);
  });

  it.each([
    { start_date: null, end_date: null },
    { start_date: undefined, end_date: undefined },
  ])('treats missing and null bounds as unbounded: %p', (bounds) => {
    expect(
      isActiveQuestRecord(
        {
          publication_status: 'published',
          status: 'open',
          ...bounds,
        },
        now,
      ),
    ).toBe(true);
  });

  it.each([
    { publication_status: 'draft', status: 'scheduled' },
    { publication_status: 'published', status: 'close' },
  ])('rejects non-public active candidates: %p', (state) => {
    expect(
      isActiveQuestRecord(
        {
          ...state,
          start_date: '2026-07-01T00:00:00.000Z',
          end_date: '2026-07-31T23:59:59.999Z',
        },
        now,
      ),
    ).toBe(false);
  });
});

/**
 * Every customer surface reads ONE active quest, sorted by newest start date.
 * That was safe while the window rule guaranteed only one could be live.
 * Sponsor quests break that guarantee on purpose, so the moment one exists a
 * sponsor quest could out-sort the monthly campaign and take over the Quest
 * page, the shop bonus and the task list — silently, with no error anywhere.
 *
 * Pinning these reads to GGQ changes nothing today (every quest is a GGQ) and
 * stops that the day a sponsor quest is created.
 */
describe('activeQuestFilter > quest kind', () => {
  it('given the GGQ kind > then it also matches quests saved before the field existed', () => {
    const filter = activeQuestFilter(new Date('2026-09-02T00:00:00.000Z'), {
      questType: 'ggq',
    });

    expect(filter.quest_type).toEqual({ $in: ['ggq', null] });
  });

  it('given no kind asked for > then the filter is unchanged', () => {
    // Admin reads and the auto-close sweep want every quest, not just GGQ.
    expect(
      activeQuestFilter(new Date('2026-09-02T00:00:00.000Z')),
    ).not.toHaveProperty('quest_type');
  });

  it('given the GGQ kind > then the date clauses still apply', () => {
    // The kind narrows the filter; it must not replace what was there.
    const filter = activeQuestFilter(new Date('2026-09-02T00:00:00.000Z'), {
      questType: 'ggq',
    });

    expect(filter.publication_status).toEqual({ $ne: 'draft' });
    expect(filter.status).toEqual({ $ne: 'close' });
    expect(Array.isArray(filter.$and)).toBe(true);
  });
});
