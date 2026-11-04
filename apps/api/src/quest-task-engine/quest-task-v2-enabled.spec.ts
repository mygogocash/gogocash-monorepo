import { isQuestTaskV2Enabled } from './quest-task-v2-enabled';

describe('isQuestTaskV2Enabled', () => {
  it.each<[string, boolean]>([
    ['true', true],
    ['TRUE', true],
    [' TRUE ', true],
    ['1', false],
    ['yes', false],
    ['false', false],
    ['False', false],
    ['', false],
  ])('reads QUEST_TASK_V2_ENABLED=%p as %p', (raw, expected) => {
    expect(isQuestTaskV2Enabled({ QUEST_TASK_V2_ENABLED: raw })).toBe(expected);
  });

  it('is off when the variable is unset', () => {
    expect(isQuestTaskV2Enabled({})).toBe(false);
  });

  it('reads process.env at call time when no env is passed', () => {
    const previous = process.env.QUEST_TASK_V2_ENABLED;
    try {
      process.env.QUEST_TASK_V2_ENABLED = ' TRUE ';
      expect(isQuestTaskV2Enabled()).toBe(true);
      process.env.QUEST_TASK_V2_ENABLED = '1';
      expect(isQuestTaskV2Enabled()).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.QUEST_TASK_V2_ENABLED;
      else process.env.QUEST_TASK_V2_ENABLED = previous;
    }
  });
});
