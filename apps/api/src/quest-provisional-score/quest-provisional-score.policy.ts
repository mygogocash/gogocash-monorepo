import { createHash } from 'node:crypto';

export const TRACKED_PENDING_POLICY = 'tracked_pending_v1' as const;

export type QuestProvisionalScoreMode = 'off' | 'shadow' | 'live';

export type QuestProvisionalScoreWindow = {
  window_start_at: Date;
  window_end_exclusive_at: Date;
  arrival_grace_end_at: Date;
};

export type QuestScoreClassification =
  | 'eligible'
  | 'terminal'
  | 'out_of_window'
  | 'after_grace'
  | 'quarantined'
  | 'synthetic'
  | 'unlinked'
  | 'invalid_amount'
  | 'unsupported_status';

export type QuestScoreCandidate = {
  status: unknown;
  conversion_at: unknown;
  observed_at: Date;
  user_id?: unknown;
  sale_amount: unknown;
  payout: unknown;
  flagged?: unknown;
  flag_reason?: unknown;
  synthetic?: unknown;
};

export type QuestScoreClassificationResult = {
  classification: QuestScoreClassification;
  normalized_status: string;
  score_active: boolean;
  reason: string;
};

export type QuestScoreStateSnapshot = {
  score_active: boolean;
  frozen_score: number;
  epoch: number;
  source_payload_hash: string;
};

export type QuestScoreTransition = {
  delta: number;
  epoch: number;
  next_active: boolean;
  next_frozen_score: number;
};

export type QuestScoreSnapshotDecision =
  'apply' | 'duplicate' | 'stale' | 'version_conflict' | 'ordering_ambiguous';

export type QuestScoreComputationStrategy =
  'reuse_score' | 'reuse_fx' | 'quote_fx';

const ELIGIBLE_STATUSES = new Set([
  'pending',
  'approved',
  'paid',
  'yet_to_consume',
]);
const TERMINAL_STATUSES = new Set([
  'rejected',
  'reversed',
  'invalid',
  'declined',
  'cancelled',
]);

export function provisionalScoreMode(
  raw = process.env.QUEST_PROVISIONAL_SCORE_MODE,
): QuestProvisionalScoreMode {
  const normalized = String(raw ?? 'off')
    .trim()
    .toLowerCase();
  return normalized === 'shadow' || normalized === 'live' ? normalized : 'off';
}

export function provisionalScoreConsumerEnabled(
  raw = process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED,
): boolean {
  return (
    String(raw ?? 'false')
      .trim()
      .toLowerCase() === 'true'
  );
}

export function provisionalScoreQuestIds(
  raw = process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS,
): ReadonlySet<string> {
  return new Set(
    String(raw ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter((value) => /^[a-f0-9]{24}$/.test(value)),
  );
}

export function normalizeQuestConversionStatus(value: unknown): string {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (normalized === 'canceled') return 'cancelled';
  if (normalized === 'yet_to_be_consumed') return 'yet_to_consume';
  return normalized;
}

export function classifyQuestScoreCandidate(
  candidate: QuestScoreCandidate,
  window: QuestProvisionalScoreWindow,
): QuestScoreClassificationResult {
  const normalizedStatus = normalizeQuestConversionStatus(candidate.status);
  const conversionAt = asDate(candidate.conversion_at);
  if (!conversionAt) {
    return result('quarantined', normalizedStatus, 'missing_conversion_time');
  }
  if (candidate.observed_at >= window.arrival_grace_end_at) {
    return result('after_grace', normalizedStatus, 'arrival_grace_closed');
  }
  if (
    conversionAt < window.window_start_at ||
    conversionAt >= window.window_end_exclusive_at
  ) {
    return result('out_of_window', normalizedStatus, 'outside_purchase_window');
  }
  if (candidate.synthetic === true) {
    return result('synthetic', normalizedStatus, 'synthetic_conversion');
  }
  if (candidate.flagged === true || normalizedStatus === 'quarantined') {
    return result('quarantined', normalizedStatus, 'flagged_conversion');
  }
  if (!isObjectIdLike(candidate.user_id)) {
    return result('unlinked', normalizedStatus, 'missing_user_attribution');
  }
  const saleAmount = Number(candidate.sale_amount);
  const payout = Number(candidate.payout);
  if (
    !Number.isFinite(saleAmount) ||
    !Number.isFinite(payout) ||
    saleAmount <= 0 ||
    payout <= 0
  ) {
    return result(
      'invalid_amount',
      normalizedStatus,
      'nonpositive_sale_or_payout',
    );
  }
  if (ELIGIBLE_STATUSES.has(normalizedStatus)) {
    return result('eligible', normalizedStatus, 'eligible_status', true);
  }
  if (TERMINAL_STATUSES.has(normalizedStatus)) {
    return result('terminal', normalizedStatus, 'terminal_status');
  }
  return result(
    'unsupported_status',
    normalizedStatus,
    'unsupported_conversion_status',
  );
}

export function scoreFromFx(
  saleAmount: number,
  rateToThb: number,
): number | null {
  const normalized = saleAmount * rateToThb;
  return Number.isFinite(normalized) && normalized > 0
    ? Math.floor(normalized)
    : null;
}

export function deriveQuestScoreTransition(
  previous: QuestScoreStateSnapshot | null,
  nextActive: boolean,
  nextScore: number,
): QuestScoreTransition {
  if (!Number.isFinite(nextScore) || nextScore < 0) {
    throw new Error('Quest provisional score must be a non-negative number.');
  }
  if (!previous) {
    return {
      delta: nextActive ? nextScore : 0,
      epoch: nextActive ? 1 : 0,
      next_active: nextActive,
      next_frozen_score: nextActive ? nextScore : 0,
    };
  }
  if (previous.score_active && nextActive) {
    return {
      delta: nextScore - previous.frozen_score,
      epoch: previous.epoch,
      next_active: true,
      next_frozen_score: nextScore,
    };
  }
  if (previous.score_active && !nextActive) {
    return {
      delta: -previous.frozen_score,
      epoch: previous.epoch,
      next_active: false,
      next_frozen_score: previous.frozen_score,
    };
  }
  if (!previous.score_active && nextActive) {
    return {
      delta: nextScore,
      epoch: previous.epoch + 1,
      next_active: true,
      next_frozen_score: nextScore,
    };
  }
  return {
    delta: 0,
    epoch: previous.epoch,
    next_active: false,
    next_frozen_score: previous.frozen_score,
  };
}

export function decideQuestScoreSnapshot(input: {
  previous_payload_hash?: string;
  previous_transition_version?: number;
  incoming_payload_hash: string;
  incoming_transition_version?: number;
  incoming_authoritative: boolean;
}): QuestScoreSnapshotDecision {
  if (!input.previous_payload_hash) return 'apply';
  if (input.previous_payload_hash === input.incoming_payload_hash) {
    return 'duplicate';
  }
  const previousVersion = Number(input.previous_transition_version);
  const incomingVersion = Number(input.incoming_transition_version);
  const hasPreviousVersion =
    Number.isInteger(previousVersion) && previousVersion > 0;
  const hasIncomingVersion =
    Number.isInteger(incomingVersion) && incomingVersion > 0;
  if (hasPreviousVersion && hasIncomingVersion) {
    if (incomingVersion < previousVersion) return 'stale';
    if (incomingVersion === previousVersion) return 'version_conflict';
    return 'apply';
  }
  return input.incoming_authoritative ? 'apply' : 'ordering_ambiguous';
}

export function questScoreComputationStrategy(input: {
  previous:
    | {
        score_input_hash?: string;
        fx_currency: string;
        fx_rate_to_thb: number;
        score_conversion_at?: Date;
      }
    | null
    | undefined;
  score_input_hash: string;
  currency: string;
  conversion_at: Date;
}): QuestScoreComputationStrategy {
  if (input.previous?.score_input_hash === input.score_input_hash) {
    return 'reuse_score';
  }
  if (
    input.previous &&
    input.previous.fx_currency === input.currency &&
    input.previous.fx_rate_to_thb > 0 &&
    input.previous.score_conversion_at?.getTime() ===
      input.conversion_at.getTime()
  ) {
    return 'reuse_fx';
  }
  return 'quote_fx';
}

export function stableScorePayloadHash(value: Record<string, unknown>): string {
  return createHash('sha256')
    .update(JSON.stringify(stable(value)))
    .digest('hex');
}

function result(
  classification: QuestScoreClassification,
  normalizedStatus: string,
  reason: string,
  scoreActive = false,
): QuestScoreClassificationResult {
  return {
    classification,
    normalized_status: normalizedStatus,
    score_active: scoreActive,
    reason,
  };
}

function asDate(value: unknown): Date | null {
  const date = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(date.getTime()) ? null : date;
}

function isObjectIdLike(value: unknown): boolean {
  return /^[a-f0-9]{24}$/i.test(String(value ?? ''));
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stable(child)]),
    );
  }
  return value;
}
