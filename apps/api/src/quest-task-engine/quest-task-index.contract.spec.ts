import {
  QUEST_TASK_V2_REQUIRED_INDEXES,
  questTaskIndexMatches,
  type RequiredQuestTaskIndex,
} from './quest-task-index.contract';

/**
 * questTaskIndexMatches is the gate that decides whether a live Mongo index
 * satisfies a task-v2 fence. A false match lets the engine start without a
 * unique partial filter — which is how double-credit slips through. These
 * cases pin the fail-closed edges that migration/transaction specs only
 * exercise indirectly with happy-path fixtures.
 */
describe('questTaskIndexMatches', () => {
  const withPartial = QUEST_TASK_V2_REQUIRED_INDEXES.find(
    (index) => index.partialFilterExpression,
  ) as RequiredQuestTaskIndex;
  const withoutPartial = QUEST_TASK_V2_REQUIRED_INDEXES.find(
    (index) => !index.partialFilterExpression && index.unique,
  ) as RequiredQuestTaskIndex;

  it('accepts an exact unique + partialFilterExpression match', () => {
    expect(
      questTaskIndexMatches(
        {
          name: withPartial.name,
          key: { ...withPartial.key },
          unique: true,
          partialFilterExpression: {
            ...withPartial.partialFilterExpression,
          },
        },
        withPartial,
      ),
    ).toBe(true);
  });

  it('rejects a sparse index even when every other field matches', () => {
    expect(
      questTaskIndexMatches(
        {
          name: withoutPartial.name,
          key: { ...withoutPartial.key },
          unique: true,
          sparse: true,
        },
        withoutPartial,
      ),
    ).toBe(false);
  });

  it('rejects unique=false when the required fence is unique', () => {
    expect(
      questTaskIndexMatches(
        {
          name: withoutPartial.name,
          key: { ...withoutPartial.key },
          unique: false,
        },
        withoutPartial,
      ),
    ).toBe(false);
  });

  it('rejects a missing partialFilterExpression when the fence requires one', () => {
    expect(
      questTaskIndexMatches(
        {
          name: withPartial.name,
          key: { ...withPartial.key },
          unique: true,
        },
        withPartial,
      ),
    ).toBe(false);
  });

  it('rejects an unexpected partialFilterExpression on a fence that has none', () => {
    expect(
      questTaskIndexMatches(
        {
          name: withoutPartial.name,
          key: { ...withoutPartial.key },
          unique: true,
          partialFilterExpression: { orphan: { $type: 'string' } },
        },
        withoutPartial,
      ),
    ).toBe(false);
  });

  it('rejects a key-shape drift that would still share the index name', () => {
    const [firstKey] = Object.keys(withoutPartial.key);
    expect(firstKey).toBeTruthy();
    expect(
      questTaskIndexMatches(
        {
          name: withoutPartial.name,
          key: { [firstKey!]: 1, drifted_field: 1 },
          unique: true,
        },
        withoutPartial,
      ),
    ).toBe(false);
  });
});
