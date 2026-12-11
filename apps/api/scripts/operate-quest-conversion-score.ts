/**
 * Guarded control plane for the one approved current-Quest provisional-score
 * rollout. This is intentionally NOT an HTTP route or scheduler.
 *
 * Safety properties:
 * - dry-run is the default;
 * - the Quest id and UTC window are hard-scoped;
 * - apply requires target, plan, preimage, backup, production, and independent
 *   reviewer confirmations;
 * - batch scoring is delegated to an explicit runtime adapter and refuses when
 *   that adapter is absent;
 * - Quest activation/cutover/freeze/rollback use exact-window CAS;
 * - receipts contain no credentials, raw conversion payloads, or unhashed
 *   operator/user identities;
 * - full reports may only be written to a private directory outside the repo.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
} from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path';
import { ObjectId, type ClientSession, type Db } from 'mongodb';
import { resolveScriptDataStore } from './pg-script-client';
import { assertGoGoPassQuestCompatible } from 'src/customer-billing/gogopass-quest-compatibility';
import {
  QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES,
  questProvisionalScoreIndexMatches,
} from 'src/quest-provisional-score/quest-provisional-score.indexes';
import {
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
  provisionalScoreQuestIds,
} from 'src/quest-provisional-score/quest-provisional-score.policy';
import {
  QUEST_POINT_GAP_SCAN_LEASE_KEY,
  QUEST_POINT_GAP_SCAN_MAX_AGE_MS,
} from 'src/quest-provisional-score/quest-provisional-score.point-refresh';
import { canonicalQuestScoreProjectionEvidence } from 'src/quest-provisional-score/quest-provisional-score.evidence';
import {
  assertUniqueAuthoritativeReconciliationCycle,
  createQuestScoreOperatorRuntimeContext,
} from 'src/quest-provisional-score/quest-provisional-score.operator-runtime';

import {
  bindQuestScoreRollbackPlan,
  buildQuestScoreOperationPlan,
  CURRENT_QUEST_SCORE_SCOPE,
  emptyQuestScoreInspection,
  QUEST_SCORE_POLICY_VERSION,
  QUEST_SCORE_PRODUCTION_ACK,
  questScoreActorKey,
  questScoreChecksum,
  questScoreOperationalPreimageHash,
  type QuestScoreAction,
  type QuestScoreInspection,
  type QuestScoreOperationPlan,
  type QuestScoreQuestSnapshot,
  type QuestScoringConfig,
} from 'src/tasks/quest-conversion-score-operator';

const BATCH_ACTIONS = new Set<QuestScoreAction>([
  'canary',
  'backfill',
  'resume',
  'gap-scan',
  'reconcile',
]);
const CONTROL_ACTIONS = new Set<QuestScoreAction>([
  'activate',
  'cutover',
  'freeze',
]);

export interface QuestScoreCliOptions {
  action: QuestScoreAction;
  mode: 'dry-run' | 'apply';
  runId: string;
  questId: string;
  windowStartAt: string;
  windowEndExclusiveAt: string;
  operatorId: string;
  reviewedBy: string;
  reviewReference: string;
  canarySize: number;
  batchSize: number;
  reportDir?: string;
  reportFile?: string;
  backupId?: string;
  confirmPlan?: string;
  confirmPreimage?: string;
  confirmTarget?: string;
  confirmReviewer?: string;
  confirmProjectionHash?: string;
  confirmManifestHash?: string;
  confirmGapScanRunId?: string;
  confirmRollback?: string;
  freezeAt?: string;
  productionAck?: string;
  rankDiffApproved: boolean;
}

export interface QuestScoreRuntime {
  inspect(input: {
    action: QuestScoreAction;
    quest: QuestScoreQuestSnapshot;
    runId: string;
    limit: number;
  }): Promise<QuestScoreInspection>;
  inspectRollback?(
    artifact: QuestScoreApplyArtifact,
    runId: string,
  ): Promise<QuestScoreInspection>;
  applyBatch?(
    plan: QuestScoreOperationPlan,
    session: ClientSession,
  ): Promise<QuestScoreInspection>;
  rollbackBatch?(
    artifact: QuestScoreApplyArtifact,
    plan: QuestScoreOperationPlan,
    session: ClientSession,
  ): Promise<QuestScoreInspection>;
}

export interface QuestScoreReportReservation {
  path: string;
  commit(data: string): Promise<void>;
  abort(): Promise<void>;
}

export interface QuestScoreOperatorDeps {
  targetFingerprint: string;
  now?: Date;
  loadQuest(questId: string): Promise<QuestScoreQuestSnapshot | null>;
  inspect(
    action: QuestScoreAction,
    quest: QuestScoreQuestSnapshot,
    options: QuestScoreCliOptions,
    artifact?: QuestScoreApplyArtifact,
  ): Promise<QuestScoreInspection>;
  applyPlan(plan: QuestScoreOperationPlan): Promise<Record<string, unknown>>;
  applyRollback(
    artifact: QuestScoreApplyArtifact,
    plan: QuestScoreOperationPlan,
  ): Promise<Record<string, unknown>>;
  loadCommittedReceipt?(runId: string): Promise<Record<string, unknown> | null>;
  readReport?(path: string): Promise<string>;
  writePrivateReport?(
    directory: string,
    name: string,
    data: string,
  ): Promise<string>;
  reservePrivateReport?(
    directory: string,
    name: string,
    recoveryData: string,
  ): Promise<QuestScoreReportReservation>;
  stdout?: (chunk: string) => void;
}

export interface QuestScoreApplyArtifact {
  artifact_version: 1;
  action: Exclude<QuestScoreAction, 'rollback'>;
  mode: 'apply';
  run_id: string;
  applied: true;
  artifact_checksum: string;
  target_fingerprint: string;
  quest_id: string;
  plan_checksum: string;
  preimage_checksum: string;
  rollback_checksum: string;
  rollback: QuestScoreOperationPlan['rollback'];
  expected_window_start_at: string;
  expected_window_end_exclusive_at: string;
  journal_count?: number;
  journal_manifest_hash?: string;
  recovery_status?: string;
  apply_result: {
    status: 'completed';
    [key: string]: unknown;
  };
}

export interface QuestScoreOperatorResult {
  plan: QuestScoreOperationPlan;
  target_fingerprint: string;
  applied: boolean;
  apply_result?: Record<string, unknown>;
  report_path?: string;
}

function optionValue(argv: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv
    .find((arg) => arg.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
}

function positiveInt(raw: string | undefined, fallback: number, label: string) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value;
}

function required(argv: string[], name: string): string {
  const value = optionValue(argv, name);
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

export function parseQuestScoreCliArgs(argv: string[]): QuestScoreCliOptions {
  const action = required(argv, 'action') as QuestScoreAction;
  if (
    ![
      'activate',
      'canary',
      'backfill',
      'resume',
      'gap-scan',
      'reconcile',
      'cutover',
      'rollback',
      'freeze',
    ].includes(action)
  ) {
    throw new Error(`Unsupported --action=${action}`);
  }
  const apply = argv.includes('--apply');
  const dryRun = argv.includes('--dry-run');
  if (apply && dryRun) {
    throw new Error('Choose either --apply or --dry-run, not both');
  }
  const options: QuestScoreCliOptions = {
    action,
    mode: apply ? 'apply' : 'dry-run',
    runId: optionValue(argv, 'run-id') || randomUUID(),
    questId: required(argv, 'quest-id'),
    windowStartAt: required(argv, 'window-start'),
    windowEndExclusiveAt: required(argv, 'window-end-exclusive'),
    operatorId: required(argv, 'operator-id'),
    reviewedBy: required(argv, 'reviewed-by'),
    reviewReference: required(argv, 'review-reference'),
    canarySize: positiveInt(
      optionValue(argv, 'canary-size'),
      5,
      '--canary-size',
    ),
    batchSize: positiveInt(optionValue(argv, 'batch-size'), 10, '--batch-size'),
    reportDir: optionValue(argv, 'report-dir'),
    reportFile: optionValue(argv, 'report-file'),
    backupId: optionValue(argv, 'backup-id'),
    confirmPlan: optionValue(argv, 'confirm-plan'),
    confirmPreimage: optionValue(argv, 'confirm-preimage'),
    confirmTarget: optionValue(argv, 'confirm-target'),
    confirmReviewer: optionValue(argv, 'confirm-reviewer'),
    confirmProjectionHash: optionValue(argv, 'confirm-projection-hash'),
    confirmManifestHash: optionValue(argv, 'confirm-manifest-hash'),
    confirmGapScanRunId: optionValue(argv, 'confirm-gap-scan-run-id'),
    confirmRollback: optionValue(argv, 'confirm-rollback'),
    freezeAt: optionValue(argv, 'freeze-at'),
    productionAck: optionValue(argv, 'production-ack'),
    rankDiffApproved: argv.includes('--rank-diff-approved'),
  };

  if (options.mode === 'apply') {
    for (const [name, value] of [
      ['--backup-id', options.backupId],
      ['--confirm-plan', options.confirmPlan],
      ['--confirm-preimage', options.confirmPreimage],
      ['--confirm-target', options.confirmTarget],
      ['--confirm-reviewer', options.confirmReviewer],
      ['--report-dir', options.reportDir],
      ['--production-ack', options.productionAck],
    ] as const) {
      if (!value) throw new Error(`--apply requires ${name}`);
    }
    if (options.action === 'rollback') {
      if (!options.reportFile || !options.confirmRollback) {
        throw new Error(
          '--rollback --apply requires --report-file and --confirm-rollback',
        );
      }
    }
    if (options.action === 'cutover') {
      if (!options.rankDiffApproved || !options.confirmProjectionHash) {
        throw new Error(
          '--cutover --apply requires --rank-diff-approved and --confirm-projection-hash',
        );
      }
    }
    if (options.action === 'freeze') {
      if (
        !options.freezeAt ||
        !options.confirmProjectionHash ||
        !options.confirmManifestHash ||
        !options.confirmGapScanRunId
      ) {
        throw new Error(
          '--freeze --apply requires --freeze-at plus projection, manifest, and gap-scan confirmations',
        );
      }
    }
  }
  if (options.action === 'rollback' && !options.reportFile) {
    throw new Error('--rollback requires --report-file');
  }
  if (options.action === 'freeze' && !options.freezeAt) {
    throw new Error('--freeze requires --freeze-at');
  }
  return options;
}

export function questScoreTargetFingerprint(uri: string): string {
  const parsed = /^(mongodb(?:\+srv)?):\/\/([^/?]+)(\/[^?]*)?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!parsed) throw new Error('MONGO_URI is not a valid MongoDB URI');
  const authority = parsed[2];
  const credentialSeparator = authority.lastIndexOf('@');
  const hosts = authority.slice(credentialSeparator + 1).toLowerCase();
  const identity = `${parsed[1].toLowerCase()}://${hosts}${parsed[3] || '/'}`;
  return createHash('sha256').update(identity).digest('hex').slice(0, 16);
}

function assertApplyConfirmations(
  options: QuestScoreCliOptions,
  plan: QuestScoreOperationPlan,
  targetFingerprint: string,
): void {
  if (options.productionAck !== QUEST_SCORE_PRODUCTION_ACK) {
    throw new Error('Production acknowledgement mismatch; no writes attempted');
  }
  if (options.confirmTarget !== targetFingerprint) {
    throw new Error('Target fingerprint mismatch; no writes attempted');
  }
  if (options.confirmPlan !== plan.plan_checksum) {
    throw new Error('Plan checksum mismatch; no writes attempted');
  }
  if (options.confirmPreimage !== plan.preimage_checksum) {
    throw new Error('Preimage checksum mismatch; no writes attempted');
  }
  if (
    !options.confirmReviewer ||
    questScoreActorKey(options.confirmReviewer) !==
      questScoreActorKey(options.reviewedBy)
  ) {
    throw new Error('Independent reviewer confirmation mismatch');
  }
  if (
    questScoreActorKey(options.operatorId) ===
    questScoreActorKey(options.reviewedBy)
  ) {
    throw new Error('Operator and reviewer must be different people');
  }
}

type QuestScoreArtifactIdentity = {
  artifact_version: number;
  action: QuestScoreAction;
  mode: 'dry-run' | 'apply';
  run_id: string;
  applied: boolean;
  target_fingerprint: string;
  quest_id: string;
  plan_checksum: string;
  preimage_checksum: string;
  rollback_checksum: string;
  rollback: QuestScoreOperationPlan['rollback'];
  expected_window_start_at: string;
  expected_window_end_exclusive_at: string;
  apply_result?: Record<string, unknown>;
};

export function questScoreApplyArtifactChecksum(
  artifact: QuestScoreArtifactIdentity,
): string {
  return questScoreChecksum({
    artifact_version: artifact.artifact_version,
    action: artifact.action,
    mode: artifact.mode,
    run_id: artifact.run_id,
    applied: artifact.applied,
    apply_status: artifact.apply_result?.status ?? null,
    target_fingerprint: artifact.target_fingerprint,
    quest_id: artifact.quest_id,
    plan_checksum: artifact.plan_checksum,
    preimage_checksum: artifact.preimage_checksum,
    rollback_checksum: artifact.rollback_checksum,
    rollback: artifact.rollback,
    expected_window_start_at: artifact.expected_window_start_at,
    expected_window_end_exclusive_at: artifact.expected_window_end_exclusive_at,
  });
}

function parseApplyArtifact(value: string): QuestScoreApplyArtifact {
  type UntrustedArtifact = Omit<
    Partial<QuestScoreApplyArtifact>,
    'action' | 'mode' | 'applied' | 'apply_result'
  > & {
    action?: QuestScoreAction;
    mode?: string;
    applied?: boolean;
    apply_result?: { status?: string };
    recovery_status?: string;
  };
  const parsed = JSON.parse(value) as UntrustedArtifact;
  if (
    parsed.artifact_version !== 1 ||
    !parsed.action ||
    parsed.action === 'rollback' ||
    ![
      'activate',
      'canary',
      'backfill',
      'resume',
      'gap-scan',
      'cutover',
      'freeze',
    ].includes(parsed.action) ||
    parsed.mode !== 'apply' ||
    parsed.applied !== true ||
    parsed.apply_result?.status !== 'completed' ||
    !parsed.run_id ||
    parsed.quest_id !== CURRENT_QUEST_SCORE_SCOPE.quest_id ||
    parsed.expected_window_start_at !==
      CURRENT_QUEST_SCORE_SCOPE.window_start_at ||
    parsed.expected_window_end_exclusive_at !==
      CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at ||
    !parsed.target_fingerprint ||
    !/^[a-f0-9]{16}$/.test(parsed.target_fingerprint) ||
    !parsed.artifact_checksum ||
    !/^[a-f0-9]{64}$/.test(parsed.artifact_checksum) ||
    !parsed.plan_checksum ||
    !/^[a-f0-9]{64}$/.test(parsed.plan_checksum) ||
    !parsed.preimage_checksum ||
    !/^[a-f0-9]{64}$/.test(parsed.preimage_checksum) ||
    !parsed.rollback ||
    !parsed.rollback_checksum ||
    !/^[a-f0-9]{64}$/.test(parsed.rollback_checksum)
  ) {
    throw new Error('Rollback report is not a current-Quest apply artifact');
  }
  const expected = questScoreChecksum({
    quest_id: parsed.quest_id,
    window_start_at: parsed.expected_window_start_at,
    window_end_exclusive_at: parsed.expected_window_end_exclusive_at,
    rollback: parsed.rollback,
  });
  if (expected !== parsed.rollback_checksum) {
    throw new Error('Rollback artifact checksum mismatch');
  }
  if (
    questScoreApplyArtifactChecksum(parsed as QuestScoreApplyArtifact) !==
    parsed.artifact_checksum
  ) {
    throw new Error('Apply artifact identity checksum mismatch');
  }
  if (BATCH_ACTIONS.has(parsed.action)) {
    const hasJournalEvidence =
      Number.isSafeInteger(parsed.journal_count) &&
      Number(parsed.journal_count) >= 0 &&
      typeof parsed.journal_manifest_hash === 'string' &&
      /^[a-f0-9]{64}$/.test(parsed.journal_manifest_hash);
    const isRecoveryReservation =
      parsed.recovery_status ===
      'reserved_before_database_apply_outcome_must_match_receipt';
    if (!hasJournalEvidence && !isRecoveryReservation) {
      throw new Error(
        'Batch rollback artifact has no immutable journal evidence',
      );
    }
  }
  return parsed as QuestScoreApplyArtifact;
}

function assertCommittedSourceReceipt(
  artifact: QuestScoreApplyArtifact,
  receipt: Record<string, unknown> | null,
): QuestScoreApplyArtifact {
  if (
    !receipt ||
    receipt.status !== 'completed' ||
    receipt.run_id !== artifact.run_id ||
    receipt.quest_id !== artifact.quest_id ||
    receipt.target_fingerprint !== artifact.target_fingerprint ||
    receipt.plan_checksum !== artifact.plan_checksum ||
    receipt.preimage_checksum !== artifact.preimage_checksum ||
    receipt.rollback_checksum !== artifact.rollback_checksum ||
    receipt.artifact_checksum !== artifact.artifact_checksum
  ) {
    throw new Error(
      'Rollback artifact is not bound to a matching committed source receipt',
    );
  }
  if (BATCH_ACTIONS.has(artifact.action)) {
    const receiptCount = receipt.journal_count;
    const receiptManifestHash = receipt.journal_manifest_hash;
    if (
      !Number.isSafeInteger(receiptCount) ||
      Number(receiptCount) < 0 ||
      typeof receiptManifestHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(receiptManifestHash) ||
      (artifact.journal_count !== undefined &&
        artifact.journal_count !== receiptCount) ||
      (artifact.journal_manifest_hash !== undefined &&
        artifact.journal_manifest_hash !== receiptManifestHash) ||
      ((artifact.journal_count === undefined ||
        artifact.journal_manifest_hash === undefined) &&
        artifact.recovery_status !==
          'reserved_before_database_apply_outcome_must_match_receipt')
    ) {
      throw new Error(
        'Rollback artifact journal evidence does not match its committed receipt',
      );
    }
    return {
      ...artifact,
      journal_count: Number(receiptCount),
      journal_manifest_hash: receiptManifestHash,
    };
  }
  return artifact;
}

function publicSummary(
  result: QuestScoreOperatorResult,
): Record<string, unknown> {
  const inspection =
    (result.apply_result?.batch_inspection as
      QuestScoreInspection | undefined) ?? result.plan.inspection;
  return {
    action: result.plan.action,
    mode: result.plan.mode,
    run_id: result.plan.run_id,
    quest_id: result.plan.quest_id,
    target_fingerprint: result.target_fingerprint,
    plan_checksum: result.plan.plan_checksum,
    preimage_checksum: result.plan.preimage_checksum,
    rollback_checksum: result.plan.rollback_checksum,
    counts: inspection.counts,
    classification_hash: inspection.classification_hash,
    projection_hash: inspection.projection_hash,
    complete: inspection.complete,
    pointer_lag: inspection.pointer_lag,
    applied: result.applied,
    report_written: Boolean(result.report_path),
    report_file: result.report_path ? basename(result.report_path) : undefined,
  };
}

function buildQuestScoreApplyReport(
  plan: QuestScoreOperationPlan,
  targetFingerprint: string,
  applyResult: Record<string, unknown>,
  recoveryStatus?: string,
  inspection: QuestScoreInspection = plan.inspection,
  committedReceipt?: Record<string, unknown>,
): Record<string, unknown> {
  const reportIdentity = {
    artifact_version: 1,
    target_fingerprint: targetFingerprint,
    quest_id: plan.quest_id,
    plan_checksum: plan.plan_checksum,
    preimage_checksum: plan.preimage_checksum,
    rollback_checksum: plan.rollback_checksum,
    rollback: plan.rollback,
    expected_window_start_at: plan.expected_window_start_at,
    expected_window_end_exclusive_at: plan.expected_window_end_exclusive_at,
    action: plan.action,
    mode: 'apply' as const,
    run_id: plan.run_id,
    applied: true,
    apply_result: applyResult,
    ...(inspection.journal_count !== undefined
      ? {
          journal_count: inspection.journal_count,
          journal_manifest_hash: inspection.journal_manifest_hash,
        }
      : {}),
  };
  return {
    ...reportIdentity,
    artifact_checksum: questScoreApplyArtifactChecksum(reportIdentity),
    ...(recoveryStatus ? { recovery_status: recoveryStatus } : {}),
    inspection,
    receipt: committedReceipt ?? {
      ...plan.receipt,
      status: recoveryStatus ? 'recovery_reserved' : 'completed',
    },
  };
}

export async function runQuestScoreOperator(
  options: QuestScoreCliOptions,
  deps: QuestScoreOperatorDeps,
): Promise<QuestScoreOperatorResult> {
  const now = deps.now ?? new Date();
  const quest = await deps.loadQuest(options.questId);
  if (!quest) throw new Error(`Quest ${options.questId} not found`);
  let artifact: QuestScoreApplyArtifact | undefined;
  if (options.action === 'rollback') {
    if (!options.reportFile || !deps.readReport || !deps.loadCommittedReceipt) {
      throw new Error(
        'Rollback requires a private apply report and committed-receipt reader',
      );
    }
    artifact = parseApplyArtifact(await deps.readReport(options.reportFile));
    if (artifact.target_fingerprint !== deps.targetFingerprint) {
      throw new Error('Rollback report target fingerprint mismatch');
    }
    artifact = assertCommittedSourceReceipt(
      artifact,
      await deps.loadCommittedReceipt(artifact.run_id),
    );
  }
  const inspection = await deps.inspect(
    options.action,
    quest,
    options,
    artifact,
  );
  const input = {
    action: options.action,
    mode: options.mode,
    run_id: options.runId,
    quest_id: options.questId,
    window_start_at: options.windowStartAt,
    window_end_exclusive_at: options.windowEndExclusiveAt,
    operator_key: questScoreActorKey(options.operatorId),
    reviewer_key: questScoreActorKey(options.reviewedBy),
    review_reference: options.reviewReference,
    now,
    runtime_mode: provisionalScoreMode(),
    consumer_enabled: provisionalScoreConsumerEnabled(),
    allowlisted_quest_ids: [...provisionalScoreQuestIds()],
    canary_size: options.canarySize,
    batch_size: options.batchSize,
    backup_id: options.backupId,
    confirm_projection_hash: options.confirmProjectionHash,
    confirm_manifest_hash: options.confirmManifestHash,
    confirm_gap_scan_run_id: options.confirmGapScanRunId,
    freeze_at: options.freezeAt ? new Date(options.freezeAt) : undefined,
    rank_diff_approved: options.rankDiffApproved,
  };
  let plan = buildQuestScoreOperationPlan(quest, inspection, input);
  if (options.action === 'rollback') {
    plan = bindQuestScoreRollbackPlan(plan, artifact!);
  }

  if (options.mode === 'apply' && CONTROL_ACTIONS.has(plan.action)) {
    assertGoGoPassQuestCompatible({
      reward_model: quest.reward_model,
      tasks: quest.tasks,
      provisional_scoring: plan.next_scoring,
    });
  }

  const reportName = `${now.toISOString().replaceAll(':', '-')}-${options.action}-${options.runId}.json`;
  let reservation: QuestScoreReportReservation | undefined;
  if (options.mode === 'apply') {
    if (!options.reportDir || !deps.reservePrivateReport) {
      throw new Error(
        'Apply requires a preflighted private rollback artifact reservation',
      );
    }
    reservation = await deps.reservePrivateReport(
      options.reportDir,
      reportName,
      `${JSON.stringify(
        buildQuestScoreApplyReport(
          plan,
          deps.targetFingerprint,
          { status: 'completed' },
          'reserved_before_database_apply_outcome_must_match_receipt',
        ),
        null,
        2,
      )}\n`,
    );
  }

  let applyResult: Record<string, unknown> | undefined;
  if (options.mode === 'apply') {
    try {
      assertApplyConfirmations(options, plan, deps.targetFingerprint);
    } catch (error) {
      await reservation?.abort();
      throw error;
    }
    if (options.action === 'rollback') {
      if (options.confirmRollback !== artifact!.rollback_checksum) {
        await reservation?.abort();
        throw new Error('Rollback checksum confirmation mismatch');
      }
      applyResult = await deps.applyRollback(artifact!, plan);
    } else {
      applyResult = await deps.applyPlan(plan);
    }
  }

  const result: QuestScoreOperatorResult = {
    plan,
    target_fingerprint: deps.targetFingerprint,
    applied: options.mode === 'apply',
    ...(applyResult ? { apply_result: applyResult } : {}),
  };
  if (options.reportDir) {
    if (!deps.writePrivateReport) {
      throw new Error('Private report writer is unavailable');
    }
    const report =
      options.mode === 'apply'
        ? (() => {
            const rawApplyResult = result.apply_result ?? {
              status: 'completed',
            };
            const inspection =
              (rawApplyResult.batch_inspection as
                QuestScoreInspection | undefined) ?? plan.inspection;
            const committedReceipt = rawApplyResult.committed_receipt as
              Record<string, unknown> | undefined;
            const reportApplyResult = Object.fromEntries(
              Object.entries(rawApplyResult).filter(
                ([key]) =>
                  key !== 'batch_inspection' && key !== 'committed_receipt',
              ),
            );
            return buildQuestScoreApplyReport(
              plan,
              deps.targetFingerprint,
              reportApplyResult,
              undefined,
              inspection,
              committedReceipt,
            );
          })()
        : (() => {
            const identity = {
              artifact_version: 1,
              target_fingerprint: deps.targetFingerprint,
              quest_id: plan.quest_id,
              plan_checksum: plan.plan_checksum,
              preimage_checksum: plan.preimage_checksum,
              rollback_checksum: plan.rollback_checksum,
              rollback: plan.rollback,
              expected_window_start_at: plan.expected_window_start_at,
              expected_window_end_exclusive_at:
                plan.expected_window_end_exclusive_at,
              action: plan.action,
              mode: plan.mode,
              run_id: plan.run_id,
              applied: false,
            };
            return {
              ...identity,
              artifact_checksum: questScoreApplyArtifactChecksum(identity),
              inspection: plan.inspection,
              receipt: {
                ...plan.receipt,
                status: 'planned',
              },
            };
          })();
    const reportData = `${JSON.stringify(report, null, 2)}\n`;
    if (reservation) {
      await reservation.commit(reportData);
      result.report_path = reservation.path;
    } else {
      result.report_path = await deps.writePrivateReport(
        options.reportDir,
        reportName,
        reportData,
      );
    }
  }
  (deps.stdout ?? ((chunk) => void process.stdout.write(chunk)))(
    `${JSON.stringify(publicSummary(result), null, 2)}\n`,
  );
  return result;
}

function scoringFilter(
  expected: QuestScoringConfig | null,
): Record<string, unknown> {
  if (!expected) {
    return {
      $or: [
        { provisional_scoring: { $exists: false } },
        { provisional_scoring: null },
      ],
    };
  }
  return {
    'provisional_scoring.policy': expected.policy,
    'provisional_scoring.state': expected.state,
    'provisional_scoring.projection_version': expected.projection_version,
    'provisional_scoring.window_start_at': new Date(expected.window_start_at),
    'provisional_scoring.window_end_exclusive_at': new Date(
      expected.window_end_exclusive_at,
    ),
    'provisional_scoring.arrival_grace_end_at': new Date(
      expected.arrival_grace_end_at,
    ),
    'provisional_scoring.frozen_at':
      expected.frozen_at == null ? null : new Date(expected.frozen_at),
  };
}

function questUpdate(plan: QuestScoreOperationPlan) {
  const dates = {
    start_date: new Date(plan.next_quest_start_at),
    end_date: new Date(plan.next_quest_end_exclusive_at),
  };
  if (!plan.next_scoring) {
    return {
      $set: dates,
      $unset: { provisional_scoring: '' },
    };
  }
  return {
    $set: {
      ...dates,
      provisional_scoring: {
        ...plan.next_scoring,
        window_start_at: new Date(plan.next_scoring.window_start_at),
        window_end_exclusive_at: new Date(
          plan.next_scoring.window_end_exclusive_at,
        ),
        arrival_grace_end_at: new Date(plan.next_scoring.arrival_grace_end_at),
        frozen_at:
          plan.next_scoring.frozen_at == null
            ? null
            : new Date(plan.next_scoring.frozen_at),
      },
    },
  };
}

export async function inspectQuestScoreRequiredIndexes(
  db: Db,
): Promise<NonNullable<QuestScoreInspection['index_readiness']>> {
  const missingIndexes: string[] = [];
  const mismatchedIndexes: string[] = [];
  for (const required of QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES) {
    let indexes: Array<{
      name?: string;
      key?: Record<string, 1 | -1>;
      unique?: boolean;
      sparse?: boolean;
      partialFilterExpression?: Record<string, unknown>;
      collation?: Record<string, unknown>;
    }>;
    try {
      indexes = (await db
        .collection(required.collection)
        .indexes()) as unknown as typeof indexes;
    } catch (error) {
      if ((error as { code?: number })?.code === 26) {
        missingIndexes.push(`${required.collection}.${required.name}`);
        continue;
      }
      throw error;
    }
    const named = indexes.find((index) => index.name === required.name);
    if (!named) {
      missingIndexes.push(`${required.collection}.${required.name}`);
      continue;
    }
    if (!questProvisionalScoreIndexMatches(required, named)) {
      mismatchedIndexes.push(`${required.collection}.${required.name}`);
    }
  }
  return {
    required_indexes: QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.length,
    missing_indexes: missingIndexes.sort(),
    mismatched_indexes: mismatchedIndexes.sort(),
  };
}

export async function ensureQuestScoreRequiredIndexes(db: Db): Promise<void> {
  const before = await inspectQuestScoreRequiredIndexes(db);
  if (before.mismatched_indexes.length > 0) {
    throw new Error(
      `Quest score index definition mismatch (${before.mismatched_indexes.join(', ')}); no Quest change attempted`,
    );
  }
  const missing = new Set(before.missing_indexes);
  for (const required of QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES) {
    const identity = `${required.collection}.${required.name}`;
    if (!missing.has(identity)) continue;
    await db.collection(required.collection).createIndex(required.key, {
      name: required.name,
      unique: required.unique,
      partialFilterExpression: required.partialFilterExpression,
    });
  }
  const after = await inspectQuestScoreRequiredIndexes(db);
  if (after.missing_indexes.length > 0 || after.mismatched_indexes.length > 0) {
    throw new Error('Quest score required-index verification failed');
  }
}

async function writeReceipt(
  db: Db,
  plan: QuestScoreOperationPlan,
  session: ClientSession,
  targetFingerprint: string,
  status: 'completed' | 'failed',
  failureCode?: string,
  appliedInspection: QuestScoreInspection = plan.inspection,
): Promise<Record<string, unknown>> {
  const receipt = {
    _id: plan.run_id,
    ...plan.receipt,
    counts: appliedInspection.counts,
    complete: appliedInspection.complete,
    pointer_lag: appliedInspection.pointer_lag,
    failed_jobs: appliedInspection.failed_jobs ?? 0,
    unexplained_quarantine: appliedInspection.unexplained_quarantine ?? 0,
    classification_hash: appliedInspection.classification_hash,
    projection_hash: appliedInspection.projection_hash,
    ranked_leaderboard_hash: appliedInspection.ranked_leaderboard_hash,
    ranked_rows: appliedInspection.ranked_rows,
    ranked_rows_hash: appliedInspection.ranked_rows_hash,
    tie_cohorts: appliedInspection.tie_cohorts,
    tie_cohorts_hash: appliedInspection.tie_cohorts_hash,
    journal_count: appliedInspection.journal_count,
    journal_manifest_hash: appliedInspection.journal_manifest_hash,
    point_refresh_readiness: appliedInspection.point_refresh_readiness,
    source_manifest_hash: appliedInspection.source_manifest_hash,
    money_boundary_hash: appliedInspection.money_boundary_hash,
    authoritative_reconciliation_completed_at:
      appliedInspection.authoritative_reconciliation_completed_at,
    authoritative_source_high_water: appliedInspection.source_manifest_hash,
    hash_after:
      appliedInspection.projection_hash ??
      appliedInspection.classification_hash,
    status,
    target_fingerprint: targetFingerprint,
    ...(plan.action !== 'rollback'
      ? {
          artifact_checksum: questScoreApplyArtifactChecksum({
            artifact_version: 1,
            action: plan.action,
            mode: 'apply',
            run_id: plan.run_id,
            applied: true,
            target_fingerprint: targetFingerprint,
            quest_id: plan.quest_id,
            plan_checksum: plan.plan_checksum,
            preimage_checksum: plan.preimage_checksum,
            rollback_checksum: plan.rollback_checksum,
            rollback: plan.rollback,
            expected_window_start_at: plan.expected_window_start_at,
            expected_window_end_exclusive_at:
              plan.expected_window_end_exclusive_at,
            apply_result: { status: 'completed' },
          }),
        }
      : {}),
    completed_at: new Date(),
    ...(failureCode ? { failure_code: failureCode } : {}),
  };
  if (plan.action === 'reconcile' && status === 'completed') {
    const authoritativeCycle =
      appliedInspection.authoritative_reconciliation_completed_at;
    const cycleAt =
      authoritativeCycle instanceof Date
        ? authoritativeCycle
        : new Date(String(authoritativeCycle ?? ''));
    if (Number.isNaN(cycleAt.getTime())) {
      throw new Error(
        'Authoritative reconciliation receipt has no valid cycle timestamp',
      );
    }
    assertUniqueAuthoritativeReconciliationCycle(
      await db.collection('quest_conversion_score_operations').findOne(
        {
          action: 'reconcile',
          status: 'completed',
          authoritative_reconciliation_completed_at: cycleAt,
        },
        { session },
      ),
    );
  }
  await db
    .collection<Record<string, unknown> & { _id: string }>(
      'quest_conversion_score_operations',
    )
    .insertOne(receipt, { session });
  return receipt;
}

async function applyQuestCas(
  db: Db,
  plan: QuestScoreOperationPlan,
  session: ClientSession,
): Promise<void> {
  const operational = (await db.collection('quests').findOne(
    { _id: new ObjectId(plan.quest_id) },
    {
      session,
      projection: {
        status: 1,
        reward_model: 1,
        reward_status: 1,
        reward_distribution_mode: 1,
        reward_distribution_delay_days: 1,
        reward_distribution_scheduled_at: 1,
        rewards: 1,
        tasks: 1,
        task_v2_state_frozen_at: 1,
        legacy_payout_reconciliation_status: 1,
        legacy_payout_config_checksum: 1,
        legacy_payout_resolution_started_at: 1,
        legacy_special_point_completed_at: 1,
        legacy_rank_payout_completed_at: 1,
      },
    },
  )) as QuestScoreQuestSnapshot | null;
  if (
    !operational ||
    questScoreOperationalPreimageHash(operational) !==
      plan.operational_preimage_hash
  ) {
    throw new Error(
      'Quest reward/payout operational preimage drifted; no CAS attempted',
    );
  }
  const changed =
    questScoreChecksum({
      start_date: plan.expected_quest_start_at,
      end_date: plan.expected_quest_end_exclusive_at,
      scoring: plan.expected_scoring,
    }) !==
    questScoreChecksum({
      start_date: plan.next_quest_start_at,
      end_date: plan.next_quest_end_exclusive_at,
      scoring: plan.next_scoring,
    });
  if (!changed) return;
  const result = await db.collection('quests').updateOne(
    {
      _id: new ObjectId(plan.quest_id),
      start_date: new Date(plan.expected_quest_start_at),
      end_date: new Date(plan.expected_quest_end_exclusive_at),
      ...scoringFilter(plan.expected_scoring),
    },
    questUpdate(plan),
    { session },
  );
  if (result.modifiedCount !== 1) {
    throw new Error('Quest scoring CAS lost; no receipt was committed');
  }
}

export function hasCompleteAppliedGapScan(
  receipt: Record<string, unknown> | null,
  pendingJobCount: number,
): boolean {
  return (
    receipt?.status === 'completed' &&
    receipt.complete === true &&
    Number(receipt.pointer_lag) === 0 &&
    pendingJobCount === 0
  );
}

async function projectionInspection(db: Db): Promise<QuestScoreInspection> {
  const questId = new ObjectId(CURRENT_QUEST_SCORE_SCOPE.quest_id);
  const [
    eventCount,
    stateCount,
    activeStateCount,
    quarantinedCount,
    ambiguousCount,
    pendingJobCount,
    latestCompletedJob,
    latestGapScan,
    reconciliationReceipts,
    reconciliationLease,
    pointRefreshLease,
    failedJobCount,
  ] = await Promise.all([
    db.collection('quest_conversion_score_events').countDocuments({
      quest_id: questId,
      projection_version: QUEST_SCORE_POLICY_VERSION,
    }),
    db.collection('quest_conversion_score_states').countDocuments({
      quest_id: questId,
      projection_version: QUEST_SCORE_POLICY_VERSION,
    }),
    db.collection('quest_conversion_score_states').countDocuments({
      quest_id: questId,
      projection_version: QUEST_SCORE_POLICY_VERSION,
      score_active: true,
    }),
    db.collection('quest_provisional_score_jobs').countDocuments({
      quest_id: questId,
      status: 'quarantined',
    }),
    db.collection('quest_provisional_score_jobs').countDocuments({
      quest_id: questId,
      status: 'quarantined',
      last_error_code: /^ambiguous_/,
    }),
    db.collection('quest_provisional_score_jobs').countDocuments({
      quest_id: questId,
      status: { $in: ['pending', 'leased', 'retryable'] },
    }),
    db
      .collection('quest_provisional_score_jobs')
      .findOne(
        { quest_id: questId, status: 'completed' },
        { sort: { completed_at: -1 }, projection: { completed_at: 1, _id: 1 } },
      ),
    db.collection('quest_conversion_score_operations').findOne(
      {
        quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
        projection_version: QUEST_SCORE_POLICY_VERSION,
        mode: 'gap_scan',
      },
      { sort: { completed_at: -1 } },
    ),
    db
      .collection('quest_conversion_score_operations')
      .find({
        quest_id: CURRENT_QUEST_SCORE_SCOPE.quest_id,
        projection_version: QUEST_SCORE_POLICY_VERSION,
        action: 'reconcile',
        mode: 'authoritative_reconciliation',
        status: 'completed',
      })
      .sort({ completed_at: -1 })
      .limit(2)
      .toArray(),
    db.collection('quest_provisional_score_leases').findOne({
      lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
    }),
    db.collection('quest_provisional_score_leases').findOne({
      lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY,
    }),
    db.collection('quest_provisional_score_jobs').countDocuments({
      quest_id: questId,
      status: 'retryable',
    }),
  ]);
  const rows = await db
    .collection('quest_user_score_projections')
    .aggregate<Record<string, unknown>>([
      {
        $match: {
          quest_id: questId,
          projection_version: QUEST_SCORE_POLICY_VERSION,
          score: { $gt: 0 },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: '_operator_user',
        },
      },
      { $match: { '_operator_user.0': { $exists: true } } },
      { $sort: { score: -1, user_id: 1 } },
      {
        $project: {
          _id: 0,
          _operator_user: 0,
        },
      },
    ])
    .toArray();
  const classificationSummary = await db
    .collection('quest_conversion_score_states')
    .aggregate<{ _id: string; count: number }>([
      {
        $match: {
          quest_id: questId,
          projection_version: QUEST_SCORE_POLICY_VERSION,
        },
      },
      { $group: { _id: '$classification', count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  const projectionEvidence = canonicalQuestScoreProjectionEvidence(
    rows.map((row) => ({
      user_id: row.user_id,
      conversion_points: Number(row.conversion_points ?? 0),
      merchant_bonus_points: Number(row.merchant_bonus_points ?? 0),
      threshold_bonus_points: Number(row.threshold_bonus_points ?? 0),
      referral_points: Number(row.referral_points ?? 0),
      social_points: Number(row.social_points ?? 0),
      score: Number(row.score ?? 0),
      source_high_water: String(row.source_high_water ?? ''),
    })),
  );
  const pointerLag = Number(pendingJobCount);
  const fallbackClassificationHash = questScoreChecksum({
    classifications: classificationSummary,
    quarantined: quarantinedCount,
    ambiguous: ambiguousCount,
    pending: pendingJobCount,
  });
  const orderedReconciliations = [...reconciliationReceipts].reverse();
  const [firstReconciliation, secondReconciliation] = orderedReconciliations;
  const firstCycle =
    firstReconciliation?.authoritative_reconciliation_completed_at
      ? new Date(
          firstReconciliation.authoritative_reconciliation_completed_at as Date,
        )
      : null;
  const secondCycle =
    secondReconciliation?.authoritative_reconciliation_completed_at
      ? new Date(
          secondReconciliation.authoritative_reconciliation_completed_at as Date,
        )
      : null;
  const secondReceiptAt = secondReconciliation?.completed_at
    ? new Date(secondReconciliation.completed_at as Date)
    : null;
  const cyclesAreDistinct =
    firstCycle &&
    secondCycle &&
    secondCycle.getTime() - firstCycle.getTime() >= 10 * 60_000;
  const graceEnd = new Date(CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at);
  const preGraceCyclesAreValid =
    firstCycle &&
    secondCycle &&
    firstCycle < graceEnd &&
    secondCycle < graceEnd &&
    graceEnd.getTime() - secondCycle.getTime() <= 10 * 60_000;
  const leaseIsComplete =
    !reconciliationLease?.reconciliation_cursor_id &&
    !reconciliationLease?.reconciliation_high_water_id &&
    !reconciliationLease?.last_error_code;
  const reconciliationHashesMatch =
    Boolean(firstReconciliation && secondReconciliation) &&
    firstReconciliation?.ranked_leaderboard_hash ===
      secondReconciliation?.ranked_leaderboard_hash &&
    firstReconciliation?.authoritative_source_high_water ===
      secondReconciliation?.authoritative_source_high_water;
  const reconciliationReceiptsValid =
    Boolean(cyclesAreDistinct) &&
    Boolean(preGraceCyclesAreValid) &&
    Boolean(secondReceiptAt && secondCycle && secondReceiptAt >= secondCycle) &&
    Boolean(
      secondReceiptAt &&
      Date.now() - secondReceiptAt.getTime() <= 10 * 60_000 &&
      Date.now() >= secondReceiptAt.getTime(),
    ) &&
    leaseIsComplete;
  const readinessObservedAt = new Date();
  const pointScanCompletedAt = pointRefreshLease?.point_scan_completed_at
    ? new Date(pointRefreshLease.point_scan_completed_at as Date)
    : null;
  const pointScanAgeMs =
    pointScanCompletedAt &&
    !Number.isNaN(pointScanCompletedAt.getTime()) &&
    pointScanCompletedAt <= readinessObservedAt
      ? readinessObservedAt.getTime() - pointScanCompletedAt.getTime()
      : Number.MAX_SAFE_INTEGER;
  const pointLeaseExpiresAt = pointRefreshLease?.expires_at
    ? new Date(pointRefreshLease.expires_at as Date)
    : null;
  const pointRefreshReadiness = {
    ...(pointScanCompletedAt && !Number.isNaN(pointScanCompletedAt.getTime())
      ? { scan_completed_at: pointScanCompletedAt }
      : {}),
    scan_age_ms: pointScanAgeMs,
    fresh: pointScanAgeMs <= QUEST_POINT_GAP_SCAN_MAX_AGE_MS,
    idle:
      !pointLeaseExpiresAt ||
      Number.isNaN(pointLeaseExpiresAt.getTime()) ||
      pointLeaseExpiresAt <= readinessObservedAt,
    error_free: !pointRefreshLease?.last_error_code,
    caught_up: !pointRefreshLease?.last_completed_id,
  };
  return {
    counts: {
      eligible: activeStateCount,
      excluded: stateCount - activeStateCount,
      ambiguous: ambiguousCount,
      quarantined: quarantinedCount,
      events: eventCount,
      states: stateCount,
    },
    classification_hash: String(
      latestGapScan?.classification_hash ?? fallbackClassificationHash,
    ),
    projection_hash: projectionEvidence.projectionHash,
    complete: hasCompleteAppliedGapScan(
      (latestGapScan as Record<string, unknown> | null) ?? null,
      Number(pendingJobCount),
    ),
    pointer_lag:
      Number.isSafeInteger(pointerLag) && pointerLag >= 0
        ? pointerLag
        : Number.MAX_SAFE_INTEGER,
    gap_scan_run_id: latestGapScan?.run_id,
    gap_scan_completed_at: latestGapScan?.completed_at,
    projected_through: latestCompletedJob?.completed_at,
    failed_jobs: Number(failedJobCount),
    unexplained_quarantine: Number(quarantinedCount),
    point_refresh_readiness: pointRefreshReadiness,
    ranked_leaderboard_hash: projectionEvidence.rankedLeaderboardHash,
    ranked_rows: projectionEvidence.rankedRows,
    ranked_rows_hash: projectionEvidence.rankedRowsHash,
    tie_cohorts: projectionEvidence.tieCohorts,
    tie_cohorts_hash: projectionEvidence.tieCohortsHash,
    reconciliation_readiness: {
      complete_receipts: reconciliationReceiptsValid ? 2 : 0,
      first_completed_at: firstCycle ?? undefined,
      second_completed_at: secondCycle ?? undefined,
      hashes_match: reconciliationHashesMatch,
      ranked_leaderboard_hash: secondReconciliation?.ranked_leaderboard_hash,
      zero_lag:
        reconciliationReceipts.every(
          (receipt) =>
            receipt.complete === true && Number(receipt.pointer_lag) === 0,
        ) && leaseIsComplete,
      zero_failed_jobs:
        Number(failedJobCount) === 0 &&
        reconciliationReceipts.every(
          (receipt) => Number(receipt.failed_jobs) === 0,
        ),
      zero_unexplained_quarantine:
        Number(quarantinedCount) === 0 &&
        reconciliationReceipts.every(
          (receipt) => Number(receipt.unexplained_quarantine) === 0,
        ),
    },
  };
}

export async function ensurePrivateReportDirectory(
  requested: string,
  repositoryRoot: string,
): Promise<string> {
  if (!isAbsolute(requested)) {
    throw new Error('--report-dir must be an absolute path');
  }
  const directory = resolve(requested);
  const root = await realpath(repositoryRoot);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const canonicalDirectory = await realpath(directory);
  const relation = relative(root, canonicalDirectory);
  if (
    relation === '' ||
    (!relation.startsWith(`..${sep}`) && relation !== '..')
  ) {
    throw new Error('Private reports must be stored outside the repository');
  }
  if (!(await stat(canonicalDirectory)).isDirectory()) {
    throw new Error('Private report destination must be a directory');
  }
  await chmod(canonicalDirectory, 0o700);
  const mode = (await stat(canonicalDirectory)).mode & 0o777;
  if (mode !== 0o700) {
    throw new Error('Private report directory permissions must be 0700');
  }
  return canonicalDirectory;
}

export async function readQuestScorePrivateReport(
  requested: string,
  repositoryRoot: string,
): Promise<string> {
  if (!isAbsolute(requested)) {
    throw new Error('--report-file must be an absolute path');
  }
  const [root, path] = await Promise.all([
    realpath(repositoryRoot),
    realpath(resolve(requested)),
  ]);
  const relation = relative(root, path);
  if (
    relation === '' ||
    (!relation.startsWith(`..${sep}`) && relation !== '..')
  ) {
    throw new Error('Rollback reports must be stored outside the repository');
  }
  const [fileInfo, directoryInfo] = await Promise.all([
    stat(path),
    stat(dirname(path)),
  ]);
  if (
    !fileInfo.isFile() ||
    fileInfo.size < 2 ||
    fileInfo.size > 2 * 1024 * 1024
  ) {
    throw new Error('Rollback report must be a bounded regular file');
  }
  if ((fileInfo.mode & 0o777) !== 0o600) {
    throw new Error('Rollback report permissions must be 0600');
  }
  if (!directoryInfo.isDirectory() || (directoryInfo.mode & 0o777) !== 0o700) {
    throw new Error('Rollback report directory permissions must be 0700');
  }
  return readFile(path, 'utf8');
}

export async function writeQuestScorePrivateReport(
  directory: string,
  name: string,
  data: string,
  repositoryRoot: string,
): Promise<string> {
  const privateDirectory = await ensurePrivateReportDirectory(
    directory,
    repositoryRoot,
  );
  const path = resolve(privateDirectory, name);
  if (relative(privateDirectory, path).startsWith('..')) {
    throw new Error('Invalid private report filename');
  }
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(data, { encoding: 'utf8' });
  } finally {
    await file.close();
  }
  await chmod(path, 0o600);
  return path;
}

export async function reserveQuestScorePrivateReport(
  directory: string,
  name: string,
  recoveryData: string,
  repositoryRoot: string,
): Promise<QuestScoreReportReservation> {
  const privateDirectory = await ensurePrivateReportDirectory(
    directory,
    repositoryRoot,
  );
  const path = resolve(privateDirectory, name);
  const stagingPath = `${path}.final-${randomUUID()}`;
  if (
    relative(privateDirectory, path).startsWith('..') ||
    relative(privateDirectory, stagingPath).startsWith('..')
  ) {
    throw new Error('Invalid private report filename');
  }
  const reservation = await open(path, 'wx', 0o600);
  try {
    await reservation.writeFile(recoveryData, 'utf8');
    await reservation.sync();
  } finally {
    await reservation.close();
  }
  await chmod(path, 0o600);
  return {
    path,
    commit: async (data) => {
      const staged = await open(stagingPath, 'wx', 0o600);
      try {
        await staged.writeFile(data, 'utf8');
        await staged.sync();
      } finally {
        await staged.close();
      }
      await chmod(stagingPath, 0o600);
      await rename(stagingPath, path);
    },
    abort: async () => {
      await Promise.all([
        unlink(path).catch(() => undefined),
        unlink(stagingPath).catch(() => undefined),
      ]);
    },
  };
}

export function assertQuestScoreOperatorDataStore(
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  if (resolveScriptDataStore(env) === 'postgres') {
    throw new Error(
      'DATA_STORE=postgres is not supported yet for operate-quest-conversion-score — QuestProvisionalScoreOperatorPort and quest_conversion_score_operations table (pending Wave 3E) are not available on Postgres. Failing closed.',
    );
  }
}

async function main() {
  assertQuestScoreOperatorDataStore(process.env);
  const options = parseQuestScoreCliArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) throw new Error('MONGO_URI is required');
  const context = await createQuestScoreOperatorRuntimeContext(uri);
  try {
    const db = context.db;
    const runtime: QuestScoreRuntime = context.runtime;
    const repositoryRoot = resolve(__dirname, '../../..');
    const deps: QuestScoreOperatorDeps = {
      targetFingerprint: questScoreTargetFingerprint(uri),
      loadQuest: async (questId) =>
        (await db.collection('quests').findOne(
          { _id: new ObjectId(questId) },
          {
            projection: {
              _id: 1,
              start_date: 1,
              end_date: 1,
              status: 1,
              reward_model: 1,
              reward_status: 1,
              reward_distribution_mode: 1,
              reward_distribution_delay_days: 1,
              reward_distribution_scheduled_at: 1,
              rewards: 1,
              tasks: 1,
              task_v2_state_frozen_at: 1,
              legacy_payout_reconciliation_status: 1,
              legacy_payout_config_checksum: 1,
              legacy_payout_resolution_started_at: 1,
              legacy_special_point_completed_at: 1,
              legacy_rank_payout_completed_at: 1,
              provisional_scoring: 1,
            },
          },
        )) as QuestScoreQuestSnapshot | null,
      inspect: async (action, quest, _operatorOptions, artifact) => {
        if (action === 'activate') {
          return {
            ...emptyQuestScoreInspection(),
            index_readiness: await inspectQuestScoreRequiredIndexes(db),
          };
        }
        if (BATCH_ACTIONS.has(action)) {
          return runtime.inspect({
            action,
            quest,
            runId: options.runId,
            limit: action === 'canary' ? options.canarySize : options.batchSize,
          });
        }
        if (action === 'rollback' && artifact) {
          if (BATCH_ACTIONS.has(artifact.action)) {
            if (!runtime.inspectRollback) {
              throw new Error(
                'Quest score runtime has no rollback inspection adapter',
              );
            }
            return runtime.inspectRollback(artifact, options.runId);
          }
        }
        return projectionInspection(db);
      },
      applyPlan: async (plan) => {
        if (BATCH_ACTIONS.has(plan.action) && !runtime.applyBatch) {
          throw new Error(
            'Quest score runtime has no atomic applyBatch; no writes attempted',
          );
        }
        if (plan.action === 'activate') {
          await ensureQuestScoreRequiredIndexes(db);
        }
        const session = await context.startSession();
        try {
          let batch: QuestScoreInspection | undefined;
          let committedReceipt: Record<string, unknown> | undefined;
          await session.withTransaction(async () => {
            if (BATCH_ACTIONS.has(plan.action)) {
              batch = await runtime.applyBatch!(plan, session);
              if (
                batch.classification_hash !==
                plan.inspection.classification_hash
              ) {
                throw new Error(
                  'Classification drifted between dry-run and apply',
                );
              }
            } else if (CONTROL_ACTIONS.has(plan.action)) {
              await applyQuestCas(db, plan, session);
            } else {
              throw new Error(`Unsupported apply action ${plan.action}`);
            }
            committedReceipt = await writeReceipt(
              db,
              plan,
              session,
              questScoreTargetFingerprint(uri),
              'completed',
              undefined,
              batch ?? plan.inspection,
            );
          });
          return {
            status: 'completed',
            ...(batch
              ? {
                  batch_counts: batch.counts,
                  batch_inspection: batch,
                }
              : {}),
            committed_receipt: committedReceipt,
          };
        } finally {
          await session.endSession();
        }
      },
      applyRollback: async (artifact, plan) => {
        const session = await context.startSession();
        try {
          let batch: QuestScoreInspection | undefined;
          let committedReceipt: Record<string, unknown> | undefined;
          await session.withTransaction(async () => {
            assertCommittedSourceReceipt(
              artifact,
              (await db
                .collection('quest_conversion_score_operations')
                .findOne({ run_id: artifact.run_id }, { session })) as Record<
                string,
                unknown
              > | null,
            );
            if (BATCH_ACTIONS.has(artifact.action)) {
              if (!runtime.rollbackBatch) {
                throw new Error(
                  'Quest score runtime has no atomic rollbackBatch; no writes attempted',
                );
              }
              batch = await runtime.rollbackBatch(artifact, plan, session);
            } else if (CONTROL_ACTIONS.has(artifact.action)) {
              await applyQuestCas(db, plan, session);
            } else {
              throw new Error(
                `Unsupported rollback source action ${artifact.action}`,
              );
            }
            committedReceipt = await writeReceipt(
              db,
              plan,
              session,
              questScoreTargetFingerprint(uri),
              'completed',
              undefined,
              batch ?? plan.inspection,
            );
          });
          return {
            status: 'completed',
            restored: true,
            source_action: artifact.action,
            ...(batch
              ? {
                  batch_counts: batch.counts,
                  batch_inspection: batch,
                }
              : {}),
            committed_receipt: committedReceipt,
          };
        } finally {
          await session.endSession();
        }
      },
      readReport: (path) => readQuestScorePrivateReport(path, repositoryRoot),
      loadCommittedReceipt: (runId) =>
        db
          .collection('quest_conversion_score_operations')
          .findOne({ run_id: runId }),
      writePrivateReport: (directory, name, data) =>
        writeQuestScorePrivateReport(directory, name, data, repositoryRoot),
      reservePrivateReport: (directory, name, data) =>
        reserveQuestScorePrivateReport(directory, name, data, repositoryRoot),
    };
    await runQuestScoreOperator(options, deps);
  } finally {
    await context.close();
  }
}

if (require.main === module) {
  void main().catch((error) => {
    process.stderr.write(
      `[quest-conversion-score-operator] ${
        error instanceof Error ? error.message : 'Unexpected failure'
      }\n`,
    );
    process.exitCode = 1;
  });
}
