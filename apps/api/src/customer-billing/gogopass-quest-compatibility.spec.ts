import {
  assertGoGoPassQuestCompatible,
  GOGOPASS_QUEST_INCOMPATIBLE,
  isEnabledFlag,
} from './gogopass-quest-compatibility';

const enabledEnv = {
  REVENUECAT_ENTITLEMENTS_ENABLED: '  YeS  ',
};

describe('GoGoPass Quest compatibility', () => {
  it.each(['1', ' true ', 'TRUE', ' yes ', 'YeS'])(
    'parses %p as an enabled flag',
    (raw) => {
      expect(isEnabledFlag(raw)).toBe(true);
    },
  );

  it.each([undefined, '', '0', 'false', 'no', 'enabled'])(
    'parses %p as a disabled flag',
    (raw) => {
      expect(isEnabledFlag(raw)).toBe(false);
    },
  );

  it.each([
    ['missing reward model', { tasks: [] }, 'reward_model'],
    [
      'legacy reward model',
      { reward_model: 'legacy_v1', tasks: [] },
      'reward_model',
    ],
    [
      'live provisional scoring',
      {
        reward_model: 'task_v2',
        provisional_scoring: { state: 'live' },
        tasks: [],
      },
      'provisional_scoring',
    ],
    [
      'frozen provisional scoring',
      {
        reward_model: 'task_v2',
        provisional_scoring: { state: ' FROZEN ' },
        tasks: [],
      },
      'provisional_scoring',
    ],
    [
      'enabled positive brand-purchase task',
      {
        reward_model: 'task_v2',
        tasks: [
          {
            task_type: 'brand_purchase',
            enabled: true,
            points: 2,
          },
        ],
      },
      'brand_purchase',
    ],
    [
      'default-enabled positive brand-purchase task',
      {
        reward_model: 'task_v2',
        tasks: [{ task_type: 'brand_purchase', extra_point: 2 }],
      },
      'brand_purchase',
    ],
    [
      'legacy extra points beside an explicit zero points field',
      {
        reward_model: 'task_v2',
        tasks: [
          {
            task_type: 'brand_purchase',
            enabled: true,
            points: 0,
            extra_point: 2,
          },
        ],
      },
      'brand_purchase',
    ],
  ])('rejects %s while GoGoPass is enabled', (_label, quest, reason) => {
    expect(() => assertGoGoPassQuestCompatible(quest, enabledEnv)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: GOGOPASS_QUEST_INCOMPATIBLE,
          reason,
        }),
      }),
    );
  });

  it.each([
    {
      reward_model: 'task_v2',
      provisional_scoring: { state: 'shadow' },
      tasks: [
        {
          task_type: 'brand_purchase',
          enabled: false,
          points: 50,
        },
      ],
    },
    {
      reward_model: 'task_v2',
      tasks: [
        {
          task_type: 'brand_purchase',
          enabled: true,
          points: 0,
        },
        {
          task_type: 'friend_referral',
          enabled: true,
          points: 50,
        },
      ],
    },
  ])('allows a compatible task-v2 Quest', (quest) => {
    expect(() =>
      assertGoGoPassQuestCompatible(quest, enabledEnv),
    ).not.toThrow();
  });

  it('does not constrain Quest configuration while GoGoPass is disabled', () => {
    expect(() =>
      assertGoGoPassQuestCompatible(
        { reward_model: 'legacy_v1', tasks: [] },
        { REVENUECAT_ENTITLEMENTS_ENABLED: 'false' },
      ),
    ).not.toThrow();
  });
});
