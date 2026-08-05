import {
  QuestProvisionalScoreObservedIndex,
  QuestProvisionalScoreRequiredIndex,
  questProvisionalScoreIndexMatches,
} from './quest-provisional-score.indexes';

/**
 * What a migration must do to satisfy the startup guard's index contract.
 *
 * The guard (`assertRequiredIndexes`) refuses to boot when an index is missing
 * or differs, so the migration and the guard have to agree exactly. They agree
 * by construction here: both read `QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES` and
 * both compare with `questProvisionalScoreIndexMatches`. Retyping the specs into
 * a migration would let them drift, and the symptom of drift is a fatal boot.
 *
 * Three outcomes, and the third is why this is a planner rather than a loop:
 *
 *   satisfied — present and matching. Skip.
 *   create    — absent. Safe: `createIndex` also creates the collection.
 *   conflict  — present under the right NAME with a different spec.
 *
 * A conflict must never be auto-resolved. Fixing it means dropping the existing
 * index, and two of these are `unique` on projection collections that back a
 * money-path leaderboard. Dropping a unique index — even briefly — removes the
 * constraint that stops two rows claiming one identity. That is an operator's
 * decision with a maintenance window, not a migration's.
 */

export type QuestScoreIndexPlan = {
  satisfied: QuestProvisionalScoreRequiredIndex[];
  create: QuestProvisionalScoreRequiredIndex[];
  conflicts: Array<{
    required: QuestProvisionalScoreRequiredIndex;
    observed: QuestProvisionalScoreObservedIndex;
  }>;
};

/**
 * `observedByCollection` omits a collection entirely when it does not exist —
 * which is the normal first-run state, not an error. Mongo materialises a
 * collection on first index creation.
 */
export function planQuestScoreIndexWork(
  required: readonly QuestProvisionalScoreRequiredIndex[],
  observedByCollection: ReadonlyMap<
    string,
    readonly QuestProvisionalScoreObservedIndex[]
  >,
): QuestScoreIndexPlan {
  const plan: QuestScoreIndexPlan = {
    satisfied: [],
    create: [],
    conflicts: [],
  };

  for (const want of required) {
    const observed = observedByCollection.get(want.collection) ?? [];
    const sameName = observed.find((index) => index.name === want.name);

    if (!sameName) {
      plan.create.push(want);
      continue;
    }
    if (questProvisionalScoreIndexMatches(want, sameName)) {
      plan.satisfied.push(want);
      continue;
    }
    plan.conflicts.push({ required: want, observed: sameName });
  }

  return plan;
}
