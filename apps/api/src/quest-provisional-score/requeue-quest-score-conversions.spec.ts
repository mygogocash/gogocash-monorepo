import { execFileSync } from 'node:child_process';
import { scrubGitEnv } from '../test-support/scrub-git-env';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  GAP_SCAN_LEASE_KEY,
  assertApplyTarget,
  assertConnectedDatabase,
  assessRequeueReadiness,
  bumpFilter,
  conversionWindowFilter,
  exitCodeFor,
  parseRequeueArgs,
  prepareRun,
  redactMongoUri,
  runRequeue,
  type RequeueReport,
  type JobStatusCount,
  type ReadinessInput,
  type RequeueDeps,
  type RequeueOptions,
  type WindowConversion,
} from '../../scripts/requeue-quest-score-conversions';

const OCTOBER_QUEST = 'd4e79b6821fd7176035c69a6';

// October 2026 on tracked_pending_v1: the Bangkok calendar month plus the
// six-day arrival grace, exactly as configure:quest-scoring writes it.
const OCTOBER_START = new Date('2026-09-30T17:00:00.000Z');
const OCTOBER_END = new Date('2026-10-31T17:00:00.000Z');
const OCTOBER_GRACE_END = new Date('2026-11-06T17:00:00.000Z');
const STAGE_THREE_NOW = new Date('2026-10-17T03:00:00.000Z');

function readyInput(overrides: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    quest: {
      provisional_scoring: {
        policy: 'tracked_pending_v1',
        state: 'live',
        projection_version: 1,
        window_start_at: OCTOBER_START,
        window_end_exclusive_at: OCTOBER_END,
        arrival_grace_end_at: OCTOBER_GRACE_END,
      },
    },
    completedJobs: 410,
    questLevelQuarantines: 0,
    gapScan: {
      lastTickAt: new Date(STAGE_THREE_NOW.getTime() - 60_000),
      lastErrorCode: null,
    },
    now: STAGE_THREE_NOW,
    ...overrides,
  };
}

describe('assessRequeueReadiness', () => {
  it('given no quest document > refuses with quest_not_found', () => {
    expect(assessRequeueReadiness(readyInput({ quest: null })).reasons).toEqual(
      ['quest_not_found'],
    );
  });

  it('given October live, jobs flowing and the gap scan fresh > is ready and returns the window from the quest', () => {
    expect(assessRequeueReadiness(readyInput())).toEqual({
      reasons: [],
      window: {
        start: OCTOBER_START,
        endExclusive: OCTOBER_END,
        graceEnd: OCTOBER_GRACE_END,
        projectionVersion: 1,
      },
    });
  });

  it.each([
    ['no provisional_scoring', { provisional_scoring: null }],
    [
      'another policy',
      {
        provisional_scoring: {
          ...readyInput().quest!.provisional_scoring,
          policy: 'legacy_v1',
        },
      },
    ],
  ])(
    'given %s > refuses with quest_not_on_tracked_pending_scoring',
    (_label, quest) => {
      expect(assessRequeueReadiness(readyInput({ quest }))).toEqual({
        reasons: ['quest_not_on_tracked_pending_scoring'],
        window: null,
      });
    },
  );

  it.each([
    // A hand-written $set with the playbook's ISO strings stores strings, which
    // the read gate rejects with `instanceof Date` — the board would stay empty.
    [
      'ISO strings instead of dates',
      { window_start_at: '2026-09-30T17:00:00.000Z' },
    ],
    [
      'a window that ends before it starts',
      { window_end_exclusive_at: OCTOBER_START },
    ],
    [
      'a grace that ends with the window',
      { arrival_grace_end_at: OCTOBER_END },
    ],
    ['projection_version 0', { projection_version: 0 }],
    // The worker's own config check (assertQuestConfig) quarantines every job
    // of the quest on these, so a bump would only turn purchases into
    // permanently lost jobs.
    ['an economics_epoch stored as text', { economics_epoch: '2' }],
    ['an unknown scoring state', { state: 'paused' }],
    ['state frozen with no frozen_at', { state: 'frozen' }],
    ['state live with a frozen_at', { frozen_at: OCTOBER_END }],
  ])('given %s > refuses with invalid_scoring_window', (_label, broken) => {
    const quest = {
      provisional_scoring: {
        ...readyInput().quest!.provisional_scoring,
        ...broken,
      },
    };
    expect(assessRequeueReadiness(readyInput({ quest }))).toEqual({
      reasons: ['invalid_scoring_window'],
      window: null,
    });
  });

  it.each([
    ['shadow', { state: 'shadow' }],
    ['frozen', { state: 'frozen', frozen_at: OCTOBER_END }],
  ])(
    'given scoring state %s > refuses with quest_scoring_not_live but still reports the window',
    (_state, change) => {
      const quest = {
        provisional_scoring: {
          ...readyInput().quest!.provisional_scoring,
          ...change,
        },
      };
      const readiness = assessRequeueReadiness(readyInput({ quest }));
      expect(readiness.reasons).toEqual(['quest_scoring_not_live']);
      expect(readiness.window?.start).toEqual(OCTOBER_START);
    },
  );

  it('given less than an hour before the arrival grace ends > refuses with arrival_grace_closing', () => {
    const now = new Date(OCTOBER_GRACE_END.getTime() - 30 * 60_000);
    expect(
      assessRequeueReadiness(
        readyInput({ now, gapScan: { lastTickAt: now, lastErrorCode: null } }),
      ).reasons,
    ).toEqual(['arrival_grace_closing']);
  });

  it('given no completed score job for the quest yet > refuses with no_completed_score_jobs_yet (stage 1 is not proven)', () => {
    expect(
      assessRequeueReadiness(readyInput({ completedJobs: 0 })).reasons,
    ).toEqual(['no_completed_score_jobs_yet']);
  });

  it('given jobs quarantined for a reason that covers the whole quest > refuses (a bump would only lose more purchases the same way)', () => {
    expect(
      assessRequeueReadiness(readyInput({ questLevelQuarantines: 3 })).reasons,
    ).toEqual(['quest_quarantines_present']);
  });

  it.each([
    ['no gap-scan lease at all', null],
    [
      'a gap-scan tick that last ran 11 minutes ago',
      {
        lastTickAt: new Date(STAGE_THREE_NOW.getTime() - 11 * 60_000),
        lastErrorCode: null,
      },
    ],
  ])('given %s > refuses with gap_scan_not_running', (_label, gapScan) => {
    expect(assessRequeueReadiness(readyInput({ gapScan })).reasons).toEqual([
      'gap_scan_not_running',
    ]);
  });
});

describe('assessRequeueReadiness gap-scan health', () => {
  it('given the last gap-scan tick failed > refuses with gap_scan_failing', () => {
    expect(
      assessRequeueReadiness(
        readyInput({
          gapScan: {
            lastTickAt: new Date(STAGE_THREE_NOW.getTime() - 60_000),
            lastErrorCode: 'conversion_gap_scan_failed',
          },
        }),
      ).reasons,
    ).toEqual(['gap_scan_failing']);
  });
});

describe('parseRequeueArgs', () => {
  it('given only --quest > is a dry run', () => {
    expect(parseRequeueArgs([`--quest=${OCTOBER_QUEST}`]).apply).toBe(false);
  });

  it('given no --quest > refuses, naming the missing flag', () => {
    expect(() => parseRequeueArgs([])).toThrow(/--quest=<24-hex quest id>/);
  });

  it('given --apply > opts into writing', () => {
    expect(
      parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, '--apply']).apply,
    ).toBe(true);
  });

  it('given --dry-run and --apply together > stays a dry run', () => {
    expect(
      parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, '--apply', '--dry-run'])
        .apply,
    ).toBe(false);
  });

  it.each(['0', '501', '2.5', 'many'])(
    'given --batch-size=%s > refuses (the gap scan reads 500 a minute)',
    (value) => {
      expect(() =>
        parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, `--batch-size=${value}`]),
      ).toThrow(/--batch-size must be a whole number from 1 to 500/);
    },
  );

  it('given --batch-size=350 > uses it', () => {
    expect(
      parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, '--batch-size=350'])
        .batchSize,
    ).toBe(350);
  });

  it.each(['119', '-1', 'soon', '3601', '2147484'])(
    'given --pause-seconds=%s > refuses (two gap-scan ticks at least; an hour at most, and timers overflow past ~24 days)',
    (value) => {
      expect(() =>
        parseRequeueArgs([
          `--quest=${OCTOBER_QUEST}`,
          `--pause-seconds=${value}`,
        ]),
      ).toThrow(/--pause-seconds must be a whole number from 120 to 3600/);
    },
  );

  it('given --pause-seconds=300 > uses it', () => {
    expect(
      parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, '--pause-seconds=300'])
        .pauseSeconds,
    ).toBe(300);
  });

  it('given no --pause-seconds > waits 150s, long enough for two gap-scan ticks and the worker', () => {
    expect(parseRequeueArgs([`--quest=${OCTOBER_QUEST}`]).pauseSeconds).toBe(
      150,
    );
  });

  it('given "--batch-size 300" with a space > refuses instead of silently using the default', () => {
    expect(() =>
      parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, '--batch-size', '300']),
    ).toThrow('Unrecognised argument "--batch-size".');
  });

  it('given a misspelt flag > refuses and lists the accepted flags', () => {
    expect(() =>
      parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, '--pause=120']),
    ).toThrow(
      'Unrecognised argument "--pause". Accepted: --quest=<24-hex id>, --dry-run, --apply, --confirm-target=<hosts>/<db>, --batch-size=<n>, --pause-seconds=<n>.',
    );
  });

  it('given --apply=yes > refuses (a switch takes no value)', () => {
    expect(() =>
      parseRequeueArgs([`--quest=${OCTOBER_QUEST}`, '--apply=yes']),
    ).toThrow('Unrecognised argument "--apply".');
  });

  it('given a stray value that is not a flag > refuses without echoing it', () => {
    let message = '';
    try {
      parseRequeueArgs([
        `--quest=${OCTOBER_QUEST}`,
        'mongodb://ops:s3cret@db-1.internal:27017/gogocash',
      ]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^Unrecognised argument "<value hidden>"\./);
    expect(message).not.toContain('s3cret');
  });

  it('given --confirm-target > carries it for the apply check', () => {
    expect(
      parseRequeueArgs([
        `--quest=${OCTOBER_QUEST}`,
        '--confirm-target=db.example.com:27017/gogocash',
      ]).confirmTarget,
    ).toBe('db.example.com:27017/gogocash');
  });
});

describe('conversionWindowFilter', () => {
  it('given the October window > selects purchases from its start up to, not including, its end', () => {
    expect(
      conversionWindowFilter({
        start: OCTOBER_START,
        endExclusive: OCTOBER_END,
      }),
    ).toEqual({
      datetime_conversion: { $gte: OCTOBER_START, $lt: OCTOBER_END },
    });
  });
});

describe('bumpFilter', () => {
  it('given target ids and the run start > matches only those rows not touched since the run began, or never stamped at all', () => {
    const runStartedAt = new Date('2026-10-17T03:00:00.000Z');
    expect(bumpFilter(['a', 'b'], runStartedAt)).toEqual({
      _id: { $in: ['a', 'b'] },
      $or: [
        // A row re-touched by ingest after the run started is already in
        // front of the scanner; bumping it again only adds churn.
        { updatedAt: { $lt: runStartedAt } },
        // `null` also matches a missing field. Such a row would otherwise
        // never be bumped and `targets` would never reach 0.
        { updatedAt: null },
      ],
    });
  });
});

type BumpCall = {
  filter: Record<string, unknown>;
  update: Record<string, unknown>;
};

type FakeWorld = {
  deps: RequeueDeps;
  bumps: BumpCall[];
  sleeps: number[];
  windowFilters: Record<string, unknown>[];
};

/** A plain, scoreable October purchase unless a test says otherwise. */
function conversion(
  id: string,
  extra: Partial<WindowConversion> = {},
): WindowConversion {
  return {
    _id: id,
    conversion_status: 'pending',
    datetime_conversion: new Date('2026-10-05T05:00:00.000Z'),
    user_id: '6a0000000000000000000001',
    sale_amount: 500,
    payout: 25,
    currency: 'THB',
    ...extra,
  };
}

const HEALTHY_JOBS: JobStatusCount[] = [
  { status: 'completed', last_error_code: null, count: 410 },
];

type Ids = readonly unknown[];

function fakeWorld(
  overrides: {
    readiness?: Partial<ReadinessInput>;
    /** One histogram per read; the last one repeats. */
    jobCounts?: JobStatusCount[][];
    conversions?: WindowConversion[];
    jobbed?: string[];
    clock?: () => Date;
    lastCompletedAt?: Date;
    /** Jobs the services created for these ids; default: all of them. */
    jobsFor?: (ids: Ids) => number;
    bumpResult?: (ids: Ids) => { matched: number; modified: number };
  } = {},
): FakeWorld {
  const readiness = readyInput(overrides.readiness);
  const jobReads = [...(overrides.jobCounts ?? [HEALTHY_JOBS])];
  const lastTickAt = readiness.gapScan?.lastTickAt ?? null;
  const bumps: BumpCall[] = [];
  const sleeps: number[] = [];
  const windowFilters: Record<string, unknown>[] = [];
  const deps: RequeueDeps = {
    loadQuest: async () => readiness.quest,
    jobStatusCounts: async () =>
      jobReads.length > 1 ? jobReads.shift()! : jobReads[0],
    jobbedConversionIds: async () => overrides.jobbed ?? [],
    gapScanLease: async () =>
      readiness.gapScan && {
        expires_at: lastTickAt,
        last_completed_at:
          overrides.lastCompletedAt ??
          (lastTickAt && new Date(lastTickAt.getTime() - 2 * 60_000)),
        last_error_code: readiness.gapScan.lastErrorCode,
      },
    jobsForConversions: async (ids) =>
      overrides.jobsFor ? overrides.jobsFor(ids) : ids.length,
    windowConversions: async (filter) => {
      windowFilters.push(filter);
      return overrides.conversions ?? [];
    },
    projectionsWithScore: async () => 37,
    bump: async (filter, update) => {
      bumps.push({ filter, update });
      const ids = (filter._id as { $in: unknown[] }).$in;
      return overrides.bumpResult
        ? overrides.bumpResult(ids)
        : { matched: ids.length, modified: ids.length };
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: overrides.clock ?? (() => readiness.now),
    log: () => undefined,
  };
  return { deps, bumps, sleeps, windowFilters };
}

function options(overrides: Partial<RequeueOptions> = {}): RequeueOptions {
  return {
    questId: OCTOBER_QUEST,
    apply: false,
    batchSize: 200,
    pauseSeconds: 150,
    ...overrides,
  };
}

describe('runRequeue', () => {
  it('given a dry run > counts in-window purchases that have no score job yet and writes nothing', async () => {
    const world = fakeWorld({
      conversions: [conversion('c1'), conversion('c2'), conversion('c3')],
      jobbed: ['c2'],
    });

    const report = await runRequeue(world.deps, options());

    expect(report).toMatchObject({
      mode: 'dry-run',
      ready: true,
      refusals: [],
      purchases_in_window: 3,
      already_queued: 1,
      targets: 2,
    });
    expect(world.windowFilters).toEqual([
      { datetime_conversion: { $gte: OCTOBER_START, $lt: OCTOBER_END } },
    ]);
    expect(world.bumps).toEqual([]);
  });

  it('given rows the scorer can never count > leaves them alone and says why, so September prize records stay untouched', async () => {
    const world = fakeWorld({
      conversions: [
        conversion('scoreable'),
        // September's prize, paid out on 3 Oct, is stored as a conversion row
        // dated the day it was paid.
        conversion('prize', {
          quest_synthetic_reward: true,
          sale_amount: 0,
          payout: 1500,
        }),
        conversion('zero-sale', { sale_amount: 0 }),
        conversion('no-member', { user_id: null }),
        conversion('rejected', { conversion_status: 'rejected' }),
        conversion('flagged', { flagged: true }),
      ],
    });

    const report = await runRequeue(
      world.deps,
      options({ apply: true, batchSize: 500 }),
    );

    expect(report).toMatchObject({
      purchases_in_window: 6,
      already_queued: 0,
      targets: 1,
      skipped_unscorable: {
        synthetic: 1,
        invalid_amount: 1,
        unlinked: 1,
        terminal: 1,
        quarantined: 1,
      },
    });
    expect(world.bumps.map((call) => call.filter._id)).toEqual([
      { $in: ['scoreable'] },
    ]);
  });

  it('given a dry run > breaks the targets down so the team can sanity-check the count', async () => {
    const world = fakeWorld({
      conversions: [
        conversion('c1'),
        conversion('c2', { conversion_status: 'approved' }),
        // The referral-debt watch uses updatedAt as its "stuck" clock for
        // these, so a bump hides them from the 06:00 digest and the admin
        // owed list for three days.
        conversion('c3', { referral_bonus_dispatch_status: 'pending' }),
        // Any referral mark counts as "records written" for the nightly
        // heartbeat, so the next morning's healthy signal proves nothing.
        conversion('c4', {
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_next_attempt_at: new Date(),
        }),
        conversion('c5', { referral_bonus_dispatch_status: 'settled' }),
        // Scored through a live FX quote; a quote failure loses the purchase.
        conversion('c6', { currency: 'USD' }),
        conversion('c7', { currency: ' thb ' }),
      ],
    });

    const report = await runRequeue(world.deps, options());

    expect(report).toMatchObject({
      targets: 7,
      targets_by_status: { pending: 6, approved: 1 },
      targets_referral_watch: 1,
      targets_referral_marked: 3,
      targets_non_thb: 1,
    });
  });

  it('given a dry run > reports the job health and how many members the board already shows', async () => {
    const world = fakeWorld({
      jobCounts: [
        [
          { status: 'completed', last_error_code: null, count: 410 },
          {
            status: 'quarantined',
            last_error_code: 'invalid_quest_score_window',
            count: 2,
          },
        ],
      ],
    });

    const report = await runRequeue(world.deps, options());

    expect(report).toMatchObject({
      ready: false,
      refusals: ['quest_quarantines_present'],
      window: {
        start: OCTOBER_START,
        end_exclusive: OCTOBER_END,
        grace_end: OCTOBER_GRACE_END,
        projection_version: 1,
      },
      jobs: {
        total: 412,
        by_status: { completed: 410, quarantined: 2 },
        quarantined_by_code: { invalid_quest_score_window: 2 },
      },
      members_on_board: 37,
    });
  });

  it.each([
    'quest_not_policy_allowlisted',
    'invalid_quest_score_window',
    'quest_not_found',
    'score_mode_off',
  ])(
    'given a job quarantined as %s > refuses, because that code hits every job of the quest',
    async (code) => {
      const world = fakeWorld({
        jobCounts: [
          [
            ...HEALTHY_JOBS,
            { status: 'quarantined', last_error_code: code, count: 1 },
          ],
        ],
      });

      const report = await runRequeue(world.deps, options());

      expect(report.refusals).toEqual(['quest_quarantines_present']);
    },
  );

  it('given only per-purchase quarantines such as a missing member > stays ready', async () => {
    const world = fakeWorld({
      jobCounts: [
        [
          ...HEALTHY_JOBS,
          {
            status: 'quarantined',
            last_error_code: 'missing_user_attribution',
            count: 4,
          },
        ],
      ],
    });

    const report = await runRequeue(world.deps, options());

    expect(report.ready).toBe(true);
  });

  it('given a gap scan working through a backlog > is ready, and reports how far its checkpoint trails', async () => {
    // A full 500-row tick checkpoints at the 500th row's updatedAt, so the
    // watermark trails while the scanner is busy; liveness comes from the
    // tick itself.
    const world = fakeWorld({
      lastCompletedAt: new Date(STAGE_THREE_NOW.getTime() - 30 * 60_000),
    });

    const report = await runRequeue(world.deps, options());

    expect(report.ready).toBe(true);
    expect(report.gap_scan_lag_seconds).toBe(1800);
  });

  it('given an apply run that is ready > nudges targets in batches, pausing one tick between batches', async () => {
    const world = fakeWorld({
      conversions: ['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => conversion(id)),
    });

    const report = await runRequeue(
      world.deps,
      options({ apply: true, batchSize: 2, pauseSeconds: 90 }),
    );

    expect(world.bumps).toEqual(
      [['c1', 'c2'], ['c3', 'c4'], ['c5']].map((ids) => ({
        filter: bumpFilter(ids, STAGE_THREE_NOW),
        // Stamped by the database at write time, never by this process.
        update: { $currentDate: { updatedAt: true } },
      })),
    );
    // Two pauses between the three batches, and one before the final check.
    expect(world.sleeps).toEqual([90_000, 90_000, 90_000]);
    expect(report.bumped).toEqual({ batches: 3, matched: 5, modified: 5 });
    expect(report).toMatchObject({
      stopped_early: null,
      after_run_check: 'clean',
      quarantines_added_during_run: {},
    });
  });

  it('given an apply run that is not ready > refuses and writes nothing', async () => {
    const world = fakeWorld({
      jobCounts: [[]],
      conversions: [conversion('c1')],
    });

    const report = await runRequeue(world.deps, options({ apply: true }));

    expect(report).toMatchObject({
      ready: false,
      refusals: ['no_completed_score_jobs_yet'],
      targets: 1,
      bumped: null,
    });
    expect(world.bumps).toEqual([]);
  });

  it('given the grace margin is reached mid-run > stops before the next batch and says why', async () => {
    const nearGrace = new Date(OCTOBER_GRACE_END.getTime() - 30 * 60_000);
    const clock = [STAGE_THREE_NOW, STAGE_THREE_NOW, nearGrace];
    const world = fakeWorld({
      conversions: ['c1', 'c2', 'c3', 'c4'].map((id) => conversion(id)),
      clock: () => clock.shift() ?? nearGrace,
    });

    const report = await runRequeue(
      world.deps,
      options({ apply: true, batchSize: 2 }),
    );

    expect(world.bumps).toHaveLength(1);
    expect(report.bumped).toEqual({ batches: 1, matched: 2, modified: 2 });
    expect(report.stopped_early).toBe('arrival_grace_closing');
    expect(report.after_run_check).toBeNull();
  });

  it('given a new quarantine code appears between batches > stops before the next batch, because each one is a lost purchase', async () => {
    const missingMember = (count: number): JobStatusCount => ({
      status: 'quarantined',
      last_error_code: 'missing_user_attribution',
      count,
    });
    const world = fakeWorld({
      jobCounts: [
        [...HEALTHY_JOBS, missingMember(3)],
        // Live traffic keeps adding members with no account; that is normal.
        [{ ...HEALTHY_JOBS[0], count: 412 }, missingMember(4)],
        // The FX quote failed for a USD purchase: it is gone for the month.
        [
          { ...HEALTHY_JOBS[0], count: 413 },
          missingMember(4),
          {
            status: 'quarantined',
            last_error_code: 'unsupported_or_unavailable_fx',
            count: 1,
          },
        ],
      ],
      conversions: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((id) =>
        conversion(id),
      ),
    });

    const report = await runRequeue(
      world.deps,
      options({ apply: true, batchSize: 2 }),
    );

    expect(world.bumps).toHaveLength(2);
    expect(report.bumped).toEqual({ batches: 2, matched: 4, modified: 4 });
    expect(report.stopped_early).toBe('new_quarantines');
    // Routine growth is reported but never stops a run.
    expect(report.quarantines_added_during_run).toEqual({
      missing_user_attribution: 1,
      unsupported_or_unavailable_fx: 1,
    });
  });

  it('given an existing non-routine quarantine code grows between batches > stops too, whatever caused it', async () => {
    const fx = (count: number): JobStatusCount => ({
      status: 'quarantined',
      last_error_code: 'unsupported_or_unavailable_fx',
      count,
    });
    const world = fakeWorld({
      jobCounts: [
        [...HEALTHY_JOBS, fx(2)],
        [...HEALTHY_JOBS, fx(3)],
      ],
      conversions: ['c1', 'c2', 'c3'].map((id) => conversion(id)),
    });

    const report = await runRequeue(
      world.deps,
      options({ apply: true, batchSize: 1 }),
    );

    expect(world.bumps).toHaveLength(1);
    expect(report.stopped_early).toBe('new_quarantines');
    expect(report.quarantines_added_during_run).toEqual({
      unsupported_or_unavailable_fx: 1,
    });
  });

  it('given the last (or only) batch loses purchases > reports it after one more pause, so a clean-looking run is not mistaken for success', async () => {
    const world = fakeWorld({
      jobCounts: [
        HEALTHY_JOBS,
        [
          ...HEALTHY_JOBS,
          {
            status: 'quarantined',
            last_error_code: 'unsupported_or_unavailable_fx',
            count: 2,
          },
        ],
      ],
      conversions: [conversion('c1'), conversion('c2', { currency: 'USD' })],
    });

    const report = await runRequeue(world.deps, options({ apply: true }));

    expect(world.sleeps).toEqual([150_000]);
    expect(report).toMatchObject({
      stopped_early: null,
      after_run_check: 'new_quarantines',
      quarantines_added_during_run: { unsupported_or_unavailable_fx: 2 },
    });
  });

  it('given a bumped batch that never became score jobs > stops before the next batch (the services are not admitting the quest)', async () => {
    const world = fakeWorld({
      conversions: ['c1', 'c2', 'c3'].map((id) => conversion(id)),
      jobsFor: () => 0,
    });

    const report = await runRequeue(
      world.deps,
      options({ apply: true, batchSize: 1 }),
    );

    expect(world.bumps).toHaveLength(1);
    expect(report.stopped_early).toBe('bumped_rows_not_enqueued');
  });

  it('given the last batch never became score jobs > says so in the final check', async () => {
    const world = fakeWorld({
      conversions: [conversion('c1')],
      jobsFor: () => 0,
    });

    const report = await runRequeue(world.deps, options({ apply: true }));

    expect(report).toMatchObject({
      stopped_early: null,
      after_run_check: 'last_batch_not_enqueued',
    });
  });

  it('given a batch whose rows ingest had already touched (nothing modified) > does not expect jobs from it', async () => {
    const world = fakeWorld({
      conversions: ['c1', 'c2'].map((id) => conversion(id)),
      jobsFor: () => 0,
      bumpResult: () => ({ matched: 0, modified: 0 }),
    });

    const report = await runRequeue(
      world.deps,
      options({ apply: true, batchSize: 1 }),
    );

    expect(world.bumps).toHaveLength(2);
    expect(report).toMatchObject({
      stopped_early: null,
      after_run_check: 'clean',
    });
  });

  it('given a dry run > never pauses, never re-reads and has no final check', async () => {
    const world = fakeWorld({ conversions: [conversion('c1')] });

    const report = await runRequeue(world.deps, options());

    expect(world.sleeps).toEqual([]);
    expect(report).toMatchObject({
      after_run_check: null,
      quarantines_added_during_run: null,
    });
  });
});

describe('run gate (what main() does before it connects, and how it exits)', () => {
  const uri =
    'mongodb://ops:s3cret@db-1.internal:27017/gogocash?replicaSet=rs0';
  const quest = `--quest=${OCTOBER_QUEST}`;

  it('given no MONGO_URI > refuses', () => {
    expect(() => prepareRun([quest], {})).toThrow('MONGO_URI is required.');
  });

  it('given only --quest > plans a dry run and names the target it will read, without the password', () => {
    const plan = prepareRun([quest], { MONGO_URI: uri });

    expect(plan.options.apply).toBe(false);
    expect(plan.applyTarget).toBeNull();
    expect(plan.target).toBe('db-1.internal:27017/gogocash');
    expect(plan.confirmTarget).toBe('db-1.internal:27017/gogocash');
    expect(`${plan.target} ${plan.confirmTarget}`).not.toContain('s3cret');
  });

  it('given a URI with no database > the dry run says up front that --apply will refuse', () => {
    expect(
      prepareRun([quest], { MONGO_URI: 'mongodb://db-1.internal:27017' })
        .target,
    ).toBe('db-1.internal:27017/<no database: --apply will refuse>');
  });

  it.each([
    ['no --confirm-target', [quest, '--apply']],
    [
      'a confirmation for another cluster',
      [quest, '--apply', '--confirm-target=staging:27017/gogocash'],
    ],
  ])('given --apply with %s > refuses before connecting', (_label, argv) => {
    expect(() => prepareRun(argv, { MONGO_URI: uri })).toThrow(
      'Apply requires --confirm-target=db-1.internal:27017/gogocash.',
    );
  });

  it('given --apply with the right confirmation > returns the target to check after connecting', () => {
    expect(
      prepareRun(
        [quest, '--apply', '--confirm-target=db-1.internal:27017/gogocash'],
        { MONGO_URI: uri },
      ).applyTarget,
    ).toEqual({ hosts: 'db-1.internal:27017', database: 'gogocash' });
  });

  it('given a malformed URI in a dry run > refuses without echoing it', () => {
    let message = '';
    try {
      prepareRun([quest], { MONGO_URI: 'mongodb://ops:s3cret@' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('MONGO_URI is not a valid MongoDB URI.');
  });

  it('given the connection landed on another database > refuses to write', () => {
    expect(() =>
      assertConnectedDatabase('test', {
        hosts: 'db-1.internal:27017',
        database: 'gogocash',
      }),
    ).toThrow(
      'Connected database does not match the explicit MONGO_URI database.',
    );
    expect(() =>
      assertConnectedDatabase('gogocash', {
        hosts: 'db-1.internal:27017',
        database: 'gogocash',
      }),
    ).not.toThrow();
  });

  it('strips the URI and any credentials from an error before it is printed', () => {
    expect(
      redactMongoUri(
        `Protocol and host list are required in "${uri}"; also mongodb+srv://u:p@x.example.net/db`,
        uri,
      ),
    ).toBe(
      'Protocol and host list are required in "<MONGO_URI>"; also mongodb+srv://<redacted>@x.example.net/db',
    );
  });

  function reportOf(overrides: Partial<RequeueReport>): RequeueReport {
    return {
      mode: 'apply',
      ready: true,
      stopped_early: null,
      after_run_check: 'clean',
      ...overrides,
    } as RequeueReport;
  }

  it.each([
    ['a clean apply', reportOf({}), 0],
    [
      'a dry run that is not ready',
      reportOf({ mode: 'dry-run', ready: false, after_run_check: null }),
      0,
    ],
    [
      'an apply that was refused',
      reportOf({ ready: false, after_run_check: null }),
      1,
    ],
    [
      'an apply that stopped early',
      reportOf({ stopped_early: 'new_quarantines', after_run_check: null }),
      1,
    ],
    [
      'an apply whose last batch lost purchases',
      reportOf({ after_run_check: 'new_quarantines' }),
      1,
    ],
    [
      'an apply whose last batch was never scored',
      reportOf({ after_run_check: 'last_batch_not_enqueued' }),
      1,
    ],
  ])('given %s > exits %s', (_label, report, code) => {
    expect(exitCodeFor(report)).toBe(code);
  });
});

describe('assertApplyTarget', () => {
  const uri =
    'mongodb://ops:s3cret@db-1.internal:27017/gogocash?replicaSet=rs0';

  it('given a confirmation that names the hosts and database > allows the write', () => {
    expect(assertApplyTarget(uri, 'db-1.internal:27017/gogocash')).toEqual({
      hosts: 'db-1.internal:27017',
      database: 'gogocash',
    });
  });

  it.each([undefined, 'gogocash', 'staging-db:27017/gogocash'])(
    'given confirmation %s > refuses, naming the expected target without the password',
    (confirmTarget) => {
      let message = '';
      try {
        assertApplyTarget(uri, confirmTarget);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe(
        'Apply requires --confirm-target=db-1.internal:27017/gogocash.',
      );
      expect(message).not.toContain('s3cret');
    },
  );

  it.each([
    'mongodb://ops:Se/cret@db-1.internal:27017/gogocash',
    'mongodb://ops:Se?cret@db-1.internal:27017/gogocash',
  ])(
    'given a password with an unencoded / or ? (%s) > still names only the hosts',
    (unsafeUri) => {
      let message = '';
      try {
        assertApplyTarget(unsafeUri, undefined);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe(
        'Apply requires --confirm-target=db-1.internal:27017/gogocash.',
      );
    },
  );

  it('given a URI with no database name > refuses rather than fall back to the driver default', () => {
    expect(() =>
      assertApplyTarget(
        'mongodb://db-1.internal:27017',
        'db-1.internal:27017/test',
      ),
    ).toThrow(/explicit database name/);
  });
});

describe('npm wiring', () => {
  const scripts = (
    JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> }
  ).scripts;

  it('exposes a dry-run command and a base command that never applies by itself', () => {
    expect(scripts['requeue:quest-score:dry']).toBe(
      'node -r ./scripts/register-swc-runtime.cjs scripts/requeue-quest-score-conversions.ts --dry-run',
    );
    expect(scripts['requeue:quest-score']).toBe(
      'node -r ./scripts/register-swc-runtime.cjs scripts/requeue-quest-score-conversions.ts',
    );
  });
});

describe('runs inside the deployed production container', () => {
  // Production Mongo is reachable only from inside the running service, whose
  // image is an older build than main. The team copies this one file into it,
  // so the file may import only what that build already ships: mongoose and
  // these schema modules (every field the script reads exists there), plus
  // the scorer's own two pure rule files (identical there, and importing only
  // node:crypto), so the tool picks rows by the very rules that score them. A
  // new import, or a name only main exports, would fail there at load time.
  const PRODUCTION_COMMIT = 'a850035f6';
  const scriptSource = readFileSync(
    resolve(__dirname, '../../scripts/requeue-quest-score-conversions.ts'),
    'utf8',
  );

  function moduleSpecifiers(source: string): string[] {
    const pattern =
      /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|^import\s+)['"]([^'"]+)['"]/gm;
    return [...new Set([...source.matchAll(pattern)].map((m) => m[1]))].sort();
  }

  it('sees every way a module can be loaded, not only `from`', () => {
    expect(
      moduleSpecifiers(
        [
          "import a from 'one';",
          "import 'two';",
          "const b = require('three');",
          'const c = await import("four");',
        ].join('\n'),
      ),
    ).toEqual(['four', 'one', 'three', 'two']);
  });

  it('imports nothing beyond mongoose, the five schema modules and the two scoring-rule modules', () => {
    expect(moduleSpecifiers(scriptSource)).toEqual([
      '../src/point/schemas/quest.schema',
      '../src/quest-provisional-score/quest-economics-snapshot',
      '../src/quest-provisional-score/quest-provisional-score.policy',
      '../src/quest-provisional-score/schemas/quest-provisional-score-job.schema',
      '../src/quest-provisional-score/schemas/quest-provisional-score-lease.schema',
      '../src/quest-provisional-score/schemas/quest-user-score-projection.schema',
      '../src/withdraw/schemas/conversion.schema',
      'mongoose',
    ]);
  });

  /** `import { A, B as C, type D } from '../src/x'` -> ['../src/x', ['A', 'B']]. */
  function namedSourceImports(source: string): [string, string[]][] {
    const pattern = /import\s*\{([^}]*)\}\s*from\s*'(\.\.\/src\/[^']+)'/g;
    return [...source.matchAll(pattern)].map((match) => [
      match[2],
      match[1]
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part && !part.startsWith('type '))
        .map((part) => part.split(/\s+as\s+/)[0]),
    ]);
  }

  function productionFile(path: string): string | null {
    try {
      return execFileSync(
        'git',
        ['show', `${PRODUCTION_COMMIT}:apps/api/${path}`],
        {
          cwd: resolve(__dirname, '../..'),
          encoding: 'utf8',
          stdio: 'pipe',
          env: scrubGitEnv(),
        },
      );
    } catch {
      return null;
    }
  }

  // Needs the production commit in local history; a shallow CI checkout
  // skips it, and the import list above still guards new modules there.
  const productionAvailable = productionFile('package.json') !== null;
  (productionAvailable ? it : it.skip)(
    `uses only names that ${PRODUCTION_COMMIT} already exports`,
    () => {
      const missing: string[] = [];
      for (const [specifier, names] of namedSourceImports(scriptSource)) {
        const path = `${specifier.replace(/^(?:\.\.\/)+/, '')}.ts`;
        const file = productionFile(path) ?? '';
        for (const name of names) {
          const exported = new RegExp(
            `export\\s+(?:declare\\s+)?(?:abstract\\s+)?(?:const|let|function|async\\s+function|class|type|interface|enum)\\s+${name}\\b`,
          );
          if (!exported.test(file)) missing.push(`${name} from ${path}`);
        }
      }
      expect(missing).toEqual([]);
    },
  );

  it('reads every named import it checks', () => {
    expect(
      namedSourceImports(
        "import { A, B as C, type D } from '../src/x';\nimport { E } from 'mongoose';",
      ),
    ).toEqual([['../src/x', ['A', 'B']]]);
  });

  it('watches the same gap-scan lease the coordinator writes', () => {
    const coordinator = readFileSync(
      resolve(__dirname, 'quest-provisional-score.coordinator.ts'),
      'utf8',
    );
    expect(coordinator).toContain(
      `const GAP_SCAN_LEASE_KEY = '${GAP_SCAN_LEASE_KEY}';`,
    );
  });
});
