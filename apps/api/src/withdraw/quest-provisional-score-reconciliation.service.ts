import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { type ClientSession, Model, Types } from 'mongoose';
import { isSchedulerLockEnabled } from 'src/common/legacy-cron-gate';
import {
  type WriteFence,
  WriteFenceLostError,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import {
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
  provisionalScoreQuestIds,
  TRACKED_PENDING_POLICY,
} from 'src/quest-provisional-score/quest-provisional-score.policy';
import { Quest, QuestDocument } from 'src/point/schemas/quest.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseDocument,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { CURRENT_QUEST_SCORE_SCOPE } from 'src/tasks/quest-conversion-score-operator';

import { JobService } from './cronjob/job.service';
import { isInvolveReconciliationEnabled } from './involve-reconciliation-enabled';
import { Conversion, ConversionDocument } from './schemas/conversion.schema';

const RECONCILIATION_LEASE_KEY =
  'quest-provisional-score:authoritative-reconciliation:v1';
const RECONCILIATION_BATCH_SIZE = 10;
const RECONCILIATION_TICK_MS = 60_000;
const RECONCILIATION_LEASE_MS = 5 * 60_000;
const RECONCILIATION_CYCLE_INTERVAL_MS = 15 * 60_000;
const FALLBACK_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;
/** Server-side time limit on each lease fence check, as the scheduler lock's. */
const LEASE_FENCE_CALL_MS = 5_000;

type ReconciliationLease = {
  owner_token: string;
  reconciliation_cursor_id?: Types.ObjectId;
  reconciliation_high_water_id?: Types.ObjectId;
  last_reconciliation_at?: Date;
  backoff_until?: Date;
  backoff_attempts?: number;
};

type ReconciliationConversion = {
  _id: Types.ObjectId;
  conversion_id: number;
};

type ErrorShape = {
  code?: unknown;
  message?: unknown;
  status?: unknown;
  statusCode?: unknown;
  retryAfter?: unknown;
  retryAfterMs?: unknown;
  response?: {
    status?: unknown;
    headers?: unknown;
  };
  cause?: unknown;
};

@Injectable()
export class QuestProvisionalScoreReconciliationService {
  private readonly logger = new Logger(
    QuestProvisionalScoreReconciliationService.name,
  );

  constructor(
    @InjectModel(Quest.name)
    private readonly questModel: Model<QuestDocument>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(QuestProvisionalScoreLease.name)
    private readonly leaseModel: Model<QuestProvisionalScoreLeaseDocument>,
    private readonly jobService: JobService,
  ) {}

  @Interval(
    'quest-provisional-score-authoritative-reconciliation',
    RECONCILIATION_TICK_MS,
  )
  async scheduledReconciliation(): Promise<void> {
    await this.reconcileOnce();
  }

  async reconcileOnce(fixedNow?: Date): Promise<number> {
    const clock = () => (fixedNow ? new Date(fixedNow) : new Date());
    const startedAt = clock();
    if (!(await this.currentQuestIsEligible(startedAt))) return 0;

    const ownerToken = randomUUID();
    const lease = await this.acquireLease(ownerToken, startedAt);
    if (!lease) return 0;
    // #6358 Part 2 A4: built once, here, from the lease this run just took.
    const fence = isSchedulerLockEnabled()
      ? this.leaseFence(ownerToken, clock)
      : null;

    const windowStart = new Date(CURRENT_QUEST_SCORE_SCOPE.window_start_at);
    const windowEnd = new Date(
      CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
    );
    const graceEnd = new Date(CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at);
    let highWater = asObjectId(lease.reconciliation_high_water_id);
    let cursor = asObjectId(lease.reconciliation_cursor_id);

    if (!highWater) {
      const tail = await this.latestCandidate(windowStart, windowEnd);
      if (!tail) {
        await this.completeCycle(ownerToken, startedAt);
        return 0;
      }
      highWater = asObjectId(tail._id);
      if (
        !highWater ||
        !(await this.startCycle(ownerToken, highWater, startedAt))
      ) {
        return 0;
      }
      lease.backoff_attempts = 0;
      cursor = undefined;
    }

    const conversions = await this.candidates(
      windowStart,
      windowEnd,
      highWater,
      cursor,
    );
    if (conversions.length === 0) {
      await this.completeCycle(ownerToken, clock());
      return 0;
    }

    let processed = 0;
    for (const conversion of conversions) {
      const callAt = clock();
      if (!withinGrace(callAt)) {
        await this.markGraceClosedIncomplete(ownerToken, callAt);
        return processed;
      }
      if (!(await this.renewLease(ownerToken, callAt))) return processed;
      if (
        !Number.isSafeInteger(conversion.conversion_id) ||
        conversion.conversion_id < 1
      ) {
        await this.persistFailure(
          ownerToken,
          lease,
          new Error('invalid_provider_conversion_id'),
          callAt,
          graceEnd,
        );
        return processed;
      }

      try {
        const result = await runWithWriteFence(fence, () =>
          this.jobService.syncConversionByConversionId(
            String(conversion.conversion_id),
          ),
        );
        if (result.fetched !== 1) {
          throw new Error('authoritative_sync_result_not_unique');
        }
      } catch (error) {
        if (error instanceof WriteFenceLostError) {
          // Another runner took the lease and owns the cycle now. The
          // refused write committed nothing; the lease is not ours to
          // back off or checkpoint.
          this.logger.warn(
            'scheduler_fence_refused job=quest_provisional_score_reconciliation',
          );
          return processed;
        }
        await this.persistFailure(ownerToken, lease, error, callAt, graceEnd);
        return processed;
      }

      processed += 1;
      const checkpointed = await this.checkpoint(
        ownerToken,
        conversion._id,
        clock(),
      );
      if (!checkpointed) return processed;
      lease.backoff_attempts = 0;
    }

    const finishedAt = clock();
    if (!withinGrace(finishedAt)) {
      await this.markGraceClosedIncomplete(ownerToken, finishedAt);
    } else if (conversions.length < RECONCILIATION_BATCH_SIZE) {
      await this.completeCycle(ownerToken, finishedAt);
    } else {
      await this.releaseLease(ownerToken, finishedAt);
    }
    if (processed > 0) {
      this.logger.log(
        `quest_provisional_score_authoritative_reconciliation conversions=${processed}`,
      );
    }
    return processed;
  }

  private async currentQuestIsEligible(now: Date): Promise<boolean> {
    const mode = provisionalScoreMode();
    if (
      (mode !== 'shadow' && mode !== 'live') ||
      !provisionalScoreConsumerEnabled() ||
      !provisionalScoreQuestIds().has(CURRENT_QUEST_SCORE_SCOPE.quest_id) ||
      !withinGrace(now)
    ) {
      return false;
    }
    // #5211 (founder, 4 Nov 2026: "Yes, obey the switch"): one switch stops
    // every partner re-read, this one too. Checked after the checks above, so
    // a tick they skip logs nothing, and before the first read, so a stopped
    // tick reads, writes and asks Involve for nothing. Nothing is queued: the
    // first tick with the switch back on carries on where the lease left off.
    if (!isInvolveReconciliationEnabled()) {
      this.logger.warn(
        'quest_provisional_score_authoritative_reconciliation_skipped reason=involve_reconciliation_disabled',
      );
      return false;
    }

    const quest = await this.questModel
      .findOne({
        _id: new Types.ObjectId(CURRENT_QUEST_SCORE_SCOPE.quest_id),
        'provisional_scoring.policy': TRACKED_PENDING_POLICY,
        'provisional_scoring.state': { $in: ['shadow', 'live'] },
        'provisional_scoring.projection_version': 1,
        'provisional_scoring.window_start_at': new Date(
          CURRENT_QUEST_SCORE_SCOPE.window_start_at,
        ),
        'provisional_scoring.window_end_exclusive_at': new Date(
          CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
        ),
        'provisional_scoring.arrival_grace_end_at': new Date(
          CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at,
        ),
        'provisional_scoring.frozen_at': null,
      })
      .select('_id')
      .lean();
    return Boolean(quest);
  }

  private async acquireLease(
    ownerToken: string,
    now: Date,
  ): Promise<ReconciliationLease | null> {
    const cycleCutoff = new Date(
      now.getTime() - RECONCILIATION_CYCLE_INTERVAL_MS,
    );
    try {
      const lease = await this.leaseModel.findOneAndUpdate(
        {
          lease_key: RECONCILIATION_LEASE_KEY,
          $and: [
            {
              $or: [
                { expires_at: { $lte: now } },
                { expires_at: { $exists: false } },
              ],
            },
            {
              $or: [
                { backoff_until: { $lte: now } },
                { backoff_until: { $exists: false } },
              ],
            },
            {
              $or: [
                { reconciliation_high_water_id: { $exists: true } },
                { last_reconciliation_at: { $lte: cycleCutoff } },
                { last_reconciliation_at: { $exists: false } },
              ],
            },
          ],
        },
        {
          $setOnInsert: { lease_key: RECONCILIATION_LEASE_KEY },
          $set: {
            owner_token: ownerToken,
            expires_at: new Date(now.getTime() + RECONCILIATION_LEASE_MS),
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
      if (!lease || lease.owner_token !== ownerToken) return null;
      return lease as unknown as ReconciliationLease;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return null;
      throw error;
    }
  }

  private async latestCandidate(
    windowStart: Date,
    windowEnd: Date,
  ): Promise<ReconciliationConversion | null> {
    return this.conversionModel
      .findOne(this.candidateFilter(windowStart, windowEnd))
      .sort({ _id: -1 })
      .select('_id conversion_id')
      .lean<ReconciliationConversion | null>();
  }

  private async candidates(
    windowStart: Date,
    windowEnd: Date,
    highWater: Types.ObjectId,
    cursor?: Types.ObjectId,
  ): Promise<ReconciliationConversion[]> {
    return this.conversionModel
      .find({
        ...this.candidateFilter(windowStart, windowEnd),
        _id: {
          ...(cursor ? { $gt: cursor } : {}),
          $lte: highWater,
        },
      })
      .sort({ _id: 1 })
      .limit(RECONCILIATION_BATCH_SIZE)
      .select('_id conversion_id')
      .lean<ReconciliationConversion[]>();
  }

  private candidateFilter(
    windowStart: Date,
    windowEnd: Date,
  ): Record<string, unknown> {
    return {
      datetime_conversion: { $gte: windowStart, $lt: windowEnd },
      conversion_id: { $type: 'number', $gte: 1 },
      // Grace refresh is deliberately limited to unresolved provider states.
      // Approved/paid transitions keep using normal ingestion plus the gap scan.
      conversion_status: {
        $in: [
          'pending',
          'yet_to_consume',
          'yet-to-consume',
          'yet to consume',
          'yet_to_be_consumed',
          'yet to be consumed',
        ],
      },
      quest_synthetic_reward: { $ne: true },
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: null },
      ],
    };
  }

  private async startCycle(
    ownerToken: string,
    highWater: Types.ObjectId,
    now: Date,
  ): Promise<boolean> {
    const result = await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          reconciliation_high_water_id: highWater,
          expires_at: new Date(now.getTime() + RECONCILIATION_LEASE_MS),
          backoff_attempts: 0,
        },
        $unset: {
          reconciliation_cursor_id: 1,
          backoff_until: 1,
          last_error_code: 1,
        },
      },
    );
    return result.matchedCount === 1;
  }

  /**
   * #6358 Part 2 A4: the write fence of this run's own lease. This job does
   * not run under the scheduler lock (it does not check CRON_ENABLED), so
   * the conversion ingest checks the lease instead, through the same
   * `WriteFence` (A3, `currentWriteFence()`), and only when
   * SCHEDULER_LOCK_ENABLED is exactly `1`:
   * - `assertInSession`, the first write of each transaction the ingest
   *   opens: a compare-and-set on `{lease_key, owner_token}` that renews
   *   `expires_at` from the run's clock and raises `fenced_writes`, so it
   *   always changes the lease and a runner that takes the lease meanwhile
   *   conflicts with it (money-write skill, section 1, "A read is not a
   *   lock"). A miss throws `WriteFenceLostError` and the transaction
   *   aborts.
   * - `assertHeld`, one read of the same lease, before each write the legacy
   *   lifecycle makes outside a transaction.
   * Every take mints a new owner token (`reconcileOnce`), so the token alone
   * says whether another runner took the lease since this run did. A lease
   * that ran out but that nobody took is still this run's: the check passes
   * and renews it.
   */
  private leaseFence(ownerToken: string, clock: () => Date): WriteFence {
    const filter = Object.freeze({
      lease_key: RECONCILIATION_LEASE_KEY,
      owner_token: ownerToken,
    });
    return Object.freeze({
      assertInSession: async (session: ClientSession): Promise<void> => {
        if (!session.inTransaction()) {
          throw new Error('A write fence check needs an open transaction.');
        }
        const fenced = await this.leaseModel
          .updateOne(
            { ...filter },
            {
              $set: {
                expires_at: new Date(
                  clock().getTime() + RECONCILIATION_LEASE_MS,
                ),
              },
              $inc: { fenced_writes: 1 },
            },
            { session },
          )
          .maxTimeMS(LEASE_FENCE_CALL_MS)
          .exec();
        if (fenced.matchedCount !== 1) throw new WriteFenceLostError();
      },
      assertHeld: async (): Promise<void> => {
        const found = await this.leaseModel
          .exists({ ...filter })
          .maxTimeMS(LEASE_FENCE_CALL_MS)
          .exec();
        if (found === null) throw new WriteFenceLostError();
      },
    });
  }

  private async renewLease(ownerToken: string, now: Date): Promise<boolean> {
    const result = await this.leaseModel.updateOne(
      {
        lease_key: RECONCILIATION_LEASE_KEY,
        owner_token: ownerToken,
        expires_at: { $gt: now },
      },
      {
        $set: {
          expires_at: new Date(now.getTime() + RECONCILIATION_LEASE_MS),
        },
      },
    );
    return result.matchedCount === 1;
  }

  private async checkpoint(
    ownerToken: string,
    cursor: Types.ObjectId,
    now: Date,
  ): Promise<boolean> {
    const result = await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          reconciliation_cursor_id: cursor,
          expires_at: new Date(now.getTime() + RECONCILIATION_LEASE_MS),
          backoff_attempts: 0,
        },
        $unset: { backoff_until: 1, last_error_code: 1 },
      },
    );
    return result.matchedCount === 1;
  }

  private async completeCycle(ownerToken: string, now: Date): Promise<void> {
    await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          last_reconciliation_at: now,
          expires_at: now,
          backoff_attempts: 0,
        },
        $unset: {
          reconciliation_cursor_id: 1,
          reconciliation_high_water_id: 1,
          backoff_until: 1,
          last_error_code: 1,
        },
      },
    );
  }

  private async releaseLease(ownerToken: string, now: Date): Promise<void> {
    await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      { $set: { expires_at: now } },
    );
  }

  private async markGraceClosedIncomplete(
    ownerToken: string,
    now: Date,
  ): Promise<void> {
    await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          expires_at: now,
          last_error_code: 'grace_closed_incomplete',
        },
      },
    );
    this.logger.warn(
      'quest_provisional_score_authoritative_reconciliation_paused code=grace_closed_incomplete',
    );
  }

  private async persistFailure(
    ownerToken: string,
    lease: ReconciliationLease,
    error: unknown,
    now: Date,
    graceEnd: Date,
  ): Promise<void> {
    const attempts = Math.max(0, Number(lease.backoff_attempts ?? 0)) + 1;
    const rateLimited = isRateLimited(error);
    const retryAfterMs = rateLimited
      ? extractRetryAfterMs(error, now)
      : undefined;
    const fallbackMs = Math.min(
      MAX_BACKOFF_MS,
      FALLBACK_BACKOFF_MS * 2 ** Math.min(5, attempts - 1),
    );
    const delayMs = retryAfterMs ?? fallbackMs;
    const backoffUntil = new Date(
      Math.min(graceEnd.getTime(), now.getTime() + delayMs),
    );
    const noGuaranteedRetryBeforeGrace =
      backoffUntil.getTime() + RECONCILIATION_TICK_MS >= graceEnd.getTime();
    const code = noGuaranteedRetryBeforeGrace
      ? 'grace_closed_incomplete'
      : rateLimited
        ? 'provider_rate_limited'
        : 'authoritative_sync_failed';

    await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          expires_at: now,
          backoff_until: backoffUntil,
          backoff_attempts: attempts,
          last_error_code: code,
        },
      },
    );
    this.logger.warn(
      `quest_provisional_score_authoritative_reconciliation_paused code=${code}`,
    );
  }
}

function withinGrace(now: Date): boolean {
  const windowEnd = new Date(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at);
  const graceEnd = new Date(CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at);
  return now >= windowEnd && now < graceEnd;
}

function asObjectId(value: unknown): Types.ObjectId | undefined {
  if (value instanceof Types.ObjectId) return value;
  const raw = String(value ?? '');
  return Types.ObjectId.isValid(raw) ? new Types.ObjectId(raw) : undefined;
}

function isRateLimited(error: unknown, depth = 0): boolean {
  if (depth > 3 || !error || typeof error !== 'object') {
    return /\b429\b/.test(String(error ?? ''));
  }
  const value = error as ErrorShape;
  const status = Number(
    value.statusCode ?? value.status ?? value.response?.status,
  );
  if (
    status === 429 ||
    value.code === 'INVOLVE_CONVERSION_SYNC_RATE_LIMITED' ||
    /\b429\b/.test(String(value.message ?? ''))
  ) {
    return true;
  }
  return isRateLimited(value.cause, depth + 1);
}

function extractRetryAfterMs(
  error: unknown,
  now: Date,
  depth = 0,
): number | undefined {
  if (depth > 3 || !error || typeof error !== 'object') return undefined;
  const value = error as ErrorShape;
  const direct = Number(value.retryAfterMs);
  if (Number.isFinite(direct) && direct >= 0) {
    return boundedRetryAfterMs(direct);
  }
  const retryAfter =
    value.retryAfter ?? retryAfterHeader(value.response?.headers);
  const parsed = parseRetryAfter(retryAfter, now);
  return parsed ?? extractRetryAfterMs(value.cause, now, depth + 1);
}

function retryAfterHeader(headers: unknown): unknown {
  if (!headers || typeof headers !== 'object') return undefined;
  const maybeHeaders = headers as {
    get?: (name: string) => unknown;
    [key: string]: unknown;
  };
  if (typeof maybeHeaders.get === 'function') {
    return maybeHeaders.get('retry-after');
  }
  return maybeHeaders['retry-after'] ?? maybeHeaders['Retry-After'];
}

function parseRetryAfter(value: unknown, now: Date): number | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first === 'number' && Number.isFinite(first)) {
    return boundedRetryAfterMs(first * 1_000);
  }
  if (typeof first !== 'string' || !first.trim()) return undefined;
  const seconds = Number(first);
  if (Number.isFinite(seconds)) {
    return boundedRetryAfterMs(seconds * 1_000);
  }
  const timestamp = Date.parse(first);
  return Number.isNaN(timestamp)
    ? undefined
    : boundedRetryAfterMs(Math.max(0, timestamp - now.getTime()));
}

function boundedRetryAfterMs(value: number): number {
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(1_000, Math.ceil(value)));
}
