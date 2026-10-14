import {
  LEGACY_CRON_JOB_IDS,
  assertLegacyCronDisabledJobs,
  describeLegacyCronDisabledJobs,
  isLegacyCronEnabled,
  isLegacyCronJobEnabled,
  parseLegacyCronDisabledJobs,
} from './legacy-cron-gate';

describe('legacy-cron-gate', () => {
  it('is enabled by default (unset or empty CRON_ENABLED)', () => {
    expect(isLegacyCronEnabled(undefined)).toBe(true);
    expect(isLegacyCronEnabled('')).toBe(true);
  });

  it('is disabled only by the literal string "false"', () => {
    expect(isLegacyCronEnabled('false')).toBe(false);
  });

  it('treats any other value as enabled (exact-match, POSTHOG_ENABLED idiom)', () => {
    expect(isLegacyCronEnabled('true')).toBe(true);
    expect(isLegacyCronEnabled('1')).toBe(true);
    expect(isLegacyCronEnabled('0')).toBe(true);
    expect(isLegacyCronEnabled('FALSE')).toBe(true);
  });
});

/**
 * Migration program P1 step 4: LEGACY_CRON_DISABLED_JOBS switches single
 * legacy jobs off by stable id, so a job can move to its new owner one at a
 * time while CRON_ENABLED keeps the rest. Unset, every job follows
 * CRON_ENABLED exactly as before.
 */
describe('per-job legacy cron gate (LEGACY_CRON_DISABLED_JOBS)', () => {
  it('pins the 41 stable job ids: unique, snake_case and short enough for a one-line gate', () => {
    expect(LEGACY_CRON_JOB_IDS).toHaveLength(41);
    expect(new Set(LEGACY_CRON_JOB_IDS).size).toBe(41);
    for (const id of LEGACY_CRON_JOB_IDS) {
      expect(id).toMatch(/^[a-z][a-z0-9_]{2,35}$/);
    }
  });

  it.each([
    {},
    { LEGACY_CRON_DISABLED_JOBS: '' },
    { LEGACY_CRON_DISABLED_JOBS: ' , ' },
  ])(
    'given no disabled jobs (%j) > then every job follows CRON_ENABLED alone',
    (extra) => {
      for (const id of LEGACY_CRON_JOB_IDS) {
        expect(isLegacyCronJobEnabled(id, { ...extra })).toBe(true);
        expect(
          isLegacyCronJobEnabled(id, { ...extra, CRON_ENABLED: 'false' }),
        ).toBe(false);
      }
    },
  );

  it('given CRON_ENABLED unset in an injected env > then never falls back to the ambient process env', () => {
    const prior = process.env.CRON_ENABLED;
    process.env.CRON_ENABLED = 'false';
    try {
      expect(isLegacyCronJobEnabled('daily_points', {})).toBe(true);
    } finally {
      if (prior === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = prior;
    }
  });

  it('given listed ids > then exactly those jobs are off, and the rest still run', () => {
    const env = {
      LEGACY_CRON_DISABLED_JOBS: ' daily_points ,monthly_ranking_payout',
    };
    expect(isLegacyCronJobEnabled('daily_points', env)).toBe(false);
    expect(isLegacyCronJobEnabled('monthly_ranking_payout', env)).toBe(false);
    expect(isLegacyCronJobEnabled('purchase_pull', env)).toBe(true);
  });

  it('matches ids exactly: a near miss disables nothing (and the boot check refuses it)', () => {
    const env = { LEGACY_CRON_DISABLED_JOBS: 'Daily_Points,daily-points' };
    expect(isLegacyCronJobEnabled('daily_points', env)).toBe(true);
    expect(parseLegacyCronDisabledJobs(env.LEGACY_CRON_DISABLED_JOBS)).toEqual({
      disabled: new Set(),
      unknown: ['Daily_Points', 'daily-points'],
      refused: [],
    });
  });

  it('never disables the scheduler heartbeat per job: it attests that this process owns the crons', () => {
    const env = { LEGACY_CRON_DISABLED_JOBS: 'scheduler_heartbeat' };
    expect(isLegacyCronJobEnabled('scheduler_heartbeat', env)).toBe(true);
    expect(parseLegacyCronDisabledJobs('scheduler_heartbeat').refused).toEqual([
      'scheduler_heartbeat',
    ]);
  });

  describe('assertLegacyCronDisabledJobs (boot check)', () => {
    it('given nothing or known ids > then passes', () => {
      expect(() => assertLegacyCronDisabledJobs({})).not.toThrow();
      expect(() =>
        assertLegacyCronDisabledJobs({
          LEGACY_CRON_DISABLED_JOBS: 'daily_points,purchase_pull',
        }),
      ).not.toThrow();
    });

    it('given an unknown id > then refuses to start, naming it', () => {
      expect(() =>
        assertLegacyCronDisabledJobs({
          LEGACY_CRON_DISABLED_JOBS: 'daily_points,daily_point',
        }),
      ).toThrow(/LEGACY_CRON_DISABLED_JOBS.*unknown job id.*daily_point\b/);
    });

    it('given the heartbeat id > then refuses to start, pointing at CRON_ENABLED', () => {
      expect(() =>
        assertLegacyCronDisabledJobs({
          LEGACY_CRON_DISABLED_JOBS: 'scheduler_heartbeat',
        }),
      ).toThrow(/scheduler_heartbeat.*CRON_ENABLED=false/);
    });

    it('never echoes an entry that is not id-shaped', () => {
      let message = '';
      try {
        assertLegacyCronDisabledJobs({
          LEGACY_CRON_DISABLED_JOBS: 'sk_live_not/an id',
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('1 entry that is not a job id');
      expect(message).not.toContain('sk_live');
    });
  });

  describe('describeLegacyCronDisabledJobs (boot-line value)', () => {
    it.each([
      [{}, undefined],
      [{ LEGACY_CRON_DISABLED_JOBS: '  ' }, undefined],
      [
        {
          LEGACY_CRON_DISABLED_JOBS: 'purchase_pull, daily_points,daily_points',
        },
        'daily_points,purchase_pull',
      ],
      [
        { LEGACY_CRON_DISABLED_JOBS: 'daily_points,nope' },
        'daily_points(invalid)',
      ],
      [{ LEGACY_CRON_DISABLED_JOBS: 'nope' }, 'none(invalid)'],
    ])('given %j > then %j', (env, expected) => {
      expect(describeLegacyCronDisabledJobs(env)).toBe(expected);
    });
  });
});
