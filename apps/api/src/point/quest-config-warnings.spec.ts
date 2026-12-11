import {
  QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
  QUEST_LIVE_WITHOUT_REWARDS,
  QUEST_LIVE_WITHOUT_TASKS,
  questConfigWarnings,
} from './quest-config-warnings';

const NOW = new Date('2026-09-15T12:00:00+07:00');

const liveQuest = (overrides: Record<string, unknown> = {}) => ({
  start_date: new Date('2026-09-01T00:01:00+07:00'),
  end_date: new Date('2026-09-30T23:59:00+07:00'),
  publication_status: 'published',
  status: 'open',
  tasks: [{ task_key: 'task_1', enabled: true }],
  rewards: [{ rank: 1, reward: 1000, currency: 'THB' }],
  ...overrides,
});

const codes = (quest: Record<string, unknown>) =>
  questConfigWarnings(quest, NOW).map((warning) => warning.code);

describe('questConfigWarnings', () => {
  it('given a fully configured live quest > then nothing is reported', () => {
    expect(
      questConfigWarnings(
        liveQuest({
          provisional_scoring: {
            policy: 'tracked_pending_v1',
            state: 'live',
          },
        }),
        NOW,
      ),
    ).toEqual([]);
  });

  /**
   * GGQ September 2026 after month-roll: live, prizes and tasks set, but
   * `provisional_scoring` never written. The customer Quest tab then serves
   * the legacy approved-only board, which is empty while merchant approvals
   * still take weeks — "No activity yet" with other members' pending shops
   * invisible. Same silent class as the empty-task launch.
   */
  it('given a live GGQ without tracked-pending scoring > then it warns that the customer board is empty', () => {
    const warnings = questConfigWarnings(liveQuest(), NOW);
    expect(warnings.map((warning) => warning.code)).toContain(
      QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
    );
    expect(
      warnings.find(
        (warning) => warning.code === QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
      )?.message,
    ).toContain('empty leaderboard');
  });

  it('given scoring still in shadow > then the customer board is still the legacy one', () => {
    expect(
      codes(
        liveQuest({
          provisional_scoring: {
            policy: 'tracked_pending_v1',
            state: 'shadow',
          },
        }),
      ),
    ).toContain(QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING);
  });

  it('given live or frozen scoring > then it stays quiet', () => {
    expect(
      codes(
        liveQuest({
          provisional_scoring: {
            policy: 'tracked_pending_v1',
            state: 'live',
          },
        }),
      ),
    ).not.toContain(QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING);
    expect(
      codes(
        liveQuest({
          provisional_scoring: {
            policy: 'tracked_pending_v1',
            state: 'frozen',
          },
        }),
      ),
    ).not.toContain(QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING);
  });

  it('given a live task_v2 or sponsor quest > then it does not demand tracked-pending scoring', () => {
    expect(codes(liveQuest({ reward_model: 'task_v2' }))).not.toContain(
      QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
    );
    expect(codes(liveQuest({ quest_type: 'sponsor' }))).not.toContain(
      QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
    );
  });

  /**
   * The GGQ September 2026 state: live, earning, zero stored tasks, and
   * nothing anywhere saying so.
   */
  it('given a live quest with no tasks > then it warns, naming what customers see', () => {
    const warnings = questConfigWarnings(liveQuest({ tasks: [] }), NOW);
    expect(warnings[0].code).toBe(QUEST_LIVE_WITHOUT_TASKS);
    // Describes the customer-visible consequence, not the internal state, so
    // an operator can judge urgency without reading the code.
    expect(warnings[0].message).toContain('automatic brand list');
  });

  // Product rule, 6 Dec 2026: from the January 2027 GGQ there is no default
  // brand set, so a quest with no tasks shows no brands and pays no extra
  // points. The warning must say that, not promise an automatic list.
  it('given a live January 2027 quest with no tasks > then it warns that customers see no brands and no extra points pay', () => {
    const warnings = questConfigWarnings(
      liveQuest({
        start_date: new Date('2027-01-01T00:00:00+07:00'),
        end_date: new Date('2027-01-31T23:59:00+07:00'),
        tasks: [],
      }),
      new Date('2027-01-15T12:00:00+07:00'),
    );
    expect(warnings[0].code).toBe(QUEST_LIVE_WITHOUT_TASKS);
    expect(warnings[0].message).not.toContain('automatic brand list');
    expect(warnings[0].message).toBe(
      'This quest is live with no tasks. Customers see no brands to shop for this quest, and no extra points pay. Add tasks now.',
    );
  });

  it('given every task disabled > then it counts as empty', () => {
    // A switched-off task is invisible to a customer, which is the only sense
    // of "empty" that matters here.
    expect(codes(liveQuest({ tasks: [{ enabled: false }] }))).toContain(
      QUEST_LIVE_WITHOUT_TASKS,
    );
  });

  it('given a live quest with no prizes > then it warns that points buy nothing', () => {
    expect(codes(liveQuest({ rewards: [] }))).toEqual([
      QUEST_LIVE_WITHOUT_REWARDS,
      QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
    ]);
  });

  it('given both missing > then both are reported', () => {
    expect(codes(liveQuest({ tasks: [], rewards: [] }))).toEqual([
      QUEST_LIVE_WITHOUT_TASKS,
      QUEST_LIVE_WITHOUT_REWARDS,
      QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
    ]);
  });

  /**
   * The negative cases matter most. A banner that cries wolf on every
   * half-built draft trains operators to ignore it, which leaves them worse
   * off than having no banner at all.
   */
  it('given a scheduled quest that has not started > then it stays quiet', () => {
    expect(
      codes(
        liveQuest({
          tasks: [],
          rewards: [],
          start_date: new Date('2026-10-01T00:01:00+07:00'),
          end_date: new Date('2026-10-31T23:59:00+07:00'),
        }),
      ),
    ).toEqual([]);
  });

  it('given a finished quest > then it stays quiet', () => {
    expect(
      codes(
        liveQuest({
          tasks: [],
          rewards: [],
          start_date: new Date('2026-08-01T00:01:00+07:00'),
          end_date: new Date('2026-08-31T23:59:00+07:00'),
        }),
      ),
    ).toEqual([]);
  });

  it('given a closed or draft quest > then it stays quiet', () => {
    expect(codes(liveQuest({ tasks: [], status: 'close' }))).toEqual([]);
    expect(
      codes(liveQuest({ tasks: [], publication_status: 'draft' })),
    ).toEqual([]);
  });

  it('given no quest at all > then it returns nothing rather than throwing', () => {
    // Advisory warnings must never be the reason an admin page fails to load.
    expect(questConfigWarnings(null, NOW)).toEqual([]);
    expect(questConfigWarnings(undefined, NOW)).toEqual([]);
  });

  it('given a record with no dates > then it follows the existing live contract', () => {
    // `isActiveQuestRecord` treats a quest with no start or end as running —
    // that is how legacy rows written before the date fields existed are kept
    // visible. Warnings inherit that definition rather than inventing a second
    // one, so an undated legacy quest with no tasks is still flagged.
    expect(questConfigWarnings({}, NOW).map((w) => w.code)).toEqual([
      QUEST_LIVE_WITHOUT_TASKS,
      QUEST_LIVE_WITHOUT_REWARDS,
      QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
    ]);
  });
});
