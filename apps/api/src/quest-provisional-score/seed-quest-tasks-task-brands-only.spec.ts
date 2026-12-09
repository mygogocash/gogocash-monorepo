import { withoutTaskBrandsOnlyQuests } from '../../scripts/seed-quest-tasks-from-offers';

/**
 * Product rule, 6 Dec 2026: from the January 2027 GGQ each month has its own
 * task brands and there is no default set. The seed script copies every brand
 * with its own extra_point into a quest's empty task list, which is exactly a
 * default set, so it must leave quests starting on or after 1 Jan 2027
 * Bangkok alone and say why.
 */
describe('seed-quest-tasks-from-offers and the task-brands-only rule', () => {
  it('given a January 2027 quest and a December 2026 quest > then only December is offered for seeding', () => {
    const january = {
      _id: 'jan',
      start_date: new Date('2026-12-31T17:00:00.000Z'),
      tasks: [],
    };
    const december = {
      _id: 'dec',
      start_date: new Date('2026-11-30T17:00:00.000Z'),
      tasks: [],
    };

    expect(withoutTaskBrandsOnlyQuests([january, december])).toEqual({
      seedable: [december],
      skipped: [{ quest_id: 'jan', reason: 'task_brands_only' }],
    });
  });
});
