import { liveQuestKind, orderLiveQuests } from './quest-live-list';

/**
 * The customer's quest list. GGQ is the monthly campaign everyone is already
 * playing, so it leads; sponsor quests follow it.
 *
 * Order has to be STABLE. This list is rendered as cards and re-fetched on
 * pull-to-refresh — a list that reshuffles between two identical responses
 * moves a card out from under a thumb mid-tap.
 */
const ggq = { _id: 'a', start_date: '2026-09-01T00:00:00.000Z' };
const sponsorOld = {
  _id: 'b',
  quest_type: 'sponsor',
  start_date: '2026-09-02T00:00:00.000Z',
};
const sponsorNew = {
  _id: 'c',
  quest_type: 'sponsor',
  start_date: '2026-09-08T00:00:00.000Z',
};

describe('liveQuestKind', () => {
  it('given no field > then it is a GGQ', () => {
    // Every quest that predates the field is the monthly campaign.
    expect(liveQuestKind({})).toBe('ggq');
  });

  it('given a sponsor quest > then it is a sponsor quest', () => {
    expect(liveQuestKind({ quest_type: 'sponsor' })).toBe('sponsor');
  });
});

describe('orderLiveQuests', () => {
  it('given a mixed list > then the monthly campaign leads', () => {
    const ordered = orderLiveQuests([sponsorNew, sponsorOld, ggq]);

    expect(ordered.map((q) => q._id)).toEqual(['a', 'c', 'b']);
  });

  it('given sponsor quests > then the newest runs first', () => {
    // Newest start reads as "just launched", which is what a sponsor is
    // paying for.
    expect(orderLiveQuests([sponsorOld, sponsorNew]).map((q) => q._id)).toEqual(
      ['c', 'b'],
    );
  });

  it('given two quests starting at the same instant > then the order is still fixed', () => {
    const left = { _id: 'x', quest_type: 'sponsor', start_date: '2026-09-01' };
    const right = { _id: 'y', quest_type: 'sponsor', start_date: '2026-09-01' };

    expect(orderLiveQuests([right, left]).map((q) => q._id)).toEqual(
      orderLiveQuests([left, right]).map((q) => q._id),
    );
  });

  it('given a quest with no start date > then it sorts last rather than throwing', () => {
    // Older rows predate the required window and must not break the list.
    const undated = { _id: 'z', quest_type: 'sponsor' };

    expect(orderLiveQuests([undated, sponsorNew]).map((q) => q._id)).toEqual([
      'c',
      'z',
    ]);
  });

  it('given the input array > then it is not reordered in place', () => {
    const input = [sponsorNew, ggq];
    orderLiveQuests(input);

    expect(input.map((q) => q._id)).toEqual(['c', 'a']);
  });

  it('given an empty list > then it stays empty', () => {
    expect(orderLiveQuests([])).toEqual([]);
  });
});
