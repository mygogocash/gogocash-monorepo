import { createHash } from 'node:crypto';

/**
 * One live scoring window. Pinning the next month while this window is still
 * open empties the current board (Sep 2026: constant still August after Sep
 * scoring went live). Playbook: knowledge/rewards/quest-month-rollover.md
 * and GH #2424. Next pin is January 2027: move it after December's
 * arrival_grace_end_at (2027-01-06T17:00:00.000Z), because the grace re-read
 * (QuestProvisionalScoreReconciliationService) only reads the pinned quest,
 * and before 2027-01-31T17:00Z. Live scoring reads each quest's own
 * provisional_scoring, not this constant.
 */
export const CURRENT_QUEST_SCORE_SCOPE = Object.freeze({
  quest_id: '4c05737f103f4a8eac5a8b02',
  window_start_at: '2026-11-30T17:00:00.000Z',
  window_end_exclusive_at: '2026-12-31T17:00:00.000Z',
  arrival_grace_end_at: '2027-01-06T17:00:00.000Z',
});

export const CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE = Object.freeze({
  start_at: '2026-11-30T17:01:00.000Z',
  end_exclusive_at: '2026-12-31T16:59:00.000Z',
});

export const QUEST_SCORE_POLICY = 'tracked_pending_v1' as const;
export const QUEST_SCORE_POLICY_VERSION = 1;
export const QUEST_SCORE_PRODUCTION_ACK =
  'APPLY_CURRENT_QUEST_PROVISIONAL_SCORE';

export type QuestScoreAction =
  | 'activate'
  | 'canary'
  | 'backfill'
  | 'resume'
  | 'gap-scan'
  | 'reconcile'
  | 'cutover'
  | 'rollback'
  | 'freeze';

export type QuestScoreMode = 'dry-run' | 'apply';
export type QuestScoreState = 'shadow' | 'live' | 'frozen';

export interface QuestScoringConfig {
  policy: typeof QUEST_SCORE_POLICY;
  state: QuestScoreState;
  projection_version: number;
  window_start_at: Date | string;
  window_end_exclusive_at: Date | string;
  arrival_grace_end_at: Date | string;
  frozen_at: Date | string | null;
}

export interface QuestScoreQuestSnapshot {
  _id: unknown;
  start_date: Date | string;
  end_date: Date | string;
  status?: unknown;
  reward_model?: unknown;
  reward_status?: unknown;
  reward_distribution_mode?: unknown;
  reward_distribution_delay_days?: unknown;
  reward_distribution_scheduled_at?: Date | string | null;
  rewards?: unknown;
  tasks?: unknown;
  task_v2_state_frozen_at?: Date | string;
  legacy_payout_reconciliation_status?: unknown;
  legacy_payout_config_checksum?: unknown;
  legacy_payout_resolution_started_at?: Date | string;
  legacy_special_point_completed_at?: Date | string;
  legacy_rank_payout_completed_at?: Date | string;
  provisional_scoring?: QuestScoringConfig | null;
}

export interface QuestScoreCounts {
  eligible: number;
  excluded: number;
  ambiguous: number;
  quarantined: number;
  events: number;
  states: number;
}

export interface QuestScoreWatermark {
  created_at: Date | string;
  id: string;
}

export interface QuestScoreRankedEvidenceRow {
  rank: number;
  user_key: string;
  conversion_points: number;
  merchant_bonus_points: number;
  threshold_bonus_points: number;
  referral_points: number;
  social_points: number;
  score: number;
  source_high_water_hash: string;
  row_hash: string;
}

export interface QuestScoreTieCohortEvidence {
  score: number;
  start_rank: number;
  end_rank: number;
  user_keys: string[];
  row_hashes: string[];
  cohort_hash: string;
}

export interface QuestScoreInspection {
  counts: QuestScoreCounts;
  classification_hash: string;
  source_manifest_hash?: string;
  money_boundary_hash?: string;
  projection_hash?: string;
  ranked_leaderboard_hash?: string;
  ranked_rows?: QuestScoreRankedEvidenceRow[];
  ranked_rows_hash?: string;
  tie_cohorts?: QuestScoreTieCohortEvidence[];
  tie_cohorts_hash?: string;
  journal_count?: number;
  journal_manifest_hash?: string;
  complete: boolean;
  watermark?: QuestScoreWatermark;
  projected_through?: Date | string;
  pointer_lag: number;
  gap_scan_run_id?: string;
  gap_scan_completed_at?: Date | string;
  authoritative_reconciliation_completed_at?: Date | string;
  failed_jobs?: number;
  unexplained_quarantine?: number;
  point_refresh_readiness?: {
    scan_completed_at?: Date | string;
    scan_age_ms: number;
    fresh: boolean;
    idle: boolean;
    error_free: boolean;
    caught_up: boolean;
  };
  reconciliation_readiness?: {
    complete_receipts: number;
    first_completed_at?: Date | string;
    second_completed_at?: Date | string;
    hashes_match: boolean;
    ranked_leaderboard_hash?: string;
    zero_lag: boolean;
    zero_failed_jobs: boolean;
    zero_unexplained_quarantine: boolean;
  };
  index_readiness?: {
    required_indexes: number;
    missing_indexes: string[];
    mismatched_indexes: string[];
  };
}

export interface QuestScoreOperatorInput {
  action: QuestScoreAction;
  mode: QuestScoreMode;
  run_id: string;
  quest_id: string;
  window_start_at: string;
  window_end_exclusive_at: string;
  operator_key: string;
  reviewer_key: string;
  review_reference: string;
  now: Date;
  runtime_mode: 'off' | 'shadow' | 'live';
  consumer_enabled: boolean;
  allowlisted_quest_ids: string[];
  canary_size: number;
  batch_size: number;
  backup_id?: string;
  confirm_projection_hash?: string;
  confirm_manifest_hash?: string;
  confirm_gap_scan_run_id?: string;
  freeze_at?: Date;
  rank_diff_approved: boolean;
}

export interface QuestScoreOperationPlan {
  action: QuestScoreAction;
  run_id: string;
  quest_id: string;
  mode: QuestScoreMode;
  expected_window_start_at: string;
  expected_window_end_exclusive_at: string;
  expected_quest_start_at: string;
  expected_quest_end_exclusive_at: string;
  next_quest_start_at: string;
  next_quest_end_exclusive_at: string;
  expected_scoring: QuestScoringConfig | null;
  next_scoring: QuestScoringConfig | null;
  inspection: QuestScoreInspection;
  operational_preimage_hash: string;
  plan_checksum: string;
  preimage_checksum: string;
  rollback_checksum: string;
  rollback: {
    expected_quest_start_at: string;
    expected_quest_end_exclusive_at: string;
    restore_quest_start_at: string;
    restore_quest_end_exclusive_at: string;
    expected_scoring: QuestScoringConfig | null;
    restore_scoring: QuestScoringConfig | null;
  };
  receipt: Record<string, unknown>;
}

export interface QuestScoreRollbackSource {
  action: Exclude<QuestScoreAction, 'rollback'>;
  run_id: string;
  target_fingerprint: string;
  artifact_checksum: string;
  plan_checksum: string;
  rollback_checksum: string;
  rollback: QuestScoreOperationPlan['rollback'];
  journal_count?: number;
  journal_manifest_hash?: string;
}

const ZERO_COUNTS: QuestScoreCounts = Object.freeze({
  eligible: 0,
  excluded: 0,
  ambiguous: 0,
  quarantined: 0,
  events: 0,
  states: 0,
});

function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, nested]) => nested !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonical(nested)]),
    );
  }
  return value;
}

export function questScoreChecksum(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

export function questScoreActorKey(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > 256) {
    throw new Error('Operator and reviewer identities must be nonempty');
  }
  return createHash('sha256')
    .update(`quest-score-operator\0${normalized}`)
    .digest('hex');
}

function iso(value: Date | string, label: string): string {
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${label} must be a valid timestamp`);
  }
  return parsed.toISOString();
}

function nonnegativeSafeInteger(value: unknown, label: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return number;
}

function normalizedScoring(
  value: QuestScoringConfig | null | undefined,
): QuestScoringConfig | null {
  if (!value) return null;
  if (value.policy !== QUEST_SCORE_POLICY) {
    throw new Error(`Unsupported Quest scoring policy ${String(value.policy)}`);
  }
  if (!['shadow', 'live', 'frozen'].includes(value.state)) {
    throw new Error(`Unsupported Quest scoring state ${String(value.state)}`);
  }
  const projectionVersion = nonnegativeSafeInteger(
    value.projection_version,
    'scoring.projection_version',
  );
  if (projectionVersion < 1) {
    throw new Error('scoring.projection_version must be at least 1');
  }
  if (value.state === 'frozen' && value.frozen_at == null) {
    throw new Error('Frozen Quest scoring requires frozen_at');
  }
  if (value.state !== 'frozen' && value.frozen_at != null) {
    throw new Error('Non-frozen Quest scoring must not carry frozen_at');
  }
  return {
    policy: QUEST_SCORE_POLICY,
    state: value.state,
    projection_version: projectionVersion,
    window_start_at: iso(value.window_start_at, 'scoring.window_start_at'),
    window_end_exclusive_at: iso(
      value.window_end_exclusive_at,
      'scoring.window_end_exclusive_at',
    ),
    arrival_grace_end_at: iso(
      value.arrival_grace_end_at,
      'scoring.arrival_grace_end_at',
    ),
    frozen_at:
      value.frozen_at == null
        ? null
        : iso(value.frozen_at, 'scoring.frozen_at'),
  };
}

function assertExactCurrentQuestScope(
  quest: QuestScoreQuestSnapshot,
  input: Pick<
    QuestScoreOperatorInput,
    'action' | 'quest_id' | 'window_start_at' | 'window_end_exclusive_at'
  >,
): void {
  if (
    input.quest_id !== CURRENT_QUEST_SCORE_SCOPE.quest_id ||
    String(quest._id) !== CURRENT_QUEST_SCORE_SCOPE.quest_id
  ) {
    throw new Error('Refuse: operator is scoped to the exact current Quest id');
  }
  const requestedStart = iso(input.window_start_at, '--window-start');
  const requestedEnd = iso(input.window_end_exclusive_at, '--window-end');
  const questStart = iso(quest.start_date, 'quest.start_date');
  const questEnd = iso(quest.end_date, 'quest.end_date');
  const shadowUsesLegacyWindow =
    input.action === 'activate' ||
    normalizedScoring(quest.provisional_scoring)?.state === 'shadow';
  const expectedQuestStart = shadowUsesLegacyWindow
    ? CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at
    : CURRENT_QUEST_SCORE_SCOPE.window_start_at;
  const expectedQuestEnd = shadowUsesLegacyWindow
    ? CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at
    : CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at;
  if (
    requestedStart !== CURRENT_QUEST_SCORE_SCOPE.window_start_at ||
    requestedEnd !== CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at ||
    questStart !== expectedQuestStart ||
    questEnd !== expectedQuestEnd
  ) {
    throw new Error(
      'Refuse: requested scope or current Quest date preimage does not exactly match',
    );
  }
}

function assertInspection(inspection: QuestScoreInspection): void {
  for (const [key, value] of Object.entries(inspection.counts)) {
    nonnegativeSafeInteger(value, `inspection.counts.${key}`);
  }
  nonnegativeSafeInteger(inspection.pointer_lag, 'inspection.pointer_lag');
  if (!/^[a-f0-9]{64}$/.test(inspection.classification_hash)) {
    throw new Error('inspection.classification_hash must be sha256');
  }
  if (
    inspection.projection_hash !== undefined &&
    !/^[a-f0-9]{64}$/.test(inspection.projection_hash)
  ) {
    throw new Error('inspection.projection_hash must be sha256');
  }
  for (const [label, value] of [
    ['source_manifest_hash', inspection.source_manifest_hash],
    ['money_boundary_hash', inspection.money_boundary_hash],
    ['ranked_leaderboard_hash', inspection.ranked_leaderboard_hash],
    ['ranked_rows_hash', inspection.ranked_rows_hash],
    ['tie_cohorts_hash', inspection.tie_cohorts_hash],
    ['journal_manifest_hash', inspection.journal_manifest_hash],
  ] as const) {
    if (value !== undefined && !/^[a-f0-9]{64}$/.test(value)) {
      throw new Error(`inspection.${label} must be sha256`);
    }
  }
  const hasRankedEvidence =
    inspection.ranked_rows !== undefined ||
    inspection.ranked_rows_hash !== undefined ||
    inspection.tie_cohorts !== undefined ||
    inspection.tie_cohorts_hash !== undefined;
  if (hasRankedEvidence) {
    if (
      !inspection.ranked_rows ||
      !inspection.ranked_rows_hash ||
      !inspection.tie_cohorts ||
      !inspection.tie_cohorts_hash
    ) {
      throw new Error('inspection ranked evidence must be complete');
    }
    const userKeys = new Set<string>();
    inspection.ranked_rows.forEach((row, index) => {
      const { row_hash: _rowHash, ...rowPreimage } = row;
      if (
        row.rank !== index + 1 ||
        !Number.isFinite(row.score) ||
        row.score <= 0 ||
        !/^[a-f0-9]{64}$/.test(row.user_key) ||
        !/^[a-f0-9]{64}$/.test(row.source_high_water_hash) ||
        !/^[a-f0-9]{64}$/.test(row.row_hash) ||
        questScoreChecksum(rowPreimage) !== row.row_hash
      ) {
        throw new Error('inspection ranked evidence row is invalid');
      }
      if (userKeys.has(row.user_key)) {
        throw new Error('inspection ranked evidence has duplicate users');
      }
      userKeys.add(row.user_key);
    });
    if (
      questScoreChecksum(inspection.ranked_rows) !==
        inspection.ranked_rows_hash ||
      inspection.ranked_leaderboard_hash !== inspection.ranked_rows_hash ||
      questScoreChecksum(inspection.tie_cohorts) !== inspection.tie_cohorts_hash
    ) {
      throw new Error('inspection ranked evidence hash mismatch');
    }
    for (const cohort of inspection.tie_cohorts) {
      const { cohort_hash: _cohortHash, ...cohortPreimage } = cohort;
      const rankedSlice = inspection.ranked_rows.slice(
        cohort.start_rank - 1,
        cohort.end_rank,
      );
      if (
        cohort.start_rank < 1 ||
        cohort.end_rank <= cohort.start_rank ||
        cohort.user_keys.length !== cohort.end_rank - cohort.start_rank + 1 ||
        cohort.row_hashes.length !== cohort.user_keys.length ||
        cohort.user_keys.some((value) => !/^[a-f0-9]{64}$/.test(value)) ||
        cohort.row_hashes.some((value) => !/^[a-f0-9]{64}$/.test(value)) ||
        rankedSlice.some((row) => row.score !== cohort.score) ||
        questScoreChecksum(rankedSlice.map((row) => row.user_key)) !==
          questScoreChecksum(cohort.user_keys) ||
        questScoreChecksum(rankedSlice.map((row) => row.row_hash)) !==
          questScoreChecksum(cohort.row_hashes) ||
        questScoreChecksum(cohortPreimage) !== cohort.cohort_hash
      ) {
        throw new Error('inspection tie cohort evidence is invalid');
      }
    }
  }
  if (inspection.failed_jobs !== undefined) {
    nonnegativeSafeInteger(inspection.failed_jobs, 'inspection.failed_jobs');
  }
  if (inspection.journal_count !== undefined) {
    nonnegativeSafeInteger(
      inspection.journal_count,
      'inspection.journal_count',
    );
    if (!inspection.journal_manifest_hash) {
      throw new Error(
        'inspection.journal_manifest_hash is required with journal_count',
      );
    }
  } else if (inspection.journal_manifest_hash !== undefined) {
    throw new Error(
      'inspection.journal_count is required with journal_manifest_hash',
    );
  }
  if (inspection.unexplained_quarantine !== undefined) {
    nonnegativeSafeInteger(
      inspection.unexplained_quarantine,
      'inspection.unexplained_quarantine',
    );
  }
  if (inspection.point_refresh_readiness) {
    const readiness = inspection.point_refresh_readiness;
    nonnegativeSafeInteger(
      readiness.scan_age_ms,
      'inspection.point_refresh_readiness.scan_age_ms',
    );
    if (
      typeof readiness.fresh !== 'boolean' ||
      typeof readiness.idle !== 'boolean' ||
      typeof readiness.error_free !== 'boolean' ||
      typeof readiness.caught_up !== 'boolean' ||
      (readiness.scan_completed_at !== undefined &&
        Number.isNaN(new Date(readiness.scan_completed_at).getTime()))
    ) {
      throw new Error('inspection point refresh readiness is invalid');
    }
  }
  if (inspection.index_readiness) {
    nonnegativeSafeInteger(
      inspection.index_readiness.required_indexes,
      'inspection.index_readiness.required_indexes',
    );
    for (const value of [
      ...inspection.index_readiness.missing_indexes,
      ...inspection.index_readiness.mismatched_indexes,
    ]) {
      if (!/^[A-Za-z0-9_.-]{3,160}$/.test(value)) {
        throw new Error('inspection index readiness contains an invalid name');
      }
    }
  }
}

export function questScoreOperationalPreimageHash(
  quest: QuestScoreQuestSnapshot,
): string {
  return questScoreChecksum({
    status: quest.status,
    reward_model: quest.reward_model ?? 'legacy_v1',
    reward_status: quest.reward_status,
    reward_distribution_mode: quest.reward_distribution_mode,
    reward_distribution_delay_days: quest.reward_distribution_delay_days,
    reward_distribution_scheduled_at:
      quest.reward_distribution_scheduled_at ?? null,
    rewards: quest.rewards,
    tasks: quest.tasks,
    task_v2_state_frozen_at: quest.task_v2_state_frozen_at ?? null,
    legacy_payout_reconciliation_status:
      quest.legacy_payout_reconciliation_status ?? null,
    legacy_payout_config_checksum: quest.legacy_payout_config_checksum ?? null,
    legacy_payout_resolution_started_at:
      quest.legacy_payout_resolution_started_at ?? null,
    legacy_special_point_completed_at:
      quest.legacy_special_point_completed_at ?? null,
    legacy_rank_payout_completed_at:
      quest.legacy_rank_payout_completed_at ?? null,
  });
}

function assertActivationOperationalPreimage(
  quest: QuestScoreQuestSnapshot,
): string {
  if (String(quest.status ?? '').toLowerCase() !== 'open') {
    throw new Error('Refuse: activation requires the current Quest to be open');
  }
  if (quest.reward_model && quest.reward_model !== 'legacy_v1') {
    throw new Error('Refuse: activation requires legacy_v1 reward economics');
  }
  if (!Array.isArray(quest.rewards) || !Array.isArray(quest.tasks)) {
    throw new Error('Refuse: Quest reward/task manifests are unavailable');
  }
  if (quest.rewards.length > 0) {
    throw new Error(
      'Refuse: activation requires no configured cash reward/payout manifest',
    );
  }
  if (
    quest.reward_status === true ||
    quest.reward_distribution_scheduled_at ||
    quest.task_v2_state_frozen_at ||
    quest.legacy_payout_config_checksum ||
    quest.legacy_payout_resolution_started_at ||
    quest.legacy_special_point_completed_at ||
    quest.legacy_rank_payout_completed_at ||
    ['ready', 'quarantined'].includes(
      String(quest.legacy_payout_reconciliation_status ?? ''),
    )
  ) {
    throw new Error(
      'Refuse: Quest reward manifest is frozen, scheduled, paid, or under payout resolution',
    );
  }
  return questScoreOperationalPreimageHash(quest);
}

function assertShadowReady(
  inspection: QuestScoreInspection,
  input: QuestScoreOperatorInput,
): string {
  if (!inspection.complete) {
    throw new Error('Refuse: shadow backfill is incomplete');
  }
  if (
    inspection.counts.ambiguous !== 0 ||
    inspection.counts.quarantined !== 0
  ) {
    throw new Error(
      'Refuse: ambiguous or quarantined conversions remain in shadow',
    );
  }
  if (inspection.pointer_lag !== 0) {
    throw new Error('Refuse: projection pointer lag is not zero');
  }
  const projectionHash = inspection.projection_hash;
  if (!projectionHash || projectionHash !== input.confirm_projection_hash) {
    throw new Error('Refuse: projection hash confirmation mismatch');
  }
  return projectionHash;
}

function assertPointRefreshReady(
  inspection: QuestScoreInspection,
  completedNotBefore?: Date,
  completedNotAfter?: Date,
): void {
  const readiness = inspection.point_refresh_readiness;
  if (
    !readiness ||
    !readiness.fresh ||
    !readiness.idle ||
    !readiness.error_free ||
    !readiness.caught_up ||
    !readiness.scan_completed_at
  ) {
    throw new Error(
      'Refuse: point-derived Quest projection recovery is stale, active, or errored',
    );
  }
  const completedAt = new Date(readiness.scan_completed_at);
  if (
    Number.isNaN(completedAt.getTime()) ||
    (completedNotBefore && completedAt < completedNotBefore) ||
    (completedNotAfter && completedAt > completedNotAfter)
  ) {
    throw new Error(
      'Refuse: point-derived Quest projection recovery falls outside the final freeze boundary',
    );
  }
}

function assertRuntimeControlPlane(input: QuestScoreOperatorInput): void {
  if (input.action === 'rollback') return;
  if (input.action === 'activate') {
    if (
      input.runtime_mode !== 'off' ||
      input.consumer_enabled ||
      input.allowlisted_quest_ids.length !== 0
    ) {
      throw new Error(
        'Refuse: activation requires scoring off, consumer disabled, and an empty allowlist',
      );
    }
    return;
  }
  if (
    !input.consumer_enabled ||
    !input.allowlisted_quest_ids.includes(input.quest_id)
  ) {
    throw new Error(
      'Refuse: Quest scoring consumer and exact Quest allowlist must be active',
    );
  }
  if (
    (input.action === 'cutover' || input.action === 'freeze') &&
    input.runtime_mode !== 'live'
  ) {
    throw new Error(
      'Refuse: cutover and freeze require QUEST_PROVISIONAL_SCORE_MODE=live',
    );
  }
  if (input.runtime_mode === 'off') {
    throw new Error('Refuse: Quest scoring runtime is off');
  }
}

function nextScoringForAction(
  current: QuestScoringConfig | null,
  inspection: QuestScoreInspection,
  input: QuestScoreOperatorInput,
): QuestScoringConfig | null {
  if (input.action === 'activate') {
    if (current) {
      throw new Error('Refuse: Quest scoring is already activated');
    }
    return {
      policy: QUEST_SCORE_POLICY,
      state: 'shadow',
      projection_version: QUEST_SCORE_POLICY_VERSION,
      window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      window_end_exclusive_at:
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
      arrival_grace_end_at: CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at,
      frozen_at: null,
    };
  }
  if (!current) {
    throw new Error('Refuse: activate Quest scoring before this action');
  }
  if (
    iso(current.window_start_at, 'scoring.window_start_at') !==
      CURRENT_QUEST_SCORE_SCOPE.window_start_at ||
    iso(current.window_end_exclusive_at, 'scoring.window_end_exclusive_at') !==
      CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at ||
    iso(current.arrival_grace_end_at, 'scoring.arrival_grace_end_at') !==
      CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at ||
    current.projection_version !== QUEST_SCORE_POLICY_VERSION
  ) {
    throw new Error('Refuse: stored Quest scoring scope drifted');
  }
  if (input.action === 'cutover') {
    if (current.state !== 'shadow') {
      throw new Error('Refuse: cutover requires shadow state');
    }
    assertShadowReady(inspection, input);
    assertPointRefreshReady(inspection);
    if (!input.rank_diff_approved) {
      throw new Error('Refuse: cutover requires rank-diff approval');
    }
    return { ...current, state: 'live' };
  }
  if (input.action === 'freeze') {
    if (current.state !== 'live') {
      throw new Error('Refuse: freeze requires live state');
    }
    const graceEnd = new Date(current.arrival_grace_end_at);
    if (input.now < graceEnd) {
      throw new Error('Refuse: arrival grace window has not ended');
    }
    const projectionHash = assertShadowReady(inspection, input);
    if (
      !input.confirm_manifest_hash ||
      input.confirm_manifest_hash !== projectionHash
    ) {
      throw new Error('Refuse: frozen manifest hash confirmation mismatch');
    }
    if (
      !input.confirm_gap_scan_run_id ||
      input.confirm_gap_scan_run_id !== inspection.gap_scan_run_id
    ) {
      throw new Error('Refuse: confirmed gap-scan run does not match');
    }
    const gapScanCompletedAt = inspection.gap_scan_completed_at
      ? new Date(inspection.gap_scan_completed_at)
      : null;
    if (
      !gapScanCompletedAt ||
      Number.isNaN(gapScanCompletedAt.getTime()) ||
      gapScanCompletedAt > input.now ||
      input.now.getTime() - gapScanCompletedAt.getTime() > 10 * 60_000
    ) {
      throw new Error(
        'Refuse: freeze requires a gap scan newer than 10 minutes',
      );
    }
    assertPointRefreshReady(
      inspection,
      gapScanCompletedAt > graceEnd ? gapScanCompletedAt : graceEnd,
      input.now,
    );
    const readiness = inspection.reconciliation_readiness;
    const firstReconciliationAt = readiness?.first_completed_at
      ? new Date(readiness.first_completed_at)
      : null;
    const secondReconciliationAt = readiness?.second_completed_at
      ? new Date(readiness.second_completed_at)
      : null;
    if (
      !readiness ||
      readiness.complete_receipts < 2 ||
      !firstReconciliationAt ||
      !secondReconciliationAt ||
      Number.isNaN(firstReconciliationAt.getTime()) ||
      Number.isNaN(secondReconciliationAt.getTime()) ||
      secondReconciliationAt.getTime() - firstReconciliationAt.getTime() <
        10 * 60_000 ||
      firstReconciliationAt >= graceEnd ||
      secondReconciliationAt >= graceEnd ||
      graceEnd.getTime() - secondReconciliationAt.getTime() > 10 * 60_000 ||
      !readiness.hashes_match ||
      readiness.ranked_leaderboard_hash !==
        inspection.ranked_leaderboard_hash ||
      !readiness.zero_lag ||
      !readiness.zero_failed_jobs ||
      !readiness.zero_unexplained_quarantine
    ) {
      throw new Error(
        'Refuse: freeze requires two clean matching pre-grace reconciliation cycles at least 10 minutes apart, with the second inside the final 10 minutes',
      );
    }
    if (
      !inspection.ranked_rows ||
      !inspection.ranked_rows_hash ||
      !inspection.tie_cohorts ||
      !inspection.tie_cohorts_hash ||
      inspection.ranked_rows_hash !== inspection.ranked_leaderboard_hash
    ) {
      throw new Error(
        'Refuse: freeze requires complete pseudonymous ranked-row and tie-cohort evidence',
      );
    }
    if (!input.freeze_at || Number.isNaN(input.freeze_at.getTime())) {
      throw new Error('Refuse: freeze requires an explicit reviewed timestamp');
    }
    if (
      input.freeze_at < gapScanCompletedAt ||
      input.freeze_at.getTime() > input.now.getTime() + 10 * 60_000 ||
      input.now.getTime() - input.freeze_at.getTime() > 10 * 60_000
    ) {
      throw new Error('Refuse: reviewed freeze timestamp is stale or invalid');
    }
    return {
      ...current,
      state: 'frozen',
      frozen_at: input.freeze_at.toISOString(),
    };
  }
  if (current.state === 'frozen') {
    throw new Error('Refuse: frozen Quest scoring is immutable');
  }
  return current;
}

export function buildQuestScoreOperationPlan(
  quest: QuestScoreQuestSnapshot,
  inspection: QuestScoreInspection,
  input: QuestScoreOperatorInput,
): QuestScoreOperationPlan {
  assertExactCurrentQuestScope(quest, input);
  assertRuntimeControlPlane(input);
  assertInspection(inspection);
  const operationalPreimageHash =
    input.action === 'activate'
      ? assertActivationOperationalPreimage(quest)
      : questScoreOperationalPreimageHash(quest);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(input.run_id)) {
    throw new Error('run_id must be a safe non-sensitive identifier');
  }
  if (
    !/^[a-f0-9]{64}$/.test(input.operator_key) ||
    !/^[a-f0-9]{64}$/.test(input.reviewer_key)
  ) {
    throw new Error('Operator and reviewer keys must be sha256');
  }
  if (input.operator_key === input.reviewer_key) {
    throw new Error('Refuse: operator and reviewer must be different people');
  }
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._:/#-]{2,127}$/.test(input.review_reference.trim())
  ) {
    throw new Error(
      'review_reference must be a non-sensitive ticket or change identifier',
    );
  }
  if (input.action === 'canary' && input.canary_size !== 5) {
    throw new Error('Refuse: current-Quest canary size must be exactly 5');
  }
  if (
    ['backfill', 'resume', 'gap-scan', 'reconcile'].includes(input.action) &&
    (input.batch_size < 1 || input.batch_size > 10)
  ) {
    throw new Error(
      'Refuse: current-Quest batch size must be between 1 and 10',
    );
  }

  const expectedScoring = normalizedScoring(quest.provisional_scoring);
  const nextScoring =
    input.action === 'rollback'
      ? expectedScoring
      : nextScoringForAction(expectedScoring, inspection, input);
  const preimageChecksum = questScoreChecksum({
    quest_id: input.quest_id,
    start_date: iso(quest.start_date, 'quest.start_date'),
    end_date: iso(quest.end_date, 'quest.end_date'),
    provisional_scoring: expectedScoring,
    operational_preimage_hash: operationalPreimageHash,
  });
  const expectedQuestStart = iso(quest.start_date, 'quest.start_date');
  const expectedQuestEnd = iso(quest.end_date, 'quest.end_date');
  const nextQuestStart =
    input.action === 'cutover'
      ? CURRENT_QUEST_SCORE_SCOPE.window_start_at
      : expectedQuestStart;
  const nextQuestEnd =
    input.action === 'cutover'
      ? CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at
      : expectedQuestEnd;
  const basePlan = {
    action: input.action,
    run_id: input.run_id,
    quest_id: input.quest_id,
    expected_window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
    expected_window_end_exclusive_at:
      CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    expected_quest_start_at: expectedQuestStart,
    expected_quest_end_exclusive_at: expectedQuestEnd,
    next_quest_start_at: nextQuestStart,
    next_quest_end_exclusive_at: nextQuestEnd,
    expected_scoring: expectedScoring,
    next_scoring: nextScoring,
    inspection: {
      ...inspection,
      projected_through: inspection.projected_through
        ? iso(inspection.projected_through, 'inspection.projected_through')
        : undefined,
      gap_scan_completed_at: inspection.gap_scan_completed_at
        ? iso(
            inspection.gap_scan_completed_at,
            'inspection.gap_scan_completed_at',
          )
        : undefined,
      authoritative_reconciliation_completed_at:
        inspection.authoritative_reconciliation_completed_at
          ? iso(
              inspection.authoritative_reconciliation_completed_at,
              'inspection.authoritative_reconciliation_completed_at',
            )
          : undefined,
    },
    operator_key: input.operator_key,
    reviewer_key: input.reviewer_key,
    review_reference: input.review_reference,
    runtime_mode: input.runtime_mode,
    consumer_enabled: input.consumer_enabled,
    allowlisted_quest_ids: [...input.allowlisted_quest_ids].sort(),
    backup_id: input.backup_id,
    preimage_checksum: preimageChecksum,
    operational_preimage_hash: operationalPreimageHash,
  };
  const planChecksum = questScoreChecksum(basePlan);
  const rollback = {
    expected_quest_start_at: nextQuestStart,
    expected_quest_end_exclusive_at: nextQuestEnd,
    restore_quest_start_at: expectedQuestStart,
    restore_quest_end_exclusive_at: expectedQuestEnd,
    expected_scoring: nextScoring,
    restore_scoring: expectedScoring,
  };
  const rollbackChecksum = questScoreChecksum({
    quest_id: input.quest_id,
    window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
    window_end_exclusive_at: CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    rollback,
  });
  const mode =
    input.mode === 'dry-run'
      ? 'dry_run'
      : input.action === 'canary' ||
          input.action === 'backfill' ||
          input.action === 'resume'
        ? 'shadow_backfill'
        : input.action === 'gap-scan'
          ? 'gap_scan'
          : input.action === 'reconcile'
            ? 'authoritative_reconciliation'
            : input.action;
  return {
    ...basePlan,
    mode: input.mode,
    plan_checksum: planChecksum,
    rollback_checksum: rollbackChecksum,
    rollback,
    receipt: {
      run_id: input.run_id,
      quest_id: input.quest_id,
      mode,
      status: input.mode === 'dry-run' ? 'planned' : 'pending',
      projection_version:
        nextScoring?.projection_version ??
        expectedScoring?.projection_version ??
        QUEST_SCORE_POLICY_VERSION,
      expected_window_start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
      expected_window_end_at: CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
      expected_quest_start_at: expectedQuestStart,
      expected_quest_end_exclusive_at: expectedQuestEnd,
      next_quest_start_at: nextQuestStart,
      next_quest_end_exclusive_at: nextQuestEnd,
      watermark: inspection.watermark,
      counts: inspection.counts,
      complete: inspection.complete,
      pointer_lag: inspection.pointer_lag,
      failed_jobs: inspection.failed_jobs ?? 0,
      unexplained_quarantine: inspection.unexplained_quarantine ?? 0,
      hash_before: preimageChecksum,
      preimage_checksum: preimageChecksum,
      classification_hash: inspection.classification_hash,
      projection_hash: inspection.projection_hash,
      ranked_leaderboard_hash: inspection.ranked_leaderboard_hash,
      ranked_rows: inspection.ranked_rows,
      ranked_rows_hash: inspection.ranked_rows_hash,
      tie_cohorts: inspection.tie_cohorts,
      tie_cohorts_hash: inspection.tie_cohorts_hash,
      journal_count: inspection.journal_count,
      journal_manifest_hash: inspection.journal_manifest_hash,
      point_refresh_readiness: inspection.point_refresh_readiness,
      source_manifest_hash: inspection.source_manifest_hash,
      money_boundary_hash: inspection.money_boundary_hash,
      authoritative_reconciliation_completed_at:
        inspection.authoritative_reconciliation_completed_at,
      authoritative_source_high_water: inspection.source_manifest_hash,
      hash_after: inspection.projection_hash ?? inspection.classification_hash,
      action: input.action,
      operator_key: input.operator_key,
      reviewer_key: input.reviewer_key,
      review_reference: input.review_reference,
      runtime_mode: input.runtime_mode,
      consumer_enabled: input.consumer_enabled,
      allowlist_hash: questScoreChecksum(
        [...input.allowlisted_quest_ids].sort(),
      ),
      plan_checksum: planChecksum,
      rollback_checksum: rollbackChecksum,
      started_at: input.now.toISOString(),
    },
  };
}

function assertRollbackTransition(
  action: QuestScoreRollbackSource['action'],
  expectedQuestStart: string,
  expectedQuestEnd: string,
  restoreQuestStart: string,
  restoreQuestEnd: string,
  expectedScoring: QuestScoringConfig | null,
  restoreScoring: QuestScoringConfig | null,
): void {
  const assertScopedScoring = (
    value: QuestScoringConfig | null,
    label: string,
  ) => {
    if (
      !value ||
      value.projection_version !== QUEST_SCORE_POLICY_VERSION ||
      iso(value.window_start_at, `${label}.window_start_at`) !==
        CURRENT_QUEST_SCORE_SCOPE.window_start_at ||
      iso(value.window_end_exclusive_at, `${label}.window_end_exclusive_at`) !==
        CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at ||
      iso(value.arrival_grace_end_at, `${label}.arrival_grace_end_at`) !==
        CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at
    ) {
      throw new Error(`Rollback source has invalid ${label} scope`);
    }
  };
  assertScopedScoring(expectedScoring, 'expected_scoring');
  if (restoreScoring) {
    assertScopedScoring(restoreScoring, 'restore_scoring');
  }

  if (action === 'activate') {
    if (
      expectedScoring?.state !== 'shadow' ||
      restoreScoring !== null ||
      expectedQuestStart !== CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at ||
      expectedQuestEnd !==
        CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at ||
      restoreQuestStart !== CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at ||
      restoreQuestEnd !== CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at
    ) {
      throw new Error('Rollback source is not a valid activation transition');
    }
    return;
  }
  if (action === 'cutover') {
    if (
      expectedScoring?.state !== 'live' ||
      restoreScoring?.state !== 'shadow' ||
      expectedQuestStart !== CURRENT_QUEST_SCORE_SCOPE.window_start_at ||
      expectedQuestEnd !== CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at ||
      restoreQuestStart !== CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.start_at ||
      restoreQuestEnd !== CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE.end_exclusive_at
    ) {
      throw new Error('Rollback source is not a valid cutover transition');
    }
    return;
  }
  if (action === 'freeze') {
    throw new Error(
      'Refuse: a frozen Quest manifest is immutable; use a reviewed successor manifest',
    );
  }
  if (
    expectedScoring?.state === 'frozen' ||
    questScoreChecksum(expectedScoring) !==
      questScoreChecksum(restoreScoring) ||
    expectedQuestStart !== restoreQuestStart ||
    expectedQuestEnd !== restoreQuestEnd
  ) {
    throw new Error('Rollback source is not a valid batch transition');
  }
  const expectedWindow =
    expectedScoring?.state === 'shadow'
      ? CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE
      : {
          start_at: CURRENT_QUEST_SCORE_SCOPE.window_start_at,
          end_exclusive_at: CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
        };
  if (
    expectedQuestStart !== expectedWindow.start_at ||
    expectedQuestEnd !== expectedWindow.end_exclusive_at
  ) {
    throw new Error('Rollback source has an invalid Quest window');
  }
}

export function bindQuestScoreRollbackPlan(
  plan: QuestScoreOperationPlan,
  source: QuestScoreRollbackSource,
): QuestScoreOperationPlan {
  if (plan.action !== 'rollback') {
    throw new Error('Rollback source can only bind a rollback plan');
  }
  if (
    !/^[a-f0-9]{16}$/.test(source.target_fingerprint) ||
    !/^[a-f0-9]{64}$/.test(source.artifact_checksum) ||
    !/^[a-f0-9]{64}$/.test(source.plan_checksum) ||
    !/^[a-f0-9]{64}$/.test(source.rollback_checksum) ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(source.run_id)
  ) {
    throw new Error(
      'Rollback source contains an invalid fingerprint or checksum',
    );
  }
  const sourceIsBatch = [
    'canary',
    'backfill',
    'resume',
    'gap-scan',
    'reconcile',
  ].includes(source.action);
  if (
    sourceIsBatch &&
    (!Number.isSafeInteger(source.journal_count) ||
      Number(source.journal_count) < 0 ||
      !source.journal_manifest_hash ||
      !/^[a-f0-9]{64}$/.test(source.journal_manifest_hash))
  ) {
    throw new Error('Rollback source has no immutable journal evidence');
  }
  const sourceExpectedScoring = normalizedScoring(
    source.rollback.expected_scoring,
  );
  const sourceRestoreScoring = normalizedScoring(
    source.rollback.restore_scoring,
  );
  const sourceExpectedQuestStart = iso(
    source.rollback.expected_quest_start_at,
    'rollback.expected_quest_start_at',
  );
  const sourceExpectedQuestEnd = iso(
    source.rollback.expected_quest_end_exclusive_at,
    'rollback.expected_quest_end_exclusive_at',
  );
  const sourceRestoreQuestStart = iso(
    source.rollback.restore_quest_start_at,
    'rollback.restore_quest_start_at',
  );
  const sourceRestoreQuestEnd = iso(
    source.rollback.restore_quest_end_exclusive_at,
    'rollback.restore_quest_end_exclusive_at',
  );
  assertRollbackTransition(
    source.action,
    sourceExpectedQuestStart,
    sourceExpectedQuestEnd,
    sourceRestoreQuestStart,
    sourceRestoreQuestEnd,
    sourceExpectedScoring,
    sourceRestoreScoring,
  );
  if (
    questScoreChecksum(plan.expected_scoring) !==
      questScoreChecksum(sourceExpectedScoring) ||
    plan.expected_quest_start_at !== sourceExpectedQuestStart ||
    plan.expected_quest_end_exclusive_at !== sourceExpectedQuestEnd
  ) {
    throw new Error(
      'Refuse: current Quest dates or scoring state drifted from rollback preimage',
    );
  }
  const bound = {
    ...plan,
    expected_scoring: sourceExpectedScoring,
    next_scoring: sourceRestoreScoring,
    expected_quest_start_at: sourceExpectedQuestStart,
    expected_quest_end_exclusive_at: sourceExpectedQuestEnd,
    next_quest_start_at: sourceRestoreQuestStart,
    next_quest_end_exclusive_at: sourceRestoreQuestEnd,
    rollback: {
      expected_quest_start_at: sourceExpectedQuestStart,
      expected_quest_end_exclusive_at: sourceExpectedQuestEnd,
      restore_quest_start_at: sourceRestoreQuestStart,
      restore_quest_end_exclusive_at: sourceRestoreQuestEnd,
      expected_scoring: sourceExpectedScoring,
      restore_scoring: sourceRestoreScoring,
    },
    rollback_checksum: source.rollback_checksum,
  };
  const planChecksum = questScoreChecksum({
    action: bound.action,
    run_id: bound.run_id,
    quest_id: bound.quest_id,
    target_fingerprint: source.target_fingerprint,
    source_action: source.action,
    source_run_id: source.run_id,
    source_artifact_checksum: source.artifact_checksum,
    source_plan_checksum: source.plan_checksum,
    source_journal_count: source.journal_count,
    source_journal_manifest_hash: source.journal_manifest_hash,
    expected_window_start_at: bound.expected_window_start_at,
    expected_window_end_exclusive_at: bound.expected_window_end_exclusive_at,
    expected_quest_start_at: bound.expected_quest_start_at,
    expected_quest_end_exclusive_at: bound.expected_quest_end_exclusive_at,
    next_quest_start_at: bound.next_quest_start_at,
    next_quest_end_exclusive_at: bound.next_quest_end_exclusive_at,
    expected_scoring: bound.expected_scoring,
    next_scoring: bound.next_scoring,
    inspection: bound.inspection,
    preimage_checksum: bound.preimage_checksum,
    rollback_checksum: bound.rollback_checksum,
  });
  return {
    ...bound,
    plan_checksum: planChecksum,
    receipt: {
      ...bound.receipt,
      plan_checksum: planChecksum,
      source_action: source.action,
      source_run_id: source.run_id,
      source_artifact_checksum: source.artifact_checksum,
      source_plan_checksum: source.plan_checksum,
      source_journal_count: source.journal_count,
      source_journal_manifest_hash: source.journal_manifest_hash,
      hash_after: questScoreChecksum(bound.next_scoring),
    },
  };
}

export function emptyQuestScoreInspection(): QuestScoreInspection {
  return {
    counts: { ...ZERO_COUNTS },
    classification_hash: questScoreChecksum([]),
    complete: false,
    pointer_lag: 0,
  };
}
