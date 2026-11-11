import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Connection, Model } from 'mongoose';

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
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobDocument,
} from './schemas/quest-provisional-score-job.schema';

const JOB_LEASE_MS = 30_000;

@Injectable()
export class QuestProvisionalScoreWorker {
  private readonly logger = new Logger(QuestProvisionalScoreWorker.name);
  private draining = false;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(QuestProvisionalScoreJob.name)
    private readonly jobModel: Model<QuestProvisionalScoreJobDocument>,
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
    const job = await this.jobModel.findOneAndUpdate(
      {
        $or: [
          {
            status: 'pending',
            $or: [
              { available_at: mongoose.trusted({ $lte: now }) },
              { available_at: mongoose.trusted({ $exists: false }) },
            ],
          },
          {
            status: 'retryable',
            $or: [
              { available_at: mongoose.trusted({ $lte: now }) },
              { available_at: mongoose.trusted({ $exists: false }) },
            ],
          },
          {
            status: 'leased',
            lease_expires_at: mongoose.trusted({ $lte: now }),
          },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: leaseToken,
          lease_expires_at: new Date(now.getTime() + JOB_LEASE_MS),
        },
        $inc: { attempts: 1 },
        $unset: { last_error_code: 1 },
      },
      { returnDocument: 'after', sort: { createdAt: 1, _id: 1 } },
    );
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
        await this.jobModel.updateOne(
          { _id: job._id, status: 'leased', lease_token: leaseToken },
          {
            $set: {
              status: 'superseded',
              completed_at: new Date(),
              last_error_code: 'source_snapshot_superseded',
            },
            $unset: { lease_token: 1, lease_expires_at: 1 },
          },
        );
        return true;
      }

      const session = await this.connection.startSession();
      try {
        await session.withTransaction(async () => {
          const owned = await this.jobModel.findOne(
            { _id: job._id, status: 'leased', lease_token: leaseToken },
            null,
            { session },
          );
          if (!owned) throw new Error('Quest score job lease was lost.');
          await this.scoreService.applyPreparedInSession(prepared, session);
          const completed = await this.jobModel.updateOne(
            { _id: job._id, status: 'leased', lease_token: leaseToken },
            {
              $set: { status: 'completed', completed_at: new Date() },
              $unset: {
                lease_token: 1,
                lease_expires_at: 1,
                last_error_code: 1,
              },
            },
            { session },
          );
          if (completed.matchedCount !== 1) {
            throw new Error('Quest score job completion CAS was lost.');
          }
        });
      } finally {
        await session.endSession();
      }
      return true;
    } catch (error) {
      if (error instanceof QuestProvisionalScoreQuarantineError) {
        await this.jobModel.updateOne(
          { _id: job._id, status: 'leased', lease_token: leaseToken },
          {
            $set: {
              status: 'quarantined',
              completed_at: new Date(),
              last_error_code: safeCode(error.code),
            },
            $unset: { lease_token: 1, lease_expires_at: 1 },
          },
        );
        return true;
      }
      const attempts = Math.max(1, Number(job.attempts ?? 1));
      const retryAt = new Date(
        Date.now() + Math.min(300_000, 1_000 * 2 ** Math.min(8, attempts - 1)),
      );
      await this.jobModel.updateOne(
        { _id: job._id, status: 'leased', lease_token: leaseToken },
        {
          $set: {
            status: 'retryable',
            available_at: retryAt,
            last_error_code: 'internal_processing_error',
          },
          $unset: { lease_token: 1, lease_expires_at: 1 },
        },
      );
      this.logger.error(
        'quest_provisional_score_job_retryable code=internal_processing_error',
      );
      return true;
    }
  }

  private async completeOutsideTransaction(
    job: QuestProvisionalScoreJobDocument,
    leaseToken: string,
    observationCode?: string,
  ): Promise<void> {
    const completed = await this.jobModel.updateOne(
      { _id: job._id, status: 'leased', lease_token: leaseToken },
      {
        $set: {
          status: 'completed',
          completed_at: new Date(),
          ...(observationCode ? { last_error_code: observationCode } : {}),
        },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          ...(observationCode ? {} : { last_error_code: 1 }),
        },
      },
    );
    if (completed.matchedCount !== 1) {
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
