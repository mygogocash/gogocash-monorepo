import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';

describe('QuestEconomicMutationPolicy', () => {
  const policy = new QuestEconomicMutationPolicy();
  const now = new Date('2026-07-23T10:00:00.000Z');

  it('allows economic and presentation edits before start with no effects', () => {
    expect(
      policy.capabilities(
        { start_date: new Date('2026-08-01T00:00:00.000Z') },
        undefined,
        now,
      ),
    ).toEqual({
      can_edit_campaign_economics: true,
      can_edit_task_economics: true,
      can_edit_task_economics_live: true,
      can_edit_rewards: true,
      can_edit_rewards_live: true,
      can_edit_presentation: true,
      can_create_revision: true,
      freeze_reason: null,
    });
  });

  it('freezes every economic surface after start for any reward model', () => {
    const capabilities = policy.capabilities(
      { start_date: new Date('2026-07-01T00:00:00.000Z') },
      undefined,
      now,
    );

    expect(capabilities).toMatchObject({
      can_edit_campaign_economics: false,
      can_edit_task_economics: false,
      can_edit_rewards: false,
      can_edit_presentation: true,
      freeze_reason: 'QUEST_ALREADY_STARTED',
    });
  });

  it('freezes a future quest when durable effects already exist', () => {
    expect(
      policy.capabilities(
        { start_date: new Date('2026-08-01T00:00:00.000Z') },
        { has_progress: true },
        now,
      ).freeze_reason,
    ).toBe('QUEST_HAS_EFFECTS');
  });

  it('freezes a published future revision before it starts', () => {
    expect(
      policy.capabilities(
        {
          revision_of: 'source-quest',
          publication_status: 'published',
          start_date: new Date('2026-08-01T00:00:00.000Z'),
        },
        undefined,
        now,
      ).freeze_reason,
    ).toBe('QUEST_REVISION_PUBLISHED');
  });

  it('rejects moving a future quest window into the past', () => {
    expect(() =>
      policy.assertEconomicMutationAllowed(
        { start_date: new Date('2026-08-01T00:00:00.000Z') },
        undefined,
        {
          now,
          next_start_date: new Date('2026-07-01T00:00:00.000Z'),
        },
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'QUEST_TASK_CONFIG_FROZEN',
          freeze_reason: 'QUEST_ALREADY_STARTED',
        }),
      }),
    );
  });

  describe('assertFutureStartWindow', () => {
    it('allows a start window that is still ahead of now', () => {
      expect(() =>
        policy.assertFutureStartWindow(
          new Date('2026-08-01T00:00:00.000Z'),
          now,
        ),
      ).not.toThrow();
    });

    for (const [label, startDate] of [
      ['a window that already opened', new Date('2026-07-23T09:59:59.000Z')],
      ['a window opening exactly now', new Date(now)],
      ['an unparseable window', new Date('not-a-date')],
    ] as const) {
      it(`rejects ${label}`, () => {
        expect(() => policy.assertFutureStartWindow(startDate, now)).toThrow(
          expect.objectContaining({
            response: expect.objectContaining({
              code: 'QUEST_TASK_CONFIG_FROZEN',
              freeze_reason: 'QUEST_ALREADY_STARTED',
            }),
          }),
        );
      });
    }
  });

  it('refuses live task economics once the earning window has closed', () => {
    expect(
      policy.capabilities(
        {
          start_date: new Date('2026-07-01T00:00:00.000Z'),
          end_date: new Date('2026-07-31T17:00:00.000Z'),
        },
        undefined,
        new Date('2026-08-01T06:52:00.000Z'),
      ),
    ).toMatchObject({
      can_edit_task_economics_live: false,
      freeze_reason: 'QUEST_ECONOMICS_WINDOW_CLOSED',
    });
  });
});

/**
 * `can_edit_task_economics_live` has existed since #1313 and nothing read it.
 * These pin the gate that finally does.
 *
 * The asymmetry with campaign economics is the point: a campaign's window,
 * audience and caps must not move once users are competing under them, but a
 * task's price is exactly what the founder needs to change mid-flight.
 */
describe('QuestEconomicMutationPolicy task economics while running', () => {
  const policy = new QuestEconomicMutationPolicy();
  const now = new Date('2026-08-01T10:00:00.000Z');
  const running = {
    start_date: new Date('2026-07-01T00:00:00.000Z'),
    end_date: new Date('2026-08-31T00:00:00.000Z'),
  };

  it('given a running campaign > then task economics may change even though campaign economics may not', () => {
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(running, undefined, { now }),
    ).not.toThrow();
    expect(() =>
      policy.assertEconomicMutationAllowed(running, undefined, { now }),
    ).toThrow();
  });

  it('given a running campaign with progress already recorded > then task economics still may change', () => {
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(
        running,
        { has_progress: true, has_award: true, has_outbox: false },
        { now },
      ),
    ).not.toThrow();
  });

  // The settlement fence, and the reason this is not simply "always allowed".
  it('given a closed window > then task economics are refused, because prizes pay from final standings', () => {
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(
        {
          start_date: new Date('2026-06-01T00:00:00.000Z'),
          end_date: new Date('2026-06-30T00:00:00.000Z'),
        },
        undefined,
        { now },
      ),
    ).toThrow(/frozen/i);
  });

  it('given a campaign that has not started > then it keeps the stricter pre-start gate', () => {
    const future = {
      start_date: new Date('2026-09-01T00:00:00.000Z'),
      end_date: new Date('2026-09-30T00:00:00.000Z'),
    };
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(future, undefined, { now }),
    ).not.toThrow();
    // A published revision is still refused before start, exactly as before.
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(
        { ...future, revision_of: 'q1', publication_status: 'published' },
        undefined,
        { now },
      ),
    ).toThrow();
  });
});

/**
 * Rewards share `canEditEconomics` with tasks today, with no `_live` variant.
 * They are a different risk class: a task's price changes what a FUTURE
 * purchase earns, but a reward tier rewrites what a rank is worth to someone
 * already competing for it — and the amount is baked into banner artwork that
 * does not change with the document.
 *
 * Founder decision (2026-08-01): editable mid-campaign, behind a confirmation.
 */
describe('QuestEconomicMutationPolicy reward tiers while running', () => {
  const policy = new QuestEconomicMutationPolicy();
  const now = new Date('2026-08-01T10:00:00.000Z');
  const running = {
    start_date: new Date('2026-07-01T00:00:00.000Z'),
    end_date: new Date('2026-08-31T00:00:00.000Z'),
  };

  it('given a running campaign > then rewards are editable only once acknowledged', () => {
    expect(() =>
      policy.assertRewardMutationAllowed(running, undefined, { now }),
    ).toThrow(/acknowledge/i);
    expect(() =>
      policy.assertRewardMutationAllowed(running, undefined, {
        now,
        acknowledged: true,
      }),
    ).not.toThrow();
  });

  it('given a closed window > then acknowledgement does not unlock it', () => {
    expect(() =>
      policy.assertRewardMutationAllowed(
        {
          start_date: new Date('2026-06-01T00:00:00.000Z'),
          end_date: new Date('2026-06-30T00:00:00.000Z'),
        },
        undefined,
        { now, acknowledged: true },
      ),
    ).toThrow(/frozen/i);
  });

  it('given a campaign that has not started > then no acknowledgement is needed', () => {
    expect(() =>
      policy.assertRewardMutationAllowed(
        {
          start_date: new Date('2026-09-01T00:00:00.000Z'),
          end_date: new Date('2026-09-30T00:00:00.000Z'),
        },
        undefined,
        { now },
      ),
    ).not.toThrow();
  });

  it('given a running campaign > then the capability is advertised separately from the frozen one', () => {
    const capabilities = policy.capabilities(running, undefined, now);
    expect(capabilities.can_edit_rewards).toBe(false);
    expect(capabilities.can_edit_rewards_live).toBe(true);
  });
});

/**
 * Live editing was scoped to TASKS, but `updateQuestTasks` carries audience,
 * per-user caps, reward_model and timezone in the same payload. The admin UI
 * keeps those on the strict flag; a direct API call did not, so a cap could be
 * raised mid-campaign — retroactively changing how much anyone could earn.
 */
describe('QuestEconomicMutationPolicy live edits are task-scoped', () => {
  const policy = new QuestEconomicMutationPolicy();
  const now = new Date('2026-08-01T10:00:00.000Z');
  const running = {
    start_date: new Date('2026-07-01T00:00:00.000Z'),
    end_date: new Date('2026-08-31T00:00:00.000Z'),
  };

  it('given a running campaign and a task-only change > then it is allowed', () => {
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(running, undefined, { now }),
    ).not.toThrow();
  });

  it('given a running campaign and a change beyond tasks > then it falls back to the strict campaign gate', () => {
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(running, undefined, {
        now,
        touches_non_task_economics: true,
      }),
    ).toThrow(/frozen after publication, start, or progress/i);
  });

  it('given a campaign that has not started > then a change beyond tasks is still allowed', () => {
    expect(() =>
      policy.assertTaskEconomicMutationAllowed(
        {
          start_date: new Date('2026-09-01T00:00:00.000Z'),
          end_date: new Date('2026-09-30T00:00:00.000Z'),
        },
        undefined,
        { now, touches_non_task_economics: true },
      ),
    ).not.toThrow();
  });
});
