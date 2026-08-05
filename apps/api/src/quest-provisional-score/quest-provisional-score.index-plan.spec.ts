import { planQuestScoreIndexWork } from './quest-provisional-score.index-plan';
import {
  QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES,
  QuestProvisionalScoreObservedIndex,
  QuestProvisionalScoreRequiredIndex,
} from './quest-provisional-score.indexes';

const UNIQUE: QuestProvisionalScoreRequiredIndex = {
  collection: 'quest_user_score_projections',
  name: 'uniq_quest_user_score_projection',
  key: { quest_id: 1, projection_version: 1, user_id: 1 },
  unique: true,
};

const PLAIN: QuestProvisionalScoreRequiredIndex = {
  collection: 'quest_user_score_projections',
  name: 'quest_user_score_rank',
  key: { quest_id: 1, score: -1 },
};

function observed(
  entries: Array<[string, QuestProvisionalScoreObservedIndex[]]>,
): ReadonlyMap<string, readonly QuestProvisionalScoreObservedIndex[]> {
  return new Map(entries);
}

describe('planQuestScoreIndexWork', () => {
  it('given a collection that does not exist yet > then plans to create everything', () => {
    // The normal first-run state on production: all three collections absent.
    // Not an error — Mongo materialises a collection on first index creation.
    const plan = planQuestScoreIndexWork([UNIQUE, PLAIN], observed([]));

    expect(plan.create).toEqual([UNIQUE, PLAIN]);
    expect(plan.satisfied).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it('given an index already matching > then leaves it alone', () => {
    const plan = planQuestScoreIndexWork(
      [UNIQUE],
      observed([
        [
          UNIQUE.collection,
          [{ name: UNIQUE.name, key: UNIQUE.key, unique: true }],
        ],
      ]),
    );

    expect(plan.satisfied).toEqual([UNIQUE]);
    expect(plan.create).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  /*
   * The case this is a planner for. An index under the right NAME with the wrong
   * spec cannot be created over — Mongo rejects it — and cannot be silently
   * dropped and rebuilt either. Two of the six are `unique` on projection
   * collections backing a money-path board; dropping a unique index even briefly
   * removes the constraint stopping two rows claiming one identity.
   */
  it('given the same name with a different spec > then reports a conflict, never a create', () => {
    const drifted = { name: UNIQUE.name, key: UNIQUE.key, unique: false };

    const plan = planQuestScoreIndexWork(
      [UNIQUE],
      observed([[UNIQUE.collection, [drifted]]]),
    );

    expect(plan.conflicts).toEqual([{ required: UNIQUE, observed: drifted }]);
    expect(plan.create).toEqual([]);
    expect(plan.satisfied).toEqual([]);
  });

  it('given a differing key order under the right name > then also a conflict', () => {
    // Key ORDER decides which queries an index serves, so a reordered compound
    // index is a different index wearing the same name.
    const reordered = {
      name: UNIQUE.name,
      key: { user_id: 1, quest_id: 1, projection_version: 1 } as Record<
        string,
        1 | -1
      >,
      unique: true,
    };

    const plan = planQuestScoreIndexWork(
      [UNIQUE],
      observed([[UNIQUE.collection, [reordered]]]),
    );

    expect(plan.conflicts).toHaveLength(1);
    expect(plan.create).toEqual([]);
  });

  it('given unrelated indexes on the collection > then ignores them', () => {
    const plan = planQuestScoreIndexWork(
      [PLAIN],
      observed([[PLAIN.collection, [{ name: '_id_', key: { _id: 1 } }]]]),
    );

    expect(plan.create).toEqual([PLAIN]);
    expect(plan.conflicts).toEqual([]);
  });

  it('plans every index the startup guard actually demands', () => {
    // Fences the migration against the contract itself: if someone adds a
    // required index, this proves the planner covers it rather than the boot
    // discovering it in production.
    const plan = planQuestScoreIndexWork(
      QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES,
      observed([]),
    );

    expect(plan.create).toHaveLength(
      QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.length,
    );
    expect(plan.create.filter((i) => i.unique).length).toBeGreaterThan(0);
  });
});
