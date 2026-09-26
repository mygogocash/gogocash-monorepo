import {
  QUEST_REVISION_PREFLIGHT_REQUIRED,
  QUEST_REVISION_REFERRAL_CAP_REQUIRED,
  QUEST_REVISION_REFERRAL_SPLIT_UNEVEN,
  QUEST_REVISION_REFERRAL_TASK_DUPLICATE,
  questRevisionContentBlockers,
  questRevisionWorkflowReadiness,
} from './quest-revision-readiness';

describe('questRevisionWorkflowReadiness', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QUEST_REVISION_WORKFLOW_ENABLED: 'true',
      QUEST_TASK_V2_ENABLED: 'true',
      QUEST_REVISION_PUBLISH_READY: 'true',
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  const completeDraft = {
    publication_status: 'draft',
    reward_model: 'task_v2',
    tasks: [
      {
        task_key: 'task_referral_12345678',
        task_type: 'friend_referral',
        points: 50,
        enabled: true,
        wording_en: 'Invite an eligible friend',
        completion_rule: 'account_created',
      },
    ],
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: 20 },
    rewards: [{ rank: 1, reward: 1200 }],
    banner_en: 'banner-en',
    banner_th: 'banner-th',
    sub_banner_en: 'sub-banner-en',
    sub_banner_th: 'sub-banner-th',
    blocked_decisions: [],
  };

  it('allows a complete selected draft only after an authoritative preflight receipt', () => {
    expect(
      questRevisionWorkflowReadiness(completeDraft, {
        canCreateRevision: false,
        publishPreflight: { checked: true, blockers: [] },
      }),
    ).toEqual({
      workflow_enabled: true,
      task_v2_enabled: true,
      publish_ready: true,
      can_create_revision: false,
      can_publish: true,
      blockers: [],
    });
  });

  it('does not let static content checks advertise publication readiness', () => {
    expect(
      questRevisionWorkflowReadiness(completeDraft, {
        canCreateRevision: false,
      }),
    ).toMatchObject({
      can_publish: false,
      blockers: expect.arrayContaining([QUEST_REVISION_PREFLIGHT_REQUIRED]),
    });
  });

  it('fails closed and explains every disabled environment gate', () => {
    process.env.QUEST_REVISION_WORKFLOW_ENABLED = 'false';
    process.env.QUEST_TASK_V2_ENABLED = 'false';
    process.env.QUEST_REVISION_PUBLISH_READY = 'false';

    expect(
      questRevisionWorkflowReadiness(completeDraft, {
        canCreateRevision: false,
      }),
    ).toMatchObject({
      can_create_revision: false,
      can_publish: false,
      blockers: expect.arrayContaining([
        'QUEST_REVISION_WORKFLOW_DISABLED',
        'QUEST_TASK_V2_UNAVAILABLE',
        'QUEST_REVISION_PUBLISH_NOT_READY',
      ]),
    });
  });

  it('does not expose publish for a source quest', () => {
    expect(
      questRevisionWorkflowReadiness(
        { ...completeDraft, publication_status: 'published' },
        { canCreateRevision: true },
      ),
    ).toMatchObject({
      can_create_revision: true,
      can_publish: false,
      blockers: expect.arrayContaining(['QUEST_REVISION_NOT_DRAFT']),
    });
  });

  it('keeps malformed task and reward economics fail-closed', () => {
    expect(
      questRevisionWorkflowReadiness(
        {
          ...completeDraft,
          tasks: [
            {
              task_key: 'client-owned',
              task_type: 'friend_referral',
              points: Number.NaN,
              enabled: true,
              wording_en: '',
              completion_rule: 'anything',
            },
          ],
          rewards: [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 1, reward: -1, currency: 'THB' },
          ],
        },
        { canCreateRevision: false },
      ),
    ).toMatchObject({
      can_publish: false,
      blockers: expect.arrayContaining([
        'QUEST_REVISION_TASKS_INVALID',
        'QUEST_REVISION_REWARDS_INVALID',
      ]),
    });
  });
});

describe('friend_referral publication rules (#2352)', () => {
  const referralDraft = (
    rewardCaps: Record<string, unknown> | undefined,
    completionRule = 'account_created',
    points = 50,
  ) => ({
    publication_status: 'draft',
    reward_model: 'task_v2',
    ...(rewardCaps ? { reward_caps: rewardCaps } : {}),
    tasks: [
      {
        task_key: 'task_referral_12345678',
        task_type: 'friend_referral',
        points,
        enabled: true,
        wording_en: 'Invite an eligible friend',
        completion_rule: completionRule,
      },
    ],
    rewards: [{ rank: 1, reward: 1200 }],
    banner_en: 'banner-en',
    banner_th: 'banner-th',
    sub_banner_en: 'sub-banner-en',
    sub_banner_th: 'sub-banner-th',
    blocked_decisions: [],
  });

  /*
   * #2819 (owner decision D1) reverses #2538: a referral task must carry a
   * per-inviter ceiling, whichever completion rule it uses. The quest's board
   * pays prizes, and without a ceiling cheap sign-ups farm rank.
   */
  describe('the per-inviter ceiling is demanded (#2819)', () => {
    it.each([
      ['no reward_caps at all', undefined],
      ['an explicit null cap', { max_referrals_per_user: null }],
      ['a zero cap', { max_referrals_per_user: 0 }],
      ['a negative cap', { max_referrals_per_user: -3 }],
      ['a fractional cap', { max_referrals_per_user: 2.5 }],
      ['a numeric string', { max_referrals_per_user: '20' }],
    ])(
      'refuses to publish an account_created referral quest with %s',
      (_label, caps) => {
        expect(questRevisionContentBlockers(referralDraft(caps))).toContain(
          QUEST_REVISION_REFERRAL_CAP_REQUIRED,
        );
      },
    );

    it('refuses an account+purchase referral quest with no cap too', () => {
      expect(
        questRevisionContentBlockers(
          referralDraft(undefined, 'first_earning_conversion', 50),
        ),
      ).toContain(QUEST_REVISION_REFERRAL_CAP_REQUIRED);
    });

    it.each(['account_created', 'first_earning_conversion'])(
      'publishes a %s referral quest with a positive whole-number cap',
      (completionRule) => {
        expect(
          questRevisionContentBlockers(
            referralDraft({ max_referrals_per_user: 20 }, completionRule, 50),
          ),
        ).toEqual([]);
      },
    );

    it('does not demand a cap when the only referral task is disabled', () => {
      const draft = referralDraft(undefined);
      draft.tasks[0].enabled = false;
      expect(questRevisionContentBlockers(draft)).not.toContain(
        QUEST_REVISION_REFERRAL_CAP_REQUIRED,
      );
    });
  });

  describe('one referral task per quest (#2819)', () => {
    const withSecondReferral = (enabled: boolean) => {
      const draft = referralDraft({ max_referrals_per_user: 20 });
      return {
        ...draft,
        tasks: [
          ...draft.tasks,
          {
            ...draft.tasks[0],
            task_key: 'task_referral_87654321',
            completion_rule: 'first_earning_conversion',
            enabled,
          },
        ],
      };
    };

    it('refuses two enabled referral tasks', () => {
      // Each would pay the same friend: the once-per-pair fence is keyed
      // without the task, and the award rows are keyed with it.
      expect(questRevisionContentBlockers(withSecondReferral(true))).toContain(
        QUEST_REVISION_REFERRAL_TASK_DUPLICATE,
      );
    });

    it('allows a second referral task that is switched off', () => {
      expect(questRevisionContentBlockers(withSecondReferral(false))).toEqual(
        [],
      );
    });

    it('surfaces the blocker through workflow readiness', () => {
      process.env = {
        ...process.env,
        QUEST_REVISION_WORKFLOW_ENABLED: 'true',
        QUEST_TASK_V2_ENABLED: 'true',
        QUEST_REVISION_PUBLISH_READY: 'true',
      };
      expect(
        questRevisionWorkflowReadiness(withSecondReferral(true), {
          canCreateRevision: false,
          publishPreflight: { checked: true, blockers: [] },
        }),
      ).toMatchObject({
        can_publish: false,
        blockers: [QUEST_REVISION_REFERRAL_TASK_DUPLICATE],
      });
    });
  });

  describe('an account+purchase task must split into two whole halves', () => {
    it('refuses an odd point value', () => {
      expect(
        questRevisionContentBlockers(
          referralDraft(undefined, 'first_earning_conversion', 11),
        ),
      ).toContain(QUEST_REVISION_REFERRAL_SPLIT_UNEVEN);
    });

    it('accepts an even point value', () => {
      expect(
        questRevisionContentBlockers(
          referralDraft(undefined, 'first_earning_conversion', 10),
        ),
      ).not.toContain(QUEST_REVISION_REFERRAL_SPLIT_UNEVEN);
    });

    it('leaves account_created tasks alone — nothing is split there', () => {
      expect(
        questRevisionContentBlockers(
          referralDraft(undefined, 'account_created', 11),
        ),
      ).not.toContain(QUEST_REVISION_REFERRAL_SPLIT_UNEVEN);
    });

    it('ignores a disabled task', () => {
      const draft = referralDraft(undefined, 'first_earning_conversion', 11);
      draft.tasks[0].enabled = false;
      expect(questRevisionContentBlockers(draft)).not.toContain(
        QUEST_REVISION_REFERRAL_SPLIT_UNEVEN,
      );
    });
  });
});
