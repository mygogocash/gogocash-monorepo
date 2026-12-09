import {
  bindQuestScoreRollbackPlan,
  buildQuestScoreOperationPlan,
  CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE,
  CURRENT_QUEST_SCORE_SCOPE,
  emptyQuestScoreInspection,
  QUEST_SCORE_POLICY,
  questScoreActorKey,
  questScoreChecksum,
  type QuestScoreAction,
  type QuestScoreInspection,
  type QuestScoreOperatorInput,
  type QuestScoreQuestSnapshot,
  type QuestScoringConfig,
} from './quest-conversion-score-operator';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const OPERATOR_KEY = questScoreActorKey('operator-1');
const REVIEWER_KEY = questScoreActorKey('reviewer-2');
const GRACE_END_MS = Date.parse(CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at);
function atGrace(offsetMs: number): Date {
  return new Date(GRACE_END_MS + offsetMs);
}
function isoAtGrace(offsetMs: number): string {
  return atGrace(offsetMs).toISOString();
}
const NOW = new Date(
  Date.parse(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at) -
    60 * 60 * 1000,
);
const FREEZE_AT = atGrace(5 * 60_000);
const RANKED_ROW_PREIMAGE = {
  rank: 1,
  user_key: HASH_A,
  conversion_points: 100,
  merchant_bonus_points: 0,
  threshold_bonus_points: 0,
  referral_points: 0,
  social_points: 0,
  score: 100,
  source_high_water_hash: HASH_B,
};
const RANKED_ROWS = [
  {
    ...RANKED_ROW_PREIMAGE,
    row_hash: questScoreChecksum(RANKED_ROW_PREIMAGE),
  },
];
const RANKED_ROWS_HASH = questScoreChecksum(RANKED_ROWS);
const TIE_COHORTS: [] = [];
const TIE_COHORTS_HASH = questScoreChecksum(TIE_COHORTS);

function scoring(
  state: QuestScoringConfig['state'] = 'shadow',
): QuestScoringConfig {
  return {
    policy: QUEST_SCORE_POLICY,
    state,
    projection_version: 1,
    window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
    window_end_exclusive_at: CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    arrival_grace_end_at: CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at,
    frozen_at: state === 'frozen' ? FREEZE_AT.toISOString() : null,
  };
}

function quest(
  provisionalScoring: QuestScoringConfig | null = null,
  overrides: Partial<QuestScoreQuestSnapshot> = {},
): QuestScoreQuestSnapshot {
  return {
    _id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
    start_date:
      provisionalScoring?.state === 'live' ||
      provisionalScoring?.state === 'frozen'
        ? CURRENT_QUEST_SCORE_SCOPE.window_start_at
        : CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
    end_date:
      provisionalScoring?.state === 'live' ||
      provisionalScoring?.state === 'frozen'
        ? CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at
        : CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
    status: 'open',
    reward_model: 'legacy_v1',
    reward_status: false,
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: null,
    rewards: [],
    tasks: [],
    provisional_scoring: provisionalScoring,
    ...overrides,
  };
}

function inspection(
  overrides: Partial<QuestScoreInspection> = {},
): QuestScoreInspection {
  return {
    counts: {
      eligible: 100,
      excluded: 20,
      ambiguous: 0,
      quarantined: 0,
      events: 120,
      states: 120,
    },
    classification_hash: HASH_A,
    projection_hash: HASH_B,
    ranked_leaderboard_hash: RANKED_ROWS_HASH,
    ranked_rows: RANKED_ROWS,
    ranked_rows_hash: RANKED_ROWS_HASH,
    tie_cohorts: TIE_COHORTS,
    tie_cohorts_hash: TIE_COHORTS_HASH,
    complete: true,
    pointer_lag: 0,
    gap_scan_run_id: 'gap-scan-1',
    gap_scan_completed_at: isoAtGrace(4 * 60_000),
    point_refresh_readiness: {
      scan_completed_at: NOW,
      scan_age_ms: 0,
      fresh: true,
      idle: true,
      error_free: true,
      caught_up: true,
    },
    reconciliation_readiness: {
      complete_receipts: 2,
      first_completed_at: isoAtGrace(-11 * 60_000),
      second_completed_at: isoAtGrace(-1 * 60_000),
      hashes_match: true,
      ranked_leaderboard_hash: RANKED_ROWS_HASH,
      zero_lag: true,
      zero_failed_jobs: true,
      zero_unexplained_quarantine: true,
    },
    ...overrides,
  };
}

function input(
  action: QuestScoreAction,
  overrides: Partial<QuestScoreOperatorInput> = {},
): QuestScoreOperatorInput {
  return {
    action,
    mode: 'dry-run',
    run_id: `${action}-run-1`,
    quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
    window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
    window_end_exclusive_at: CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    operator_key: OPERATOR_KEY,
    reviewer_key: REVIEWER_KEY,
    review_reference: 'QUEST-OPS-2026-09',
    now: NOW,
    runtime_mode: action === 'activate' ? 'off' : 'live',
    consumer_enabled: action !== 'activate',
    allowlisted_quest_ids:
      action === 'activate' ? [] : [CURRENT_QUEST_SCORE_SCOPE.quest_id],
    canary_size: 5,
    batch_size: 10,
    confirm_projection_hash: HASH_B,
    confirm_manifest_hash: HASH_B,
    confirm_gap_scan_run_id: 'gap-scan-1',
    freeze_at: FREEZE_AT,
    rank_diff_approved: true,
    ...overrides,
  };
}

describe('current Quest conversion-score operation plan', () => {
  it('pins the December 2026 campaign to the full Bangkok calendar month and six-day grace', () => {
    expect(CURRENT_QUEST_SCORE_SCOPE).toEqual({
      quest_id: '4c05737f103f4a8eac5a8b02',
      window_start_at: '2026-11-30T17:00:00.000Z',
      window_end_exclusive_at: '2026-12-31T17:00:00.000Z',
      arrival_grace_end_at: '2027-01-06T17:00:00.000Z',
    });
    expect(CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE).toEqual({
      start_at: '2026-11-30T17:01:00.000Z',
      end_exclusive_at: '2026-12-31T16:59:00.000Z',
    });
  });

  it('hard-scopes every operation to the exact Quest id and UTC window', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(null, { _id: 'b'.repeat(24) }),
        emptyQuestScoreInspection(),
        input('activate'),
      ),
    ).toThrow(/exact current Quest id/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(null, { end_date: '2026-08-01T00:00:00.000Z' }),
        emptyQuestScoreInspection(),
        input('activate'),
      ),
    ).toThrow(/exactly match/i);
  });

  it('activates only the exact shadow-v1 policy and preserves a rollback preimage', () => {
    const plan = buildQuestScoreOperationPlan(
      quest(),
      emptyQuestScoreInspection(),
      input('activate'),
    );

    expect(plan.next_scoring).toEqual(scoring('shadow'));
    expect(plan.expected_scoring).toBeNull();
    expect(plan.next_quest_start_at).toBe(
      CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
    );
    expect(plan.next_quest_end_exclusive_at).toBe(
      CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
    );
    expect(plan.rollback).toEqual({
      expected_quest_start_at: CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
      expected_quest_end_exclusive_at:
        CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
      restore_quest_start_at: CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
      restore_quest_end_exclusive_at:
        CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
      expected_scoring: scoring('shadow'),
      restore_scoring: null,
    });
    expect(plan.plan_checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.preimage_checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.rollback_checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(plan.receipt)).not.toContain('operator-1');
    expect(JSON.stringify(plan.receipt)).not.toContain('reviewer-2');
  });

  it('refuses activation when a cash reward or payout manifest already exists', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(null, {
          rewards: [{ rank: 1, amount: 10_000 }],
        }),
        emptyQuestScoreInspection(),
        input('activate'),
      ),
    ).toThrow(/no configured cash reward\/payout manifest/i);
  });

  it('requires an independent operator, reviewer, and non-sensitive review id', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(),
        emptyQuestScoreInspection(),
        input('activate', { reviewer_key: OPERATOR_KEY }),
      ),
    ).toThrow(/different people/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(),
        emptyQuestScoreInspection(),
        input('activate', { review_reference: 'reviewer@example.com' }),
      ),
    ).toThrow(/non-sensitive ticket/i);
  });

  it('pins the canary at five and every resumable batch at ten or fewer', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring()),
        inspection(),
        input('canary', { canary_size: 4 }),
      ),
    ).toThrow(/exactly 5/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring()),
        inspection(),
        input('resume', { batch_size: 11 }),
      ),
    ).toThrow(/between 1 and 10/i);
  });

  it('fails closed when the stored version, grace, or frozen marker drifts', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest({ ...scoring(), projection_version: 2 }),
        inspection(),
        input('backfill'),
      ),
    ).toThrow(/scope drifted/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest({
          ...scoring(),
          arrival_grace_end_at: '2026-08-03T00:00:00.000Z',
        }),
        inspection(),
        input('backfill'),
      ),
    ).toThrow(/scope drifted/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest({ ...scoring('live'), frozen_at: NOW }),
        inspection(),
        input('backfill'),
      ),
    ).toThrow(/must not carry frozen_at/i);
  });

  it.each([
    ['incomplete', { complete: false }, /incomplete/i],
    [
      'ambiguous',
      { counts: { ...inspection().counts, ambiguous: 1 } },
      /ambiguous or quarantined/i,
    ],
    [
      'quarantined',
      { counts: { ...inspection().counts, quarantined: 1 } },
      /ambiguous or quarantined/i,
    ],
    ['lagging', { pointer_lag: 1 }, /pointer lag/i],
    ['hash mismatch', {}, /projection hash/i],
  ])('refuses a %s shadow cutover', (_label, changes, message) => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring()),
        inspection(changes),
        input('cutover', {
          confirm_projection_hash: _label === 'hash mismatch' ? HASH_A : HASH_B,
        }),
      ),
    ).toThrow(message);
  });

  it('requires rank review, then produces a live-only control transition', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring()),
        inspection(),
        input('cutover', { runtime_mode: 'shadow' }),
      ),
    ).toThrow(/mode=live/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring()),
        inspection({
          point_refresh_readiness: {
            ...inspection().point_refresh_readiness!,
            caught_up: false,
          },
        }),
        input('cutover'),
      ),
    ).toThrow(/point-derived Quest projection recovery/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring()),
        inspection(),
        input('cutover', { rank_diff_approved: false }),
      ),
    ).toThrow(/rank-diff approval/i);

    const plan = buildQuestScoreOperationPlan(
      quest(scoring()),
      inspection(),
      input('cutover'),
    );
    expect(plan.expected_scoring?.state).toBe('shadow');
    expect(plan.next_scoring?.state).toBe('live');
    expect(plan.expected_quest_start_at).toBe(
      CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
    );
    expect(plan.next_quest_start_at).toBe(
      CURRENT_QUEST_SCORE_SCOPE.window_start_at,
    );
    expect(plan.rollback).toMatchObject({
      expected_quest_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_quest_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
      restore_quest_start_at: CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
      restore_quest_end_exclusive_at:
        CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
      expected_scoring: scoring('live'),
      restore_scoring: scoring('shadow'),
    });
  });

  it('freezes only after grace with a matching fresh gap scan and manifest', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection(),
        input('freeze', { now: atGrace(-1) }),
      ),
    ).toThrow(/grace window/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection({
          gap_scan_completed_at: isoAtGrace(6 * 60_000),
        }),
        input('freeze', { now: FREEZE_AT }),
      ),
    ).toThrow(/newer than 10 minutes/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection(),
        input('freeze', {
          now: FREEZE_AT,
          confirm_manifest_hash: HASH_A,
        }),
      ),
    ).toThrow(/manifest hash/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection({
          point_refresh_readiness: {
            ...inspection().point_refresh_readiness!,
            scan_completed_at: isoAtGrace(4 * 60_000 + 30_000),
          },
          reconciliation_readiness: {
            ...inspection().reconciliation_readiness!,
            first_completed_at: isoAtGrace(-9 * 60_000),
            second_completed_at: isoAtGrace(60_000),
          },
        }),
        input('freeze', {
          now: FREEZE_AT,
        }),
      ),
    ).toThrow(/pre-grace reconciliation cycles/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection(),
        input('freeze', {
          now: FREEZE_AT,
        }),
      ),
    ).toThrow(/outside the final freeze boundary/i);
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection({
          point_refresh_readiness: {
            ...inspection().point_refresh_readiness!,
            scan_completed_at: isoAtGrace(6 * 60_000),
          },
        }),
        input('freeze', {
          now: FREEZE_AT,
        }),
      ),
    ).toThrow(/outside the final freeze boundary/i);

    const plan = buildQuestScoreOperationPlan(
      quest(scoring('live')),
      inspection({
        point_refresh_readiness: {
          ...inspection().point_refresh_readiness!,
          scan_completed_at: isoAtGrace(4 * 60_000 + 30_000),
        },
      }),
      input('freeze', { now: FREEZE_AT }),
    );
    expect(plan.next_scoring).toMatchObject({
      state: 'frozen',
      frozen_at: FREEZE_AT.toISOString(),
    });
    expect(
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection({
          point_refresh_readiness: {
            ...inspection().point_refresh_readiness!,
            scan_completed_at: isoAtGrace(4 * 60_000 + 30_000),
          },
        }),
        input('freeze', {
          mode: 'apply',
          now: FREEZE_AT,
        }),
      ).plan_checksum,
    ).toBe(plan.plan_checksum);
  });

  it('makes frozen scoring immutable outside an explicit rollback', () => {
    expect(() =>
      buildQuestScoreOperationPlan(
        quest(scoring('frozen')),
        inspection(),
        input('resume'),
      ),
    ).toThrow(/immutable/i);
  });

  it('binds rollback checksums to the source artifact and current preimage', () => {
    const rollbackPlan = buildQuestScoreOperationPlan(
      quest(scoring('live')),
      inspection(),
      input('rollback'),
    );
    const rollback = {
      expected_quest_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_quest_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
      restore_quest_start_at: CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
      restore_quest_end_exclusive_at:
        CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
      expected_scoring: scoring('live'),
      restore_scoring: scoring('shadow'),
    };
    const source = {
      action: 'cutover' as const,
      run_id: 'source-cutover-run',
      target_fingerprint: 'f'.repeat(16),
      artifact_checksum: 'c'.repeat(64),
      plan_checksum: HASH_A,
      rollback_checksum: questScoreChecksum({
        quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
        window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
        window_end_exclusive_at:
          CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
        rollback,
      }),
      rollback,
    };
    const bound = bindQuestScoreRollbackPlan(rollbackPlan, source);
    const applyBound = bindQuestScoreRollbackPlan(
      buildQuestScoreOperationPlan(
        quest(scoring('live')),
        inspection(),
        input('rollback', { mode: 'apply' }),
      ),
      source,
    );

    expect(bound.expected_scoring?.state).toBe('live');
    expect(bound.next_scoring?.state).toBe('shadow');
    expect(applyBound.plan_checksum).toBe(bound.plan_checksum);
    expect(bound.plan_checksum).not.toBe(rollbackPlan.plan_checksum);
    expect(
      bindQuestScoreRollbackPlan(rollbackPlan, {
        ...source,
        plan_checksum: HASH_B,
      }).plan_checksum,
    ).not.toBe(bound.plan_checksum);
    expect(() =>
      bindQuestScoreRollbackPlan(rollbackPlan, {
        ...source,
        rollback: {
          ...source.rollback,
          // Not the preimage: one minute off from the December preimage start
          // (`2026-11-30T17:01:00.000Z`), so the check still throws.
          restore_quest_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
        },
      }),
    ).toThrow(/cutover transition/i);
    expect(() =>
      bindQuestScoreRollbackPlan(
        buildQuestScoreOperationPlan(
          quest(scoring('shadow')),
          inspection(),
          input('rollback'),
        ),
        source,
      ),
    ).toThrow(/drifted from rollback preimage/i);
  });

  it('never rolls a frozen manifest back to live', () => {
    const rollback = {
      expected_quest_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_quest_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
      restore_quest_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      restore_quest_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
      expected_scoring: scoring('frozen'),
      restore_scoring: scoring('live'),
    };

    expect(() =>
      bindQuestScoreRollbackPlan(
        buildQuestScoreOperationPlan(
          quest(scoring('frozen')),
          inspection(),
          input('rollback'),
        ),
        {
          action: 'freeze',
          run_id: 'source-freeze-run',
          target_fingerprint: 'f'.repeat(16),
          artifact_checksum: 'c'.repeat(64),
          plan_checksum: HASH_A,
          rollback_checksum: questScoreChecksum({
            quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
            window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
            window_end_exclusive_at:
              CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
            rollback,
          }),
          rollback,
        },
      ),
    ).toThrow(/frozen Quest manifest is immutable/i);
  });
});
