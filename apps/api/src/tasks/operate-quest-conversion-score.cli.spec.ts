import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  ensureQuestScoreRequiredIndexes,
  ensurePrivateReportDirectory,
  hasCompleteAppliedGapScan,
  inspectQuestScoreRequiredIndexes,
  parseQuestScoreCliArgs,
  questScoreApplyArtifactChecksum,
  questScoreTargetFingerprint,
  readQuestScorePrivateReport,
  runQuestScoreOperator,
  writeQuestScorePrivateReport,
  type QuestScoreCliOptions,
  type QuestScoreOperatorDeps,
} from '../../scripts/operate-quest-conversion-score';
import { QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES } from 'src/quest-provisional-score/quest-provisional-score.indexes';
import type { Db } from 'mongodb';
import {
  CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE,
  CURRENT_QUEST_SCORE_SCOPE,
  QUEST_SCORE_POLICY,
  QUEST_SCORE_PRODUCTION_ACK,
  questScoreChecksum,
  type QuestScoreInspection,
  type QuestScoreQuestSnapshot,
  type QuestScoringConfig,
} from './quest-conversion-score-operator';
import { GOGOPASS_QUEST_INCOMPATIBLE } from 'src/customer-billing/gogopass-quest-compatibility';

const TARGET = 'f'.repeat(16);
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const EMPTY_HASH = questScoreChecksum([]);
const GRACE_END_MS = Date.parse(CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at);
function isoAtGrace(offsetMs: number): string {
  return new Date(GRACE_END_MS + offsetMs).toISOString();
}
const NOW = new Date(
  Date.parse(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at) -
    60 * 60 * 1000,
);
const FREEZE_NOW = new Date(GRACE_END_MS + 5 * 60_000);
const BASE_ARGS = [
  '--action=activate',
  `--quest-id=${CURRENT_QUEST_SCORE_SCOPE.quest_id}`,
  `--window-start=${CURRENT_QUEST_SCORE_SCOPE.window_start_at}`,
  `--window-end-exclusive=${CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at}`,
  '--operator-id=operator-1',
  '--reviewed-by=reviewer-2',
  '--review-reference=QUEST-OPS-2026-09',
  '--run-id=quest-score-run-1',
  '--backup-id=railway-backup-2026-09-30',
];

describe('Quest gap-scan freeze evidence', () => {
  it('accepts only an applied, complete, zero-lag scan with no queued work', () => {
    expect(
      hasCompleteAppliedGapScan(
        { status: 'completed', complete: true, pointer_lag: 0 },
        0,
      ),
    ).toBe(true);
    expect(
      hasCompleteAppliedGapScan(
        { status: 'completed', complete: false, pointer_lag: 0 },
        0,
      ),
    ).toBe(false);
    expect(
      hasCompleteAppliedGapScan(
        { status: 'completed', complete: true, pointer_lag: 1 },
        0,
      ),
    ).toBe(false);
    expect(
      hasCompleteAppliedGapScan(
        { status: 'completed', complete: true, pointer_lag: 0 },
        1,
      ),
    ).toBe(false);
  });
});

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
    frozen_at: state === 'frozen' ? FREEZE_NOW.toISOString() : null,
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
      eligible: 0,
      excluded: 0,
      ambiguous: 0,
      quarantined: 0,
      events: 0,
      states: 0,
    },
    classification_hash: questScoreChecksum([]),
    complete: false,
    pointer_lag: 0,
    ...overrides,
  };
}

function freezeInspection(): QuestScoreInspection {
  return inspection({
    complete: true,
    projection_hash: EMPTY_HASH,
    ranked_leaderboard_hash: EMPTY_HASH,
    ranked_rows: [],
    ranked_rows_hash: EMPTY_HASH,
    tie_cohorts: [],
    tie_cohorts_hash: EMPTY_HASH,
    gap_scan_run_id: 'gap-scan-1',
    gap_scan_completed_at: isoAtGrace(4 * 60_000),
    point_refresh_readiness: {
      scan_completed_at: isoAtGrace(4 * 60_000 + 30_000),
      scan_age_ms: 30_000,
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
      ranked_leaderboard_hash: EMPTY_HASH,
      zero_lag: true,
      zero_failed_jobs: true,
      zero_unexplained_quarantine: true,
    },
  });
}

async function withEnvironment(
  overrides: Record<string, string>,
  callback: () => Promise<void>,
) {
  const previous = Object.fromEntries(
    Object.keys(overrides).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, overrides);
  try {
    await callback();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function deps(
  overrides: Partial<QuestScoreOperatorDeps> = {},
): QuestScoreOperatorDeps {
  const writePrivateReport = jest.fn(
    async (_directory: string, _name: string, _data: string) =>
      '/private/report.json',
  );
  return {
    targetFingerprint: TARGET,
    now: NOW,
    loadQuest: jest.fn(async () => quest()),
    inspect: jest.fn(async () => inspection()),
    applyPlan: jest.fn(async () => ({ status: 'completed' })),
    applyRollback: jest.fn(async () => ({
      status: 'completed',
      restored: true,
    })),
    readReport: jest.fn(async () => ''),
    loadCommittedReceipt: jest.fn(async () => null),
    writePrivateReport,
    reservePrivateReport: jest.fn(async (_directory, _name, _recovery) => ({
      path: '/private/report.json',
      commit: async (data: string) => {
        await writePrivateReport('/private', 'report.json', data);
      },
      abort: jest.fn(async () => undefined),
    })),
    stdout: jest.fn(),
    ...overrides,
  };
}

function applyOptions(
  dry: QuestScoreCliOptions,
  plan: Awaited<ReturnType<typeof runQuestScoreOperator>>['plan'],
  overrides: Partial<QuestScoreCliOptions> = {},
): QuestScoreCliOptions {
  return {
    ...dry,
    mode: 'apply',
    reportDir: '/private',
    productionAck: QUEST_SCORE_PRODUCTION_ACK,
    confirmTarget: TARGET,
    confirmPlan: plan.plan_checksum,
    confirmPreimage: plan.preimage_checksum,
    confirmReviewer: dry.reviewedBy,
    ...overrides,
  };
}

function committedReceipt(artifact: {
  run_id: string;
  quest_id: string;
  target_fingerprint: string;
  plan_checksum: string;
  preimage_checksum: string;
  rollback_checksum: string;
  artifact_checksum: string;
  [key: string]: unknown;
}) {
  return {
    status: 'completed',
    ...artifact,
  };
}

describe('Quest conversion-score CLI parser', () => {
  it('defaults to dry-run and rejects conflicting modes', () => {
    expect(parseQuestScoreCliArgs(BASE_ARGS)).toMatchObject({
      mode: 'dry-run',
      action: 'activate',
      canarySize: 5,
      batchSize: 10,
    });
    expect(() =>
      parseQuestScoreCliArgs([...BASE_ARGS, '--dry-run', '--apply']),
    ).toThrow(/either|both/i);
  });

  it('requires the exact operator scope and review identifiers', () => {
    expect(() => parseQuestScoreCliArgs([])).toThrow(/--action/);
    expect(() =>
      parseQuestScoreCliArgs(
        BASE_ARGS.filter((arg) => !arg.startsWith('--quest-id')),
      ),
    ).toThrow(/--quest-id/);
    expect(() =>
      parseQuestScoreCliArgs(
        BASE_ARGS.filter((arg) => !arg.startsWith('--reviewed-by')),
      ),
    ).toThrow(/--reviewed-by/);
  });

  it('requires every apply acknowledgement before any runtime can write', () => {
    expect(() => parseQuestScoreCliArgs([...BASE_ARGS, '--apply'])).toThrow(
      /--confirm-plan|--confirm-preimage|--confirm-target|--report-dir/,
    );

    expect(
      parseQuestScoreCliArgs([
        ...BASE_ARGS,
        '--apply',
        '--report-dir=/private',
        '--confirm-plan=plan',
        '--confirm-preimage=preimage',
        `--confirm-target=${TARGET}`,
        '--confirm-reviewer=reviewer-2',
        `--production-ack=${QUEST_SCORE_PRODUCTION_ACK}`,
      ]),
    ).toMatchObject({ mode: 'apply' });
  });

  it('requires the source apply report for rollback dry-run and apply', () => {
    const rollback = BASE_ARGS.map((arg) =>
      arg === '--action=activate' ? '--action=rollback' : arg,
    );
    expect(() => parseQuestScoreCliArgs(rollback)).toThrow(/--report-file/);
    expect(
      parseQuestScoreCliArgs([
        ...rollback,
        '--report-file=/private/source-apply.json',
      ]),
    ).toMatchObject({ action: 'rollback', mode: 'dry-run' });
  });
});

describe('Quest conversion-score operator orchestration', () => {
  it('performs a counted dry-run with zero apply or report writes by default', async () => {
    const io = deps();
    const options = parseQuestScoreCliArgs(BASE_ARGS);
    const result = await runQuestScoreOperator(options, io);

    expect(result.applied).toBe(false);
    expect(io.applyPlan).not.toHaveBeenCalled();
    expect(io.applyRollback).not.toHaveBeenCalled();
    expect(io.writePrivateReport).not.toHaveBeenCalled();
    const output = (io.stdout as jest.Mock).mock.calls.join('\n');
    expect(output).not.toContain(options.operatorId);
    expect(output).not.toContain(options.reviewedBy);
  });

  it('applies only the exact reviewed dry-run plan and writes a private artifact', async () => {
    const options = parseQuestScoreCliArgs(BASE_ARGS);
    const dryIo = deps();
    const dry = await runQuestScoreOperator(options, dryIo);
    const applyIo = deps();
    const applied = await runQuestScoreOperator(
      applyOptions(options, dry.plan),
      applyIo,
    );

    expect(applied.applied).toBe(true);
    expect(applyIo.applyPlan).toHaveBeenCalledTimes(1);
    expect(applyIo.writePrivateReport).toHaveBeenCalledTimes(1);
    const recoveryData = String(
      (applyIo.reservePrivateReport as jest.Mock).mock.calls[0][2],
    );
    const recoveryArtifact = JSON.parse(recoveryData);
    expect(recoveryArtifact).toMatchObject({
      artifact_version: 1,
      recovery_status:
        'reserved_before_database_apply_outcome_must_match_receipt',
      action: 'activate',
      mode: 'apply',
      applied: true,
      apply_result: { status: 'completed' },
      rollback: dry.plan.rollback,
      expected_window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_window_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    });
    expect(recoveryArtifact.artifact_checksum).toBe(
      questScoreApplyArtifactChecksum(recoveryArtifact),
    );
    const reportData = String(
      (applyIo.writePrivateReport as jest.Mock).mock.calls[0][2],
    );
    expect(reportData).not.toContain(options.operatorId);
    expect(reportData).not.toContain(options.reviewedBy);
    expect(JSON.parse(reportData)).toMatchObject({
      artifact_version: 1,
      action: 'activate',
      mode: 'apply',
      applied: true,
      apply_result: { status: 'completed' },
    });
  });

  it.each(['1', ' TRUE ', 'YeS'])(
    'blocks activation at apply time when GoGoPass is enabled with %s',
    async (flag) => {
      await withEnvironment(
        { REVENUECAT_ENTITLEMENTS_ENABLED: flag },
        async () => {
          const options = parseQuestScoreCliArgs(BASE_ARGS);
          const dry = await runQuestScoreOperator(options, deps());
          const applyIo = deps();

          await expect(
            runQuestScoreOperator(applyOptions(options, dry.plan), applyIo),
          ).rejects.toMatchObject({
            response: expect.objectContaining({
              code: GOGOPASS_QUEST_INCOMPATIBLE,
              reason: 'reward_model',
            }),
          });
          expect(applyIo.reservePrivateReport).not.toHaveBeenCalled();
          expect(applyIo.applyPlan).not.toHaveBeenCalled();
        },
      );
    },
  );

  it.each(['1', ' TRUE ', 'YeS'])(
    'blocks freeze at apply time when GoGoPass is enabled with %s',
    async (flag) => {
      await withEnvironment(
        {
          REVENUECAT_ENTITLEMENTS_ENABLED: flag,
          QUEST_PROVISIONAL_SCORE_MODE: 'live',
          QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'true',
          QUEST_PROVISIONAL_SCORE_QUEST_IDS: CURRENT_QUEST_SCORE_SCOPE.quest_id,
        },
        async () => {
          const options = parseQuestScoreCliArgs([
            ...BASE_ARGS.map((arg) =>
              arg === '--action=activate' ? '--action=freeze' : arg,
            ),
            `--freeze-at=${FREEZE_NOW.toISOString()}`,
            `--confirm-projection-hash=${EMPTY_HASH}`,
            `--confirm-manifest-hash=${EMPTY_HASH}`,
            '--confirm-gap-scan-run-id=gap-scan-1',
          ]);
          const operatorDeps = deps({
            now: FREEZE_NOW,
            loadQuest: jest.fn(async () =>
              quest(scoring('live'), { reward_model: 'task_v2' }),
            ),
            inspect: jest.fn(async () => freezeInspection()),
          });
          const dry = await runQuestScoreOperator(options, operatorDeps);
          const applyIo = deps({
            now: FREEZE_NOW,
            loadQuest: operatorDeps.loadQuest,
            inspect: operatorDeps.inspect,
          });

          await expect(
            runQuestScoreOperator(applyOptions(options, dry.plan), applyIo),
          ).rejects.toMatchObject({
            response: expect.objectContaining({
              code: GOGOPASS_QUEST_INCOMPATIBLE,
              reason: 'provisional_scoring',
            }),
          });
          expect(applyIo.reservePrivateReport).not.toHaveBeenCalled();
          expect(applyIo.applyPlan).not.toHaveBeenCalled();
        },
      );
    },
  );

  it('writes transactional postimage evidence into completed batch artifacts', async () => {
    const options = parseQuestScoreCliArgs(BASE_ARGS);
    const dry = await runQuestScoreOperator(options, deps());
    const postInspection = {
      ...inspection(),
      projection_hash: HASH_A,
      ranked_leaderboard_hash: HASH_B,
      journal_count: 2,
      journal_manifest_hash: HASH_A,
      complete: true,
      pointer_lag: 0,
    };
    const committed = {
      status: 'completed',
      projection_hash: HASH_A,
      ranked_leaderboard_hash: HASH_B,
      journal_count: 2,
      journal_manifest_hash: HASH_A,
    };
    const applyIo = deps({
      applyPlan: jest.fn(async () => ({
        status: 'completed',
        batch_counts: postInspection.counts,
        batch_inspection: postInspection,
        committed_receipt: committed,
      })),
    });

    await runQuestScoreOperator(applyOptions(options, dry.plan), applyIo);
    const report = JSON.parse(
      String((applyIo.writePrivateReport as jest.Mock).mock.calls[0][2]),
    );
    expect(report.inspection).toMatchObject({
      projection_hash: HASH_A,
      ranked_leaderboard_hash: HASH_B,
      journal_count: 2,
      journal_manifest_hash: HASH_A,
      complete: true,
      pointer_lag: 0,
    });
    expect(report).toMatchObject({
      journal_count: 2,
      journal_manifest_hash: HASH_A,
    });
    expect(report.receipt).toEqual(committed);
    expect(report.apply_result).not.toHaveProperty('batch_inspection');
    expect(report.apply_result).not.toHaveProperty('committed_receipt');
  });

  it('stops before apply when plan, target, preimage, reviewer, or ack drifts', async () => {
    const options = parseQuestScoreCliArgs(BASE_ARGS);
    const dry = await runQuestScoreOperator(options, deps());

    for (const override of [
      { confirmPlan: HASH_A },
      { confirmTarget: '0'.repeat(16) },
      { confirmPreimage: HASH_A },
      { confirmReviewer: 'reviewer-3' },
      { productionAck: 'WRONG_ACK' },
    ]) {
      const io = deps();
      await expect(
        runQuestScoreOperator(applyOptions(options, dry.plan, override), io),
      ).rejects.toThrow();
      expect(io.applyPlan).not.toHaveBeenCalled();
      expect(io.applyRollback).not.toHaveBeenCalled();
    }
  });

  it('binds rollback to a completed apply artifact on the same target', async () => {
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
    const artifactIdentity = {
      artifact_version: 1,
      action: 'cutover' as const,
      mode: 'apply' as const,
      run_id: 'source-cutover-run',
      applied: true,
      apply_result: { status: 'completed' },
      target_fingerprint: TARGET,
      quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
      plan_checksum: HASH_A,
      preimage_checksum: HASH_B,
      rollback_checksum: questScoreChecksum({
        quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
        window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
        window_end_exclusive_at:
          CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
        rollback,
      }),
      rollback,
      expected_window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_window_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    };
    const artifact = {
      ...artifactIdentity,
      artifact_checksum: questScoreApplyArtifactChecksum(artifactIdentity),
    };
    const options = parseQuestScoreCliArgs([
      ...BASE_ARGS.map((arg) =>
        arg === '--action=activate' ? '--action=rollback' : arg,
      ),
      '--report-file=/private/source-apply.json',
    ]);
    const io = deps({
      loadQuest: jest.fn(async () => quest(scoring('live'))),
      readReport: jest.fn(async () => JSON.stringify(artifact)),
      loadCommittedReceipt: jest.fn(async () => committedReceipt(artifact)),
    });
    const result = await runQuestScoreOperator(options, io);

    expect(result.plan.expected_scoring?.state).toBe('live');
    expect(result.plan.next_scoring?.state).toBe('shadow');
    expect(result.plan.plan_checksum).not.toBe(artifact.plan_checksum);
    expect(io.applyRollback).not.toHaveBeenCalled();

    await expect(
      runQuestScoreOperator(options, {
        ...io,
        targetFingerprint: '0'.repeat(16),
      }),
    ).rejects.toThrow(/target fingerprint mismatch/i);

    await expect(
      runQuestScoreOperator(options, {
        ...io,
        readReport: jest.fn(async () =>
          JSON.stringify({ ...artifact, run_id: 'tampered-source-run' }),
        ),
      }),
    ).rejects.toThrow(/identity checksum mismatch/i);
  });

  it('binds batch rollback to the committed journal root, including recovery artifacts', async () => {
    const rollback = {
      expected_quest_start_at: CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
      expected_quest_end_exclusive_at:
        CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
      restore_quest_start_at: CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at,
      restore_quest_end_exclusive_at:
        CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at,
      expected_scoring: scoring('shadow'),
      restore_scoring: scoring('shadow'),
    };
    const identity = {
      artifact_version: 1,
      action: 'backfill' as const,
      mode: 'apply' as const,
      run_id: 'source-backfill-recovery-run',
      applied: true,
      apply_result: { status: 'completed' as const },
      target_fingerprint: TARGET,
      quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
      plan_checksum: HASH_A,
      preimage_checksum: HASH_B,
      rollback_checksum: questScoreChecksum({
        quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
        window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
        window_end_exclusive_at:
          CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
        rollback,
      }),
      rollback,
      expected_window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_window_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    };
    const recoveryArtifact = {
      ...identity,
      artifact_checksum: questScoreApplyArtifactChecksum(identity),
      recovery_status:
        'reserved_before_database_apply_outcome_must_match_receipt',
    };
    const receipt = committedReceipt({
      ...recoveryArtifact,
      journal_count: 2,
      journal_manifest_hash: HASH_A,
    });
    const options = parseQuestScoreCliArgs([
      ...BASE_ARGS.map((arg) =>
        arg === '--action=activate' ? '--action=rollback' : arg,
      ),
      '--report-file=/private/source-backfill-recovery.json',
    ]);
    const io = deps({
      loadQuest: jest.fn(async () => quest(scoring('shadow'))),
      readReport: jest.fn(async () => JSON.stringify(recoveryArtifact)),
      loadCommittedReceipt: jest.fn(async () => receipt),
    });

    const result = await runQuestScoreOperator(options, io);
    expect(result.plan.receipt).toMatchObject({
      source_journal_count: 2,
      source_journal_manifest_hash: HASH_A,
    });

    await expect(
      runQuestScoreOperator(options, {
        ...io,
        readReport: jest.fn(async () =>
          JSON.stringify({
            ...recoveryArtifact,
            recovery_status: undefined,
            journal_count: 2,
            journal_manifest_hash: HASH_B,
          }),
        ),
      }),
    ).rejects.toThrow(/journal evidence does not match/i);
  });

  it('rejects a dry-run artifact or a drifted rollback preimage', async () => {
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
    const artifactIdentity = {
      artifact_version: 1,
      action: 'cutover' as const,
      mode: 'dry-run' as const,
      run_id: 'not-applied',
      applied: false,
      target_fingerprint: TARGET,
      quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
      plan_checksum: HASH_A,
      preimage_checksum: HASH_B,
      rollback_checksum: questScoreChecksum({
        quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
        window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
        window_end_exclusive_at:
          CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
        rollback,
      }),
      rollback,
      expected_window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_window_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    };
    const artifact = {
      ...artifactIdentity,
      artifact_checksum: questScoreApplyArtifactChecksum(artifactIdentity),
    };
    const options = parseQuestScoreCliArgs([
      ...BASE_ARGS.map((arg) =>
        arg === '--action=activate' ? '--action=rollback' : arg,
      ),
      '--report-file=/private/source-apply.json',
    ]);
    await expect(
      runQuestScoreOperator(options, {
        ...deps(),
        loadQuest: jest.fn(async () => quest(scoring('live'))),
        readReport: jest.fn(async () => JSON.stringify(artifact)),
      }),
    ).rejects.toThrow(/not a current-Quest apply artifact/i);

    await expect(
      runQuestScoreOperator(options, {
        ...deps(),
        loadQuest: jest.fn(async () => quest(scoring('shadow'))),
        readReport: jest.fn(async () =>
          JSON.stringify({
            ...artifact,
            mode: 'apply',
            applied: true,
            apply_result: { status: 'completed' },
            artifact_checksum: questScoreApplyArtifactChecksum({
              ...artifactIdentity,
              mode: 'apply',
              applied: true,
              apply_result: { status: 'completed' },
            }),
          }),
        ),
        loadCommittedReceipt: jest.fn(async () =>
          committedReceipt({
            ...artifact,
            mode: 'apply',
            applied: true,
            apply_result: { status: 'completed' },
            artifact_checksum: questScoreApplyArtifactChecksum({
              ...artifactIdentity,
              mode: 'apply',
              applied: true,
              apply_result: { status: 'completed' },
            }),
          }),
        ),
      }),
    ).rejects.toThrow(/drifted from rollback preimage/i);
  });
});

describe('Quest conversion-score private reports', () => {
  let temporaryRoot = '';

  afterEach(async () => {
    if (temporaryRoot) {
      await rm(temporaryRoot, { recursive: true, force: true });
      temporaryRoot = '';
    }
  });

  it('rejects relative paths and every path inside the repository', async () => {
    await expect(
      ensurePrivateReportDirectory('relative/report', process.cwd()),
    ).rejects.toThrow(/absolute path/i);
    await expect(
      ensurePrivateReportDirectory(
        resolve(process.cwd(), '.private-quest-reports'),
        process.cwd(),
      ),
    ).rejects.toThrow(/outside the repository/i);
  });

  it('creates exclusive 0700/0600 artifacts outside the repo', async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), 'quest-score-operator-'));
    await chmod(temporaryRoot, 0o700);
    const repositoryRoot = join(temporaryRoot, 'repository');
    const reportDirectory = join(temporaryRoot, 'private');
    await mkdir(repositoryRoot, { mode: 0o700 });

    const ensured = await ensurePrivateReportDirectory(
      reportDirectory,
      repositoryRoot,
    );
    expect((await stat(ensured)).mode & 0o777).toBe(0o700);
    const path = await writeQuestScorePrivateReport(
      reportDirectory,
      'receipt.json',
      '{"safe":true}\n',
      repositoryRoot,
    );
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, 'utf8')).toBe('{"safe":true}\n');
    expect(await readQuestScorePrivateReport(path, repositoryRoot)).toBe(
      '{"safe":true}\n',
    );
    await expect(
      writeQuestScorePrivateReport(
        reportDirectory,
        'receipt.json',
        '{"overwrite":true}\n',
        repositoryRoot,
      ),
    ).rejects.toMatchObject({ code: 'EEXIST' });

    await chmod(path, 0o644);
    await expect(
      readQuestScorePrivateReport(path, repositoryRoot),
    ).rejects.toThrow(/permissions must be 0600/i);
  });

  it('resolves symlinks before accepting an outside report directory', async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), 'quest-score-operator-'));
    const repositoryRoot = join(temporaryRoot, 'repository');
    const insideRepository = join(repositoryRoot, 'reports');
    const outsideSymlink = join(temporaryRoot, 'looks-private');
    await mkdir(insideRepository, { recursive: true, mode: 0o755 });
    await symlink(insideRepository, outsideSymlink);

    await expect(
      ensurePrivateReportDirectory(outsideSymlink, repositoryRoot),
    ).rejects.toThrow(/outside the repository/i);
    expect((await stat(insideRepository)).mode & 0o777).toBe(0o755);
  });

  it('exposes an npm command whose default remains dry-run', async () => {
    const packageJson = JSON.parse(
      await readFile(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(packageJson.scripts['operate:quest-conversion-score']).not.toContain(
      '--apply',
    );
    expect(packageJson.scripts['operate:quest-conversion-score:dry']).toContain(
      '--dry-run',
    );
  });
});

describe('Quest target fingerprint', () => {
  it('is stable across credentials and never contains the URI secret', () => {
    const first = questScoreTargetFingerprint(
      'mongodb://user:secret@db.example.com:27017/gogocash?replicaSet=rs0',
    );
    const second = questScoreTargetFingerprint(
      'mongodb://other:rotated@db.example.com:27017/gogocash?replicaSet=rs0',
    );
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{16}$/);
    expect(first).not.toContain('secret');
  });
});

describe('Quest required-index activation preflight', () => {
  function fakeDb(
    seed: Record<
      string,
      Array<{
        name: string;
        key: Record<string, 1 | -1>;
        unique?: boolean;
        partialFilterExpression?: Record<string, unknown>;
      }>
    > = {},
  ) {
    const indexes = new Map(Object.entries(seed));
    const createIndex = jest.fn(
      async (
        collection: string,
        key: Record<string, 1 | -1>,
        options: {
          name: string;
          unique?: boolean;
          partialFilterExpression?: Record<string, unknown>;
        },
      ) => {
        const existing = indexes.get(collection) ?? [
          { name: '_id_', key: { _id: 1 as const }, unique: true },
        ];
        indexes.set(collection, [
          ...existing,
          {
            name: options.name,
            key,
            unique: options.unique,
            partialFilterExpression: options.partialFilterExpression,
          },
        ]);
        return options.name;
      },
    );
    const db = {
      collection: (name: string) => ({
        indexes: async () => {
          const value = indexes.get(name);
          if (value) return value;
          throw Object.assign(new Error('NamespaceNotFound'), { code: 26 });
        },
        createIndex: (
          key: Record<string, 1 | -1>,
          options: {
            name: string;
            unique?: boolean;
            partialFilterExpression?: Record<string, unknown>;
          },
        ) => createIndex(name, key, options),
      }),
    } as unknown as Db;
    return { db, createIndex };
  }

  it('creates every missing authoritative index, then verifies exact parity', async () => {
    const { db, createIndex } = fakeDb();
    const before = await inspectQuestScoreRequiredIndexes(db);
    expect(before.required_indexes).toBe(
      QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.length,
    );
    expect(before.missing_indexes).toHaveLength(
      QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.length,
    );

    await expect(ensureQuestScoreRequiredIndexes(db)).resolves.toBeUndefined();
    expect(createIndex).toHaveBeenCalledTimes(
      QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.length,
    );
    await expect(inspectQuestScoreRequiredIndexes(db)).resolves.toEqual({
      required_indexes: QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.length,
      missing_indexes: [],
      mismatched_indexes: [],
    });
  });

  it('refuses a same-name index with a drifted key or uniqueness contract', async () => {
    const required = QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES[0];
    const { db, createIndex } = fakeDb({
      [required.collection]: [
        {
          name: required.name,
          key: { wrong_field: 1 },
          unique: required.unique,
        },
      ],
    });

    await expect(ensureQuestScoreRequiredIndexes(db)).rejects.toThrow(
      /index definition mismatch/i,
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('treats reversed compound-key order as an index definition mismatch', async () => {
    const required = QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.find(
      (candidate) => Object.keys(candidate.key).length > 1,
    )!;
    const reversed = Object.fromEntries(
      Object.entries(required.key).reverse(),
    ) as Record<string, 1 | -1>;
    const { db, createIndex } = fakeDb({
      [required.collection]: [
        {
          name: required.name,
          key: reversed,
          unique: required.unique,
        },
      ],
    });

    await expect(ensureQuestScoreRequiredIndexes(db)).rejects.toThrow(
      /index definition mismatch/i,
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('requires exact partial-filter parity for reconciliation-cycle uniqueness', async () => {
    const required = QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.find(
      (candidate) =>
        candidate.name === 'uniq_quest_authoritative_reconciliation_cycle',
    )!;
    const { db, createIndex } = fakeDb({
      [required.collection]: [
        {
          name: required.name,
          key: required.key,
          unique: required.unique,
          partialFilterExpression: { action: 'reconcile' },
        },
      ],
    });

    await expect(ensureQuestScoreRequiredIndexes(db)).rejects.toThrow(
      /index definition mismatch/i,
    );
    expect(createIndex).not.toHaveBeenCalled();
  });
});
