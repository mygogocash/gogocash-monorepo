import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';

import {
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
} from './quest-provisional-score.policy';
import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import {
  QuestProvisionalScoreQuarantineError,
  QuestProvisionalScoreService,
} from './quest-provisional-score.service';
import {
  QuestProvisionalScoreQueuePort,
  type ClaimedScoreJob,
} from './quest-provisional-score.queue.port';

const JOB_LEASE_MS = 30_000;

@Injectable()
export class QuestProvisionalScoreWorker {
  private readonly logger = new Logger(QuestProvisionalScoreWorker.name);
  private draining = false;

  /**
   * Nest injects the queue port and the transaction port (#6403 Part 5);
   * neither is optional, so a context without them fails at boot.
   */
  constructor(
    @Inject(QuestProvisionalScoreQueuePort)
    private readonly jobs: QuestProvisionalScoreQueuePort,
    @Inject(TransactionPort)
    private readonly transactions: TransactionPort,
    private readonly scoreService: QuestProvisionalScoreService,
    private readonly coordinator: QuestProvisionalScoreCoordinator,
  ) {}

  @Interval('quest-provisional-score-worker', 1_000)
  async scheduledDrain(): Promise<void> {
    if (
      this.draining ||
      provisionalScoreMode() === 'off' ||
      !provisionalScoreConsumerEnabled()
    ) {
      return;
    }
    this.draining = true;
    try {
      for (let processed = 0; processed < 20; processed += 1) {
        if (!(await this.drainOne())) break;
      }
    } finally {
      this.draining = false;
    }
  }

  async drainOne(now = new Date()): Promise<boolean> {
    if (
      provisionalScoreMode() === 'off' ||
      !provisionalScoreConsumerEnabled()
    ) {
      return false;
    }
    const leaseToken = randomUUID();
    const job = await this.jobs.claimNextJob({
      now,
      leaseToken,
      leaseExpiresAt: new Date(now.getTime() + JOB_LEASE_MS),
    });
    if (!job) return false;

    try {
      const prepared = await this.scoreService.prepare(job);
      if (
        prepared.outcome === 'duplicate' ||
        prepared.outcome === 'stale' ||
        prepared.outcome === 'frozen' ||
        prepared.outcome === 'grace_closed'
      ) {
        await this.completeOutsideTransaction(
          job,
          leaseToken,
          prepared.outcome === 'frozen'
            ? 'post_freeze_observation'
            : prepared.outcome === 'grace_closed'
              ? 'post_grace_observation'
              : prepared.outcome === 'stale'
                ? 'stale_source_snapshot'
                : undefined,
        );
        return true;
      }
      if (prepared.outcome === 'superseded') {
        const transitionVersion = Number(
          prepared.conversion.lifecycle_transition_version,
        );
        await this.coordinator.enqueueConversionDocument(
          prepared.conversion,
          durableObservedAt(prepared.conversion, now),
          Number.isSafeInteger(transitionVersion) && transitionVersion > 0
            ? { transitionVersion }
            : {},
        );
        await this.jobs.markJobSuperseded(job._id, leaseToken, new Date());
        return true;
      }

      await this.transactions.run(async (tx) => {
        const owned = await this.jobs.findOwnedJob(job._id, leaseToken, tx);
        if (!owned) throw new Error('Quest score job lease was lost.');
        // `applyPreparedInSession` still takes a MongoDB session (#6968's
        // recorded step 51 writes through it inside the transaction), so the
        // run's token hands its session over: the named exception the lint
        // lists for this file.
        await this.scoreService.applyPreparedInSession(
          prepared,
          mongoSessionOf(tx),
        );
        const completed = await this.jobs.completeJobInTransaction(
          job._id,
          leaseToken,
          new Date(),
          tx,
        );
        if (!completed) {
          throw new Error('Quest score job completion CAS was lost.');
        }
      });
      return true;
    } catch (error) {
      if (error instanceof QuestProvisionalScoreQuarantineError) {
        await this.jobs.quarantineJob(
          job._id,
          leaseToken,
          safeCode(error.code),
          new Date(),
        );
        return true;
      }
      const attempts = Math.max(1, Number(job.attempts ?? 1));
      const retryAt = new Date(
        Date.now() + Math.min(300_000, 1_000 * 2 ** Math.min(8, attempts - 1)),
      );
      await this.jobs.retryJob(job._id, leaseToken, retryAt);
      this.logger.error(
        'quest_provisional_score_job_retryable code=internal_processing_error',
      );
      return true;
    }
  }

  private async completeOutsideTransaction(
    job: ClaimedScoreJob,
    leaseToken: string,
    observationCode?: string,
  ): Promise<void> {
    const completed = await this.jobs.completeJob(
      job._id,
      leaseToken,
      new Date(),
      observationCode,
    );
    if (!completed) {
      throw new Error('Quest score job completion CAS was lost.');
    }
  }
}

function safeCode(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_:-]+/g, '_')
    .slice(0, 160);
  return normalized || 'quarantined';
}

function durableObservedAt(
  conversion: Record<string, unknown>,
  fallback: Date,
): Date {
  const value = conversion.updatedAt;
  const parsed = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}
