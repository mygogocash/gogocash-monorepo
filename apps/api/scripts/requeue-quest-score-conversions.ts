/**
 * requeue-quest-score-conversions: put a quest's never-scored purchases back
 * in front of the provisional-score gap scan (#3490 stage 3).
 *
 * WHY. A quest switched onto tracked_pending_v1 after its month began only
 * scores purchases that change after the switch: the 60-second gap scan reads
 * conversions by `updatedAt`. Purchases that landed earlier and have not
 * changed since stay off the board. This script finds every purchase inside
 * the quest's scoring window that has NO score job for the quest yet, and
 * stamps its `updatedAt` with the database clock ($currentDate). The running
 * services then score them exactly as they score live traffic. Nothing else
 * is written, and no score is computed here.
 *
 * SELECTS only rows the scorer would count, by the scorer's own rule
 * (classifyQuestScoreCandidate). Prize payouts, zero sales, rows with no
 * member, rejected and flagged rows gain nothing from a bump, so they are left
 * untouched and reported under `skipped_unscorable`.
 *
 * SAFE TO REPEAT. A purchase that already has a job is never selected, and the
 * job key does not include `updatedAt`, so a repeat creates no duplicate.
 *
 * REFUSES unless stage 1 is proven: the quest passes the worker's own config
 * check and is `live`, the arrival grace has more than an hour left, the
 * worker has already completed jobs for this quest, none was quarantined for a
 * quest-wide reason (a bump cannot revive those), and the gap scan ran a
 * healthy tick within the last ten minutes. During an apply run it pauses
 * after every batch, then stops if the count of any quarantine code other
 * than missing_user_attribution grew (a new code or more of an existing one,
 * from this run or from live traffic: each is a purchase lost for the month),
 * or if the batch it just bumped never became score jobs. After the last
 * batch it pauses once more and reports the same two checks as
 * `after_run_check`; an apply that is not clean exits 1.
 *
 * SIDE EFFECTS TO KNOW. Bumped rows look "just changed" to anything else that
 * reads `updatedAt`:
 *   - Pending/failed referral-bonus rows with no retry time drop out of the
 *     06:00 digest and the admin owed list for three days
 *     (`targets_referral_watch`).
 *   - Any bumped row with a referral mark counts as "records written" for the
 *     nightly referral heartbeat, so the next morning's healthy signal proves
 *     nothing; check the payout job directly that day
 *     (`targets_referral_marked`).
 *   - Non-THB purchases are scored through a live FX quote, and a failed quote
 *     loses the purchase (`targets_non_thb`).
 *
 * RUN IN PRODUCTION. Production Mongo is reachable only from inside the
 * deployed service, whose image has no npm and keeps its code read-only. This
 * file imports only mongoose, schema modules and two pure scoring-rule modules
 * that every build since a850035f6 ships, so it runs there as one copied file:
 *   1. `railway ssh` into gogocash-api and write this file to
 *      /app/apps/api/.e2e/requeue-quest-score-conversions.ts, the one folder
 *      under apps/api the service user can write (`../src` resolves from it).
 *      Check it arrived whole (`wc -l` against the repo copy).
 *   2. Dry run:
 *        cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs \
 *          .e2e/requeue-quest-score-conversions.ts --quest=<24hex>
 *   3. Apply: the same line plus `--apply --confirm-target=<hosts>/<database>`
 *      (the dry run prints the exact value). Run it under nohup with its
 *      output in a file, so the report survives a dropped session; a re-run
 *      after an interruption is safe.
 *   Optional: --batch-size=<1-500, default 200> --pause-seconds=<120-3600,
 *   default 150>.
 * Elsewhere (a machine with npm that can reach the database):
 *   npm run requeue:quest-score:dry -- --quest=<24hex>
 *   npm run requeue:quest-score -- --quest=<24hex> --apply --confirm-target=...
 *
 * Afterwards, re-run the dry run. `targets` falling to 0 only proves the
 * services saw the rows; compare `jobs.by_status.completed` and
 * `jobs.quarantined_by_code` with the pre-run dry run to see they were
 * scored, and `members_on_board` should rise.
 */
import mongoose, { Types, type Connection } from 'mongoose';

import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import { resolveEconomicsEpoch } from '../src/quest-provisional-score/quest-economics-snapshot';
import { classifyQuestScoreCandidate } from '../src/quest-provisional-score/quest-provisional-score.policy';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobSchema,
} from '../src/quest-provisional-score/schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from '../src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionSchema,
} from '../src/quest-provisional-score/schemas/quest-user-score-projection.schema';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';

export type RequeueOptions = {
  questId: string;
  apply: boolean;
  confirmTarget?: string;
  batchSize: number;
  pauseSeconds: number;
};

/**
 * The production gap scan reads at most 500 conversions per 60s tick and only
 * re-applies its 2-minute overlap after a short tick, so a batch larger than
 * one tick can leave rows behind the checkpoint.
 */
const MAX_BATCH_SIZE = 500;
const DEFAULT_BATCH_SIZE = 200;
/**
 * Two gap-scan ticks: the next tick can start just under a minute after a
 * bump and may spill into the one after, and the worker then needs a few
 * seconds per batch. Only then can the checks after a pause see the batch.
 */
const MIN_PAUSE_SECONDS = 120;
const DEFAULT_PAUSE_SECONDS = 150;
/** An hour; far longer adds nothing, and past ~24.8 days timers fire at once. */
const MAX_PAUSE_SECONDS = 3600;

const TAG = '[requeue-quest-score-conversions]';

const QUEST_SCORE_POLICY = 'tracked_pending_v1';
const GRACE_SAFETY_MS = 60 * 60_000;
/** Ten missed 60-second ticks: the scanner is stopped, not merely busy. */
const GAP_SCAN_STALE_MS = 10 * 60_000;

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const WHOLE_NUMBER = /^\d+$/;

const VALUE_FLAGS = new Set([
  'quest',
  'confirm-target',
  'batch-size',
  'pause-seconds',
]);
const SWITCHES = new Set(['apply', 'dry-run']);
const ACCEPTED_FLAGS =
  '--quest=<24-hex id>, --dry-run, --apply, --confirm-target=<hosts>/<db>, --batch-size=<n>, --pause-seconds=<n>';

/**
 * Every argument must be a known `--name=value` or switch: a space-separated
 * `--batch-size 300` would otherwise be skipped and the default used without
 * a word. Values are never echoed, because a pasted URI can carry a password.
 */
function assertKnownArgs(argv: readonly string[]): void {
  for (const arg of argv) {
    const match = /^--([a-z-]+)(=[\s\S]*)?$/.exec(arg);
    const known =
      match !== null &&
      (match[2] === undefined
        ? SWITCHES.has(match[1])
        : VALUE_FLAGS.has(match[1]));
    if (!known) {
      const shown = match ? `--${match[1]}` : '<value hidden>';
      throw new Error(
        `Unrecognised argument "${shown}". Accepted: ${ACCEPTED_FLAGS}.`,
      );
    }
  }
}

function optionValue(
  argv: readonly string[],
  name: string,
): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function parseBatchSize(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_BATCH_SIZE;
  const value = WHOLE_NUMBER.test(raw) ? Number(raw) : NaN;
  if (!(value >= 1 && value <= MAX_BATCH_SIZE)) {
    throw new Error(
      `--batch-size must be a whole number from 1 to ${MAX_BATCH_SIZE}.`,
    );
  }
  return value;
}

function parsePauseSeconds(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PAUSE_SECONDS;
  const value = WHOLE_NUMBER.test(raw) ? Number(raw) : NaN;
  if (!(value >= MIN_PAUSE_SECONDS && value <= MAX_PAUSE_SECONDS)) {
    throw new Error(
      `--pause-seconds must be a whole number from ${MIN_PAUSE_SECONDS} to ${MAX_PAUSE_SECONDS}.`,
    );
  }
  return value;
}

export type QuestScoringDoc = {
  policy?: unknown;
  state?: unknown;
  projection_version?: unknown;
  window_start_at?: unknown;
  window_end_exclusive_at?: unknown;
  arrival_grace_end_at?: unknown;
  frozen_at?: unknown;
  economics_epoch?: unknown;
};

export type ReadinessInput = {
  quest: { provisional_scoring?: QuestScoringDoc | null } | null;
  /** Jobs the worker finished for this quest: proof it accepts the quest. */
  completedJobs: number;
  /** Jobs quarantined for a reason that hits every job of the quest. */
  questLevelQuarantines: number;
  /** The conversion gap-scan lease; null when no tick has ever run. */
  gapScan: { lastTickAt: Date | null; lastErrorCode: string | null } | null;
  now: Date;
};

export type QuestScoreWindow = {
  start: Date;
  endExclusive: Date;
  graceEnd: Date;
  projectionVersion: number;
};

export type Readiness = {
  reasons: string[];
  window: QuestScoreWindow | null;
};

function isDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

const SCORING_STATES = new Set(['shadow', 'live', 'frozen']);

/**
 * The worker's own admission rules (assertQuestConfig in
 * quest-provisional-score.service.ts): real BSON dates, start < end < grace,
 * projection_version a whole number >= 1, a known state, frozen_at present
 * exactly when frozen, and a readable economics_epoch. The worker quarantines
 * every job of a quest that fails them, so this tool must not feed one.
 */
function scoreWindow(scoring: QuestScoringDoc): QuestScoreWindow | null {
  const start = scoring.window_start_at;
  const endExclusive = scoring.window_end_exclusive_at;
  const graceEnd = scoring.arrival_grace_end_at;
  const projectionVersion = scoring.projection_version;
  if (!isDate(start) || !isDate(endExclusive) || !isDate(graceEnd)) {
    return null;
  }
  if (!(start < endExclusive && endExclusive < graceEnd)) return null;
  if (
    typeof projectionVersion !== 'number' ||
    !Number.isSafeInteger(projectionVersion) ||
    projectionVersion < 1
  ) {
    return null;
  }
  if (!SCORING_STATES.has(String(scoring.state))) return null;
  if ((scoring.state === 'frozen') !== scoring.frozen_at instanceof Date) {
    return null;
  }
  if (resolveEconomicsEpoch(scoring.economics_epoch) === null) return null;
  return { start, endExclusive, graceEnd, projectionVersion };
}

export function assessRequeueReadiness(input: ReadinessInput): Readiness {
  if (!input.quest) return { reasons: ['quest_not_found'], window: null };
  const scoring = input.quest.provisional_scoring;
  if (!scoring || scoring.policy !== QUEST_SCORE_POLICY) {
    return { reasons: ['quest_not_on_tracked_pending_scoring'], window: null };
  }
  const window = scoreWindow(scoring);
  if (!window) return { reasons: ['invalid_scoring_window'], window: null };

  // From here the window is trustworthy, so it is reported even when the run
  // is refused: a dry run should still size the job before stage 1 settles.
  const reasons: string[] = [];
  // Only `live` is served. A shadow quest is scored but never shown, and a
  // frozen one no longer accepts observations.
  if (scoring.state !== 'live') reasons.push('quest_scoring_not_live');
  // The gap scan records the bump time as the observation time, and the
  // coordinator only enqueues while grace > observation. Leave a margin so the
  // last batch is not refused as grace_closed.
  if (input.now.getTime() >= window.graceEnd.getTime() - GRACE_SAFETY_MS) {
    reasons.push('arrival_grace_closing');
  }
  // Proof the running services accept this quest: the worker has already
  // scored live purchases for it. Without that, a bump only feeds a pipeline
  // that may be refusing the quest.
  if (input.completedJobs === 0) reasons.push('no_completed_score_jobs_yet');
  // These come from the quest, not from one purchase: a process still on the
  // old allowlist, a broken config, or the score mode switched off. Every job
  // they hit is final (the worker never retries a quarantine, and a bump
  // re-derives the same job key), so stop until someone decides how to
  // recover those purchases.
  if (input.questLevelQuarantines > 0) {
    reasons.push('quest_quarantines_present');
  }
  // The bump does nothing on its own; the 60-second gap scan does the work.
  // Liveness is the tick itself (each tick stamps the lease's expires_at),
  // not last_completed_at: after a full 500-row tick that is the 500th row's
  // updatedAt, so it trails a healthy scanner working through a backlog.
  const lastTick = input.gapScan?.lastTickAt;
  if (
    !lastTick ||
    input.now.getTime() - lastTick.getTime() > GAP_SCAN_STALE_MS
  ) {
    reasons.push('gap_scan_not_running');
  } else if (input.gapScan?.lastErrorCode) {
    // A successful tick clears the code, so this is the latest tick failing.
    reasons.push('gap_scan_failing');
  }
  return { reasons, window };
}

/** The same half-open window the coordinator admits a purchase into. */
export function conversionWindowFilter(
  window: Pick<QuestScoreWindow, 'start' | 'endExclusive'>,
): Record<string, unknown> {
  return {
    datetime_conversion: { $gte: window.start, $lt: window.endExclusive },
  };
}

/**
 * Compare-and-set on the run start: a row re-touched by ingest after the run
 * began has already been put in front of the scanner, so it is left alone. A
 * row with no `updatedAt` at all (`null` matches a missing field too) is
 * bumped, or `targets` would never reach 0.
 */
export function bumpFilter<Id>(
  ids: readonly Id[],
  runStartedAt: Date,
): Record<string, unknown> {
  return {
    _id: { $in: [...ids] },
    $or: [{ updatedAt: { $lt: runStartedAt } }, { updatedAt: null }],
  };
}

export type WindowConversion = {
  _id: unknown;
  conversion_status?: unknown;
  datetime_conversion?: unknown;
  user_id?: unknown;
  sale_amount?: unknown;
  payout?: unknown;
  currency?: unknown;
  flagged?: unknown;
  flag_reason?: unknown;
  quest_synthetic_reward?: unknown;
  referral_bonus_dispatch_status?: unknown;
  referral_bonus_dispatch_next_attempt_at?: unknown;
};

export type JobStatusCount = {
  status: string;
  last_error_code: string | null;
  count: number;
};

export type GapScanLease = {
  /** Stamped by every tick: its start once it checkpoints or fails. */
  expires_at: Date | null;
  /** The scan's watermark, used here only to report the lag. */
  last_completed_at: Date | null;
  last_error_code: string | null;
};

export type RequeueDeps = {
  loadQuest(): Promise<ReadinessInput['quest']>;
  jobStatusCounts(): Promise<JobStatusCount[]>;
  jobbedConversionIds(): Promise<unknown[]>;
  /** Score jobs for this quest whose conversion is one of `ids`. */
  jobsForConversions(ids: readonly unknown[]): Promise<number>;
  gapScanLease(): Promise<GapScanLease | null>;
  windowConversions(
    filter: Record<string, unknown>,
  ): Promise<WindowConversion[]>;
  projectionsWithScore(projectionVersion: number): Promise<number>;
  bump(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matched: number; modified: number }>;
  sleep(ms: number): Promise<void>;
  now(): Date;
  log(line: string): void;
};

export type RequeueReport = {
  mode: 'dry-run' | 'apply';
  quest_id: string;
  ready: boolean;
  refusals: string[];
  window: {
    start: Date;
    end_exclusive: Date;
    grace_end: Date;
    projection_version: number;
  } | null;
  jobs: {
    total: number;
    by_status: Record<string, number>;
    quarantined_by_code: Record<string, number>;
  };
  /** Rows the live board serves: projections with a score above zero. */
  members_on_board: number | null;
  purchases_in_window: number;
  already_queued: number;
  targets: number;
  /**
   * In-window rows with no job that the scorer could never count, by the
   * scorer's own classification (synthetic prize payouts, invalid_amount,
   * unlinked, terminal, quarantined for a flag, ...). Never bumped.
   */
  skipped_unscorable: Record<string, number>;
  targets_by_status: Record<string, number>;
  /**
   * Pending or failed referral-bonus rows with no retry time. The referral
   * debt watch reads updatedAt as their "stuck" clock, so a bump hides them
   * from the 06:00 digest and the admin owed list for three days. Read that
   * digest before applying.
   */
  targets_referral_watch: number;
  /**
   * Targets with any referral mark. Each one counts as "records written" for
   * the nightly referral heartbeat, so the next morning's healthy signal
   * proves nothing.
   */
  targets_referral_marked: number;
  /** Scored through a live FX quote; a failed quote loses the purchase. */
  targets_non_thb: number;
  /** How far the gap scan's watermark trails the run start, in seconds. */
  gap_scan_lag_seconds: number | null;
  bumped: { batches: number; matched: number; modified: number } | null;
  /**
   * Why an apply run ended before its last batch: `new_quarantines`,
   * `bumped_rows_not_enqueued` or `arrival_grace_closing`. Re-run once fixed.
   */
  stopped_early: string | null;
  /**
   * The same checks one pause after the last batch: `clean`,
   * `new_quarantines` or `last_batch_not_enqueued`. Null when nothing ran.
   */
  after_run_check: string | null;
  /** Quarantine growth per code since the run began (apply only). */
  quarantines_added_during_run: Record<string, number> | null;
};

/**
 * Stamp the row "changed now". The gap scan reads rows stamped after its
 * checkpoint, which after a quiet tick trails the worker's own clock by two
 * minutes. $currentDate takes the time from the database server, which runs
 * on Railway like the worker; a time computed by whatever machine runs this
 * script could sit far enough behind to land under the checkpoint and never
 * be read.
 */
const BUMP_UPDATE = { $currentDate: { updatedAt: true } } as const;

/** Quarantine codes raised by the quest's config, not by one purchase. */
const QUEST_LEVEL_QUARANTINES = new Set([
  'quest_not_policy_allowlisted',
  'invalid_quest_score_window',
  'quest_not_found',
  'score_mode_off',
]);
/**
 * The one per-purchase quarantine live traffic produces routinely: a member
 * with no account. Any other new quarantine during a run is a purchase lost
 * for the month, so the run stops.
 */
const ROUTINE_QUARANTINES = new Set(['missing_user_attribution']);
const REFERRAL_WATCH_STATUSES = new Set(['pending', 'failed']);

/** The scorer's own normalisation (quest-provisional-score.service.ts). */
function scoredCurrency(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/**
 * What the scorer would make of this row if the gap scan observed it at
 * `observedAt`. Only `eligible` rows can reach the board.
 */
function scoreClassification(
  row: WindowConversion,
  window: QuestScoreWindow,
  observedAt: Date,
): string {
  return classifyQuestScoreCandidate(
    {
      status: row.conversion_status,
      conversion_at: row.datetime_conversion,
      observed_at: observedAt,
      user_id: row.user_id,
      sale_amount: row.sale_amount,
      payout: row.payout,
      flagged: row.flagged,
      flag_reason: row.flag_reason,
      synthetic: row.quest_synthetic_reward,
    },
    {
      window_start_at: window.start,
      window_end_exclusive_at: window.endExclusive,
      arrival_grace_end_at: window.graceEnd,
    },
  ).classification;
}

function countBy<T>(rows: readonly T[], key: (row: T) => string) {
  const counts: Record<string, number> = {};
  for (const row of rows) counts[key(row)] = (counts[key(row)] ?? 0) + 1;
  return counts;
}

function jobSummary(rows: readonly JobStatusCount[]): RequeueReport['jobs'] {
  const byStatus: Record<string, number> = {};
  const quarantinedByCode: Record<string, number> = {};
  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + row.count;
    if (row.status === 'quarantined') {
      const code = row.last_error_code ?? 'unknown';
      quarantinedByCode[code] = (quarantinedByCode[code] ?? 0) + row.count;
    }
  }
  return {
    total: rows.reduce((sum, row) => sum + row.count, 0),
    by_status: byStatus,
    quarantined_by_code: quarantinedByCode,
  };
}

function targetBreakdown(targets: readonly WindowConversion[]) {
  return {
    targets_by_status: countBy(targets, (row) =>
      String(row.conversion_status ?? 'missing'),
    ),
    targets_referral_watch: targets.filter(
      (row) =>
        REFERRAL_WATCH_STATUSES.has(
          String(row.referral_bonus_dispatch_status),
        ) && row.referral_bonus_dispatch_next_attempt_at == null,
    ).length,
    targets_referral_marked: targets.filter(
      (row) => row.referral_bonus_dispatch_status != null,
    ).length,
    targets_non_thb: targets.filter(
      (row) => scoredCurrency(row.currency) !== 'THB',
    ).length,
  };
}

function chunk<T>(rows: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < rows.length; index += size) {
    batches.push(rows.slice(index, index + size));
  }
  return batches;
}

/** Growth per quarantine code since the run began; only codes that grew. */
function quarantinesAdded(
  before: Record<string, number>,
  after: Record<string, number>,
): Record<string, number> {
  const added: Record<string, number> = {};
  for (const [code, count] of Object.entries(after)) {
    const delta = count - (before[code] ?? 0);
    if (delta > 0) added[code] = delta;
  }
  return added;
}

type BatchRun = {
  totals: NonNullable<RequeueReport['bumped']>;
  added: Record<string, number>;
  stoppedEarly: string | null;
  afterRunCheck: string | null;
};

async function bumpInBatches(
  deps: RequeueDeps,
  options: RequeueOptions,
  targets: readonly WindowConversion[],
  runStartedAt: Date,
  window: QuestScoreWindow,
  quarantinesAtStart: Record<string, number>,
): Promise<BatchRun> {
  const totals = { batches: 0, matched: 0, modified: 0 };
  let added: Record<string, number> = {};
  let previous: { ids: unknown[]; modified: number } | null = null;
  const batches = chunk(
    targets.map((row) => row._id),
    options.batchSize,
  );

  // After a pause the services have had two ticks to turn the previous batch
  // into jobs and score them. Any growth in a non-routine quarantine code (an
  // FX quote that failed, a conflict) is a purchase lost for the month, and a
  // batch that produced no job at all means the services are not admitting
  // the quest. Either way, stop so someone can look before more follow.
  const settle = async (): Promise<
    'new_quarantines' | 'bumped_rows_not_enqueued' | null
  > => {
    await deps.sleep(options.pauseSeconds * 1000);
    added = quarantinesAdded(
      quarantinesAtStart,
      jobSummary(await deps.jobStatusCounts()).quarantined_by_code,
    );
    if (Object.keys(added).some((code) => !ROUTINE_QUARANTINES.has(code))) {
      return 'new_quarantines';
    }
    if (
      previous &&
      previous.modified > 0 &&
      (await deps.jobsForConversions(previous.ids)) === 0
    ) {
      return 'bumped_rows_not_enqueued';
    }
    return null;
  };
  const stop = (stoppedEarly: string): BatchRun => ({
    totals,
    added,
    stoppedEarly,
    afterRunCheck: null,
  });

  for (const [index, ids] of batches.entries()) {
    if (index > 0) {
      const problem = await settle();
      if (problem) return stop(problem);
    }
    // A long run can cross the grace margin; a batch stamped after it would
    // be refused as grace_closed, so stop and report instead.
    if (deps.now().getTime() >= window.graceEnd.getTime() - GRACE_SAFETY_MS) {
      return stop('arrival_grace_closing');
    }
    const result = await deps.bump(bumpFilter(ids, runStartedAt), BUMP_UPDATE);
    totals.batches += 1;
    totals.matched += result.matched;
    totals.modified += result.modified;
    previous = { ids, modified: result.modified };
    deps.log(
      `${TAG} batch ${index + 1}/${batches.length}: matched=${result.matched} modified=${result.modified} (total modified=${totals.modified})`,
    );
  }
  // Nothing follows the last batch, so this cannot prevent a loss; it stops a
  // run whose final batch went wrong from looking clean.
  const problem = batches.length > 0 ? await settle() : null;
  return {
    totals,
    added,
    stoppedEarly: null,
    afterRunCheck:
      problem === 'bumped_rows_not_enqueued'
        ? 'last_batch_not_enqueued'
        : (problem ?? 'clean'),
  };
}

export async function runRequeue(
  deps: RequeueDeps,
  options: RequeueOptions,
): Promise<RequeueReport> {
  const runStartedAt = deps.now();
  const jobs = jobSummary(await deps.jobStatusCounts());
  const lease = await deps.gapScanLease();
  const readiness = assessRequeueReadiness({
    quest: await deps.loadQuest(),
    completedJobs: jobs.by_status.completed ?? 0,
    questLevelQuarantines: Object.entries(jobs.quarantined_by_code)
      .filter(([code]) => QUEST_LEVEL_QUARANTINES.has(code))
      .reduce((sum, [, count]) => sum + count, 0),
    gapScan: lease && {
      lastTickAt: lease.expires_at,
      lastErrorCode: lease.last_error_code,
    },
    now: runStartedAt,
  });

  const window = readiness.window;
  let purchases: WindowConversion[] = [];
  let alreadyQueued = 0;
  const targets: WindowConversion[] = [];
  const skipped: Record<string, number> = {};
  if (window) {
    purchases = await deps.windowConversions(conversionWindowFilter(window));
    // A purchase with any job for this quest has already been seen by the
    // running services; only the never-observed rest needs a nudge.
    const queued = new Set((await deps.jobbedConversionIds()).map(String));
    for (const row of purchases) {
      if (queued.has(String(row._id))) {
        alreadyQueued += 1;
        continue;
      }
      // Observed at the bump, as the gap scan will see it. A row the scorer
      // can never count gains nothing from a bump and is only touched.
      const classification = scoreClassification(row, window, runStartedAt);
      if (classification === 'eligible') targets.push(row);
      else skipped[classification] = (skipped[classification] ?? 0) + 1;
    }
  }

  const run =
    options.apply && readiness.reasons.length === 0 && window
      ? await bumpInBatches(
          deps,
          options,
          targets,
          runStartedAt,
          window,
          jobs.quarantined_by_code,
        )
      : null;
  return {
    mode: options.apply ? 'apply' : 'dry-run',
    quest_id: options.questId,
    ready: readiness.reasons.length === 0,
    refusals: readiness.reasons,
    window: window && {
      start: window.start,
      end_exclusive: window.endExclusive,
      grace_end: window.graceEnd,
      projection_version: window.projectionVersion,
    },
    jobs,
    members_on_board: window
      ? await deps.projectionsWithScore(window.projectionVersion)
      : null,
    purchases_in_window: purchases.length,
    already_queued: alreadyQueued,
    skipped_unscorable: skipped,
    targets: targets.length,
    ...targetBreakdown(targets),
    gap_scan_lag_seconds: lease?.last_completed_at
      ? Math.round(
          (runStartedAt.getTime() - lease.last_completed_at.getTime()) / 1000,
        )
      : null,
    bumped: run?.totals ?? null,
    stopped_early: run?.stoppedEarly ?? null,
    after_run_check: run?.afterRunCheck ?? null,
    quarantines_added_during_run: run?.added ?? null,
  };
}

/**
 * Host(s) + database from the URI, credentials stripped so the target can be
 * echoed and confirmed without leaking a password. Same rule as the repo's
 * other guarded scripts (e.g. migrate-conversion-paid-status.ts).
 */
function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const scheme = /^mongodb(?:\+srv)?:\/\/([\s\S]*)$/i.exec(uri.trim());
  // Everything up to the last '@' goes, so a password holding an unencoded
  // '/', '?' or '@' can never end up in the hosts that get echoed.
  const rest = scheme ? scheme[1].slice(scheme[1].lastIndexOf('@') + 1) : '';
  const match = /^([^/?]+)(?:\/([^?]*))?/.exec(rest);
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts: match[1].toLowerCase(), database: database || null };
}

/**
 * Host-qualified on purpose: a bare database name is satisfied by any cluster
 * that happens to use it, so staging and production would confirm alike.
 */
export function assertApplyTarget(
  uri: string,
  confirmTarget: string | undefined,
): { hosts: string; database: string } {
  const { hosts, database } = sanitizedMongoTarget(uri);
  // Without a database the driver silently uses `test`, and a confirmation
  // naming that default would "pass" while pointing somewhere unintended.
  if (!database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name.',
    );
  }
  const expected = `${hosts}/${database}`;
  if (confirmTarget !== expected) {
    throw new Error(`Apply requires --confirm-target=${expected}.`);
  }
  return { hosts, database };
}

export function parseRequeueArgs(argv: readonly string[]): RequeueOptions {
  assertKnownArgs(argv);
  const questId = optionValue(argv, 'quest');
  if (!questId || !OBJECT_ID.test(questId)) {
    throw new Error('--quest=<24-hex quest id> is required.');
  }
  return {
    questId: questId.toLowerCase(),
    // --dry-run beats --apply: a stray --apply in a copied command must not
    // turn a rehearsal into a production write.
    apply: argv.includes('--apply') && !argv.includes('--dry-run'),
    confirmTarget: optionValue(argv, 'confirm-target'),
    batchSize: parseBatchSize(optionValue(argv, 'batch-size')),
    pauseSeconds: parsePauseSeconds(optionValue(argv, 'pause-seconds')),
  };
}

export type RunPlan = {
  options: RequeueOptions;
  uri: string;
  /** What this run reads, credentials stripped; printed in every mode. */
  target: string;
  /** The --confirm-target value an apply needs, or null if none can pass. */
  confirmTarget: string | null;
  /** Set for an apply that passed its confirmation; checked after connect. */
  applyTarget: { hosts: string; database: string } | null;
};

/** Everything main() decides before it connects. */
export function prepareRun(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): RunPlan {
  const rawStore = String(env.DATA_STORE ?? '')
    .trim()
    .toLowerCase();
  if (rawStore === 'postgres') {
    throw new Error(
      'DATA_STORE=postgres is not supported yet for requeue-quest-score-conversions — QuestProvisionalScore worker and queue projections are still Mongo-only (pending Wave 3E). Failing closed.',
    );
  }
  if (rawStore && rawStore !== 'mongo') {
    throw new Error('DATA_STORE must be "mongo" or "postgres".');
  }
  const options = parseRequeueArgs(argv);
  const uri = env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const { hosts, database } = sanitizedMongoTarget(uri);
  return {
    options,
    uri,
    target: `${hosts}/${database ?? '<no database: --apply will refuse>'}`,
    confirmTarget: database ? `${hosts}/${database}` : null,
    applyTarget: options.apply
      ? assertApplyTarget(uri, options.confirmTarget)
      : null,
  };
}

export function assertConnectedDatabase(
  connectedName: string,
  applyTarget: RunPlan['applyTarget'],
): void {
  if (applyTarget && connectedName !== applyTarget.database) {
    throw new Error(
      'Connected database does not match the explicit MONGO_URI database.',
    );
  }
}

/** Driver errors can quote the whole URI; never print a password. */
export function redactMongoUri(
  message: string,
  uri: string | undefined,
): string {
  const withoutUri = uri ? message.split(uri).join('<MONGO_URI>') : message;
  return withoutUri.replace(
    /(mongodb(?:\+srv)?:\/\/)[^\s"']*@/gi,
    '$1<redacted>@',
  );
}

/** An apply that was refused, stopped early or ended badly exits 1. */
export function exitCodeFor(
  report: Pick<
    RequeueReport,
    'mode' | 'ready' | 'stopped_early' | 'after_run_check'
  >,
): 0 | 1 {
  if (report.mode !== 'apply') return 0;
  const clean =
    report.ready &&
    report.stopped_early === null &&
    (report.after_run_check === null || report.after_run_check === 'clean');
  return clean ? 0 : 1;
}

/**
 * The coordinator's conversion gap-scan lease. Mirrored here rather than
 * imported so this file stays loadable in older deployed builds; the spec
 * pins it to the coordinator's value.
 */
export const GAP_SCAN_LEASE_KEY = 'quest-provisional-score:gap-scan:v1';

function modelOn<T>(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): mongoose.Model<T> {
  return (connection.models[name] ??
    connection.model(name, schema)) as mongoose.Model<T>;
}

/** The database half of RequeueDeps, on one quest. */
export function createRequeueDeps(
  connection: Connection,
  questId: string,
): RequeueDeps {
  const questOid = new Types.ObjectId(questId);
  const quests = modelOn<Quest>(connection, Quest.name, QuestSchema);
  const conversions = modelOn<Conversion>(
    connection,
    Conversion.name,
    ConversionSchema,
  );
  const jobs = modelOn<QuestProvisionalScoreJob>(
    connection,
    QuestProvisionalScoreJob.name,
    QuestProvisionalScoreJobSchema,
  );
  const leases = modelOn<QuestProvisionalScoreLease>(
    connection,
    QuestProvisionalScoreLease.name,
    QuestProvisionalScoreLeaseSchema,
  );
  const projections = modelOn<QuestUserScoreProjection>(
    connection,
    QuestUserScoreProjection.name,
    QuestUserScoreProjectionSchema,
  );

  return {
    loadQuest: async () =>
      (await quests
        .findById(questOid)
        .select({ provisional_scoring: 1 })
        .lean()) as ReadinessInput['quest'],
    jobStatusCounts: async () => {
      const rows = await jobs.aggregate<{
        _id: { status: string; code?: string | null };
        count: number;
      }>([
        { $match: { quest_id: questOid } },
        {
          $group: {
            _id: { status: '$status', code: '$last_error_code' },
            count: { $sum: 1 },
          },
        },
      ]);
      return rows.map((row) => ({
        status: row._id.status,
        last_error_code: row._id.code ?? null,
        count: row.count,
      }));
    },
    jobbedConversionIds: async () =>
      jobs.distinct('conversion_id', { quest_id: questOid }),
    jobsForConversions: async (ids) => {
      const filter: Record<string, unknown> = {
        quest_id: questOid,
        conversion_id: { $in: [...ids] },
      };
      return jobs.countDocuments(filter);
    },
    gapScanLease: async () => {
      const lease = (await leases
        .findOne({ lease_key: GAP_SCAN_LEASE_KEY })
        .select({ expires_at: 1, last_completed_at: 1, last_error_code: 1 })
        .lean()) as {
        expires_at?: Date | null;
        last_completed_at?: Date | null;
        last_error_code?: string | null;
      } | null;
      return (
        lease && {
          expires_at: lease.expires_at ?? null,
          last_completed_at: lease.last_completed_at ?? null,
          last_error_code: lease.last_error_code ?? null,
        }
      );
    },
    windowConversions: async (filter) =>
      (await conversions
        .find(filter)
        .select({
          _id: 1,
          conversion_status: 1,
          datetime_conversion: 1,
          user_id: 1,
          sale_amount: 1,
          payout: 1,
          currency: 1,
          flagged: 1,
          flag_reason: 1,
          quest_synthetic_reward: 1,
          referral_bonus_dispatch_status: 1,
          referral_bonus_dispatch_next_attempt_at: 1,
        })
        .sort({ _id: 1 })
        .lean()) as WindowConversion[],
    projectionsWithScore: async (projectionVersion) =>
      projections.countDocuments({
        quest_id: questOid,
        projection_version: projectionVersion,
        score: { $gt: 0 },
      }),
    bump: async (filter, update) => {
      const result = await conversions.updateMany(filter, update);
      return { matched: result.matchedCount, modified: result.modifiedCount };
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
    log: (line) => console.log(line),
  };
}

/**
 * Never build an index or a collection from this process; production
 * indexes are owned by the migrations.
 */
export const CONNECTION_OPTIONS = {
  autoIndex: false,
  autoCreate: false,
} as const;

async function main(): Promise<void> {
  const plan = prepareRun(process.argv.slice(2), process.env);
  const { options } = plan;
  console.log(
    `${TAG} quest=${options.questId} mode=${options.apply ? 'APPLY' : 'DRY RUN'} target=${plan.target}`,
  );
  const connection = await mongoose
    .createConnection(plan.uri, {
      appName: 'gogocash-script-requeue-quest-score-conversions',
      ...CONNECTION_OPTIONS,
    })
    .asPromise();
  try {
    assertConnectedDatabase(connection.name, plan.applyTarget);
    const report = await runRequeue(
      createRequeueDeps(connection, options.questId),
      options,
    );
    console.log(JSON.stringify(report, null, 2));
    if (!options.apply && plan.confirmTarget) {
      console.log(
        `${TAG} to apply, add: --apply --confirm-target=${plan.confirmTarget}`,
      );
    }
    process.exitCode = exitCodeFor(report);
  } finally {
    await connection.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${TAG} ${redactMongoUri(message, process.env.MONGO_URI)}`);
    process.exitCode = 1;
  });
}
