import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Quest, type QuestDocument } from 'src/point/schemas/quest.schema';
import {
  Conversion,
  type ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';

import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import { PostgresQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.postgres.adapter';
import {
  QuestProvisionalScoreQueuePort,
  type ActiveScoreState,
  type ActiveScoreStateQuery,
  type ClaimedScoreJob,
  type ConversionAddress,
  type EnqueueQuestQuery,
  type EnqueueQuestRow,
  type GapScanCheckpoint,
  type GapScanPageQuery,
  type HeldGapScanLease,
  type JobClaim,
  type OrderStatusRow,
  type PendingJob,
  type StoredConversion,
} from './quest-provisional-score.queue.port';
import {
  QuestConversionScoreState,
  type QuestConversionScoreStateDocument,
} from './schemas/quest-conversion-score-state.schema';
import {
  QuestProvisionalScoreJob,
  type QuestProvisionalScoreJobDocument,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  type QuestProvisionalScoreLeaseDocument,
} from './schemas/quest-provisional-score-lease.schema';

/** The models a hand-built adapter takes (the coordinator's positional arguments). */
export type QueueModels = {
  conversion: unknown;
  quest: unknown;
  job: unknown;
  lease: unknown;
  state: unknown;
};

const ids = (hex: readonly string[]) => hex.map((id) => new Types.ObjectId(id));

/**
 * `QuestProvisionalScoreQueuePort` on MongoDB: the coordinator's, the
 * worker's and the prize check's queries as main sent them, call for call
 * (the same filters, updates, options, sorts, sessions and lean or hydrated
 * reads). A hydrated read answers its document's `toObject()`.
 */
@Injectable()
export class MongoQuestProvisionalScoreQueueAdapter extends QuestProvisionalScoreQueuePort {
  constructor(
    @InjectModel(Conversion.name)
    readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(Quest.name)
    readonly questModel: Model<QuestDocument>,
    @InjectModel(QuestProvisionalScoreJob.name)
    readonly jobModel: Model<QuestProvisionalScoreJobDocument>,
    @InjectModel(QuestProvisionalScoreLease.name)
    readonly leaseModel: Model<QuestProvisionalScoreLeaseDocument>,
    @InjectModel(QuestConversionScoreState.name)
    readonly stateModel: Model<QuestConversionScoreStateDocument>,
  ) {
    super();
  }

  /** For a hand-built coordinator, worker or prize check. Every model must be given. */
  static fromModels(
    models: QueueModels,
  ): MongoQuestProvisionalScoreQueueAdapter {
    for (const name of [
      'conversion',
      'quest',
      'job',
      'lease',
      'state',
    ] as const) {
      if (!models[name]) {
        throw new Error(`The provisional-score queue has no ${name} model.`);
      }
    }
    return new MongoQuestProvisionalScoreQueueAdapter(
      models.conversion as never,
      models.quest as never,
      models.job as never,
      models.lease as never,
      models.state as never,
    );
  }

  // --- the prize check

  async findActiveScoreStates(
    query: ActiveScoreStateQuery,
  ): Promise<ActiveScoreState[]> {
    return (await this.stateModel
      .find(
        {
          quest_id: new Types.ObjectId(query.questId),
          projection_version: query.projectionVersion,
          user_id: { $in: ids(query.userIds) },
          score_active: true,
        },
        { user_id: 1, conversion_id: 1 },
      )
      .lean()) as unknown as ActiveScoreState[];
  }

  async findConversionStatuses(
    conversionIds: readonly unknown[],
  ): Promise<OrderStatusRow[]> {
    return (await this.conversionModel
      .find(
        // The ids as the states answered them (type only: the same values).
        { _id: { $in: conversionIds as unknown as Types.ObjectId[] } },
        { conversion_status: 1 },
      )
      .lean()) as unknown as OrderStatusRow[];
  }

  // --- the coordinator

  async findPersistedConversion(
    address: ConversionAddress,
    legacyConversionId: number | null,
  ): Promise<StoredConversion | null> {
    return (await this.conversionModel
      .findOne({
        $or: [
          {
            source: address.source,
            provider_account: address.provider_account,
            provider_conversion_id: address.provider_conversion_id,
          },
          ...(legacyConversionId !== null
            ? [
                {
                  conversion_id: legacyConversionId,
                  $or: [{ source: 'involve' }, { source: { $exists: false } }],
                },
              ]
            : []),
        ],
      })
      .lean()) as unknown as StoredConversion | null;
  }

  async distinctScoredQuestIds(
    questIds: readonly string[],
    conversionId: string,
  ): Promise<unknown[]> {
    return this.stateModel.distinct('quest_id', {
      quest_id: { $in: ids(questIds) },
      conversion_id: new Types.ObjectId(conversionId),
    });
  }

  async findEnqueueQuests(
    query: EnqueueQuestQuery,
  ): Promise<EnqueueQuestRow[]> {
    const scopeFilters = [
      ...(query.conversionAt
        ? [
            {
              'provisional_scoring.window_start_at': {
                $lte: query.conversionAt,
              },
              'provisional_scoring.window_end_exclusive_at': {
                $gt: query.conversionAt,
              },
            },
          ]
        : []),
      ...(query.scoredQuestIds.length > 0
        ? [
            {
              _id: {
                $in: query.scoredQuestIds as unknown as Types.ObjectId[],
              },
            },
          ]
        : []),
    ];
    return (await this.questModel
      .find({
        _id: { $in: ids(query.questIds) },
        'provisional_scoring.policy': TRACKED_PENDING_POLICY,
        'provisional_scoring.state': { $in: ['shadow', 'live'] },
        'provisional_scoring.arrival_grace_end_at': { $gt: query.observedAt },
        $or: scopeFilters,
      })
      .select('_id provisional_scoring')
      .lean()) as unknown as EnqueueQuestRow[];
  }

  async upsertPendingJobs(jobs: readonly PendingJob[]): Promise<void> {
    await this.jobModel.bulkWrite(
      jobs.map((job) => ({
        updateOne: {
          filter: { job_key: job.jobKey },
          update: {
            $setOnInsert: {
              job_key: job.jobKey,
              quest_id: new Types.ObjectId(job.questId),
              conversion_id: new Types.ObjectId(job.conversionId),
              source_payload_hash: job.sourcePayloadHash,
              observed_at: job.observedAt,
              source_authoritative: job.sourceAuthoritative,
              ...(job.sourceTransitionVersion !== undefined
                ? { source_transition_version: job.sourceTransitionVersion }
                : {}),
              status: 'pending',
              attempts: 0,
              available_at: job.observedAt,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  async findHeldGapScanLease(
    leaseKey: string,
    ownerToken: string,
  ): Promise<HeldGapScanLease | null> {
    const held = await this.leaseModel.findOne({
      lease_key: leaseKey,
      owner_token: ownerToken,
    });
    return held ? (held.toObject() as unknown as HeldGapScanLease) : null;
  }

  async findGapScanConversions(
    query: GapScanPageQuery,
  ): Promise<StoredConversion[]> {
    const cursorFilter = query.cursorId
      ? {
          $or: [
            { updatedAt: { $gt: query.from, $lte: query.now } },
            {
              updatedAt: query.from,
              _id: { $gt: query.cursorId as Types.ObjectId },
            },
          ],
        }
      : { updatedAt: { $gt: query.from, $lte: query.now } };
    return (await this.conversionModel
      .find(cursorFilter)
      .sort({ updatedAt: 1, _id: 1 })
      .limit(query.limit)
      .lean()) as unknown as StoredConversion[];
  }

  async checkpointGapScan(checkpoint: GapScanCheckpoint): Promise<boolean> {
    const result = await this.leaseModel.updateOne(
      {
        lease_key: checkpoint.leaseKey,
        owner_token: checkpoint.ownerToken,
      },
      {
        $set: {
          last_completed_at: checkpoint.highWaterAt,
          ...(checkpoint.hasMore && checkpoint.highWaterId
            ? { last_completed_id: checkpoint.highWaterId }
            : {}),
        },
        $unset: {
          last_error_code: 1,
          ...(!checkpoint.hasMore ? { last_completed_id: 1 } : {}),
        },
      },
    );
    return result.matchedCount === 1;
  }

  async markGapScanFailed(
    leaseKey: string,
    ownerToken: string,
    errorCode: string,
  ): Promise<void> {
    await this.leaseModel.updateOne(
      { lease_key: leaseKey, owner_token: ownerToken },
      { $set: { last_error_code: errorCode } },
    );
  }

  // --- the worker

  async claimNextJob(claim: JobClaim): Promise<ClaimedScoreJob | null> {
    const job = await this.jobModel.findOneAndUpdate(
      {
        $or: [
          {
            status: 'pending',
            $or: [
              { available_at: { $lte: claim.now } },
              { available_at: { $exists: false } },
            ],
          },
          {
            status: 'retryable',
            $or: [
              { available_at: { $lte: claim.now } },
              { available_at: { $exists: false } },
            ],
          },
          { status: 'leased', lease_expires_at: { $lte: claim.now } },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: claim.leaseToken,
          lease_expires_at: claim.leaseExpiresAt,
        },
        $inc: { attempts: 1 },
        $unset: { last_error_code: 1 },
      },
      { returnDocument: 'after', sort: { createdAt: 1, _id: 1 } },
    );
    return job ? (job.toObject() as unknown as ClaimedScoreJob) : null;
  }

  async markJobSuperseded(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
  ): Promise<void> {
    await this.jobModel.updateOne(
      { _id: jobId, status: 'leased', lease_token: leaseToken },
      {
        $set: {
          status: 'superseded',
          completed_at: completedAt,
          last_error_code: 'source_snapshot_superseded',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async findOwnedJob(
    jobId: unknown,
    leaseToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const owned = await this.jobModel.findOne(
      { _id: jobId, status: 'leased', lease_token: leaseToken },
      null,
      { session: mongoSessionOf(tx) },
    );
    return owned !== null;
  }

  async completeJobInTransaction(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const completed = await this.jobModel.updateOne(
      { _id: jobId, status: 'leased', lease_token: leaseToken },
      {
        $set: { status: 'completed', completed_at: completedAt },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          last_error_code: 1,
        },
      },
      { session: mongoSessionOf(tx) },
    );
    return completed.matchedCount === 1;
  }

  async quarantineJob(
    jobId: unknown,
    leaseToken: string,
    errorCode: string,
    completedAt: Date,
  ): Promise<void> {
    await this.jobModel.updateOne(
      { _id: jobId, status: 'leased', lease_token: leaseToken },
      {
        $set: {
          status: 'quarantined',
          completed_at: completedAt,
          last_error_code: errorCode,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async retryJob(
    jobId: unknown,
    leaseToken: string,
    retryAt: Date,
  ): Promise<void> {
    await this.jobModel.updateOne(
      { _id: jobId, status: 'leased', lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          available_at: retryAt,
          last_error_code: 'internal_processing_error',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  async completeJob(
    jobId: unknown,
    leaseToken: string,
    completedAt: Date,
    observationCode?: string,
  ): Promise<boolean> {
    const completed = await this.jobModel.updateOne(
      { _id: jobId, status: 'leased', lease_token: leaseToken },
      {
        $set: {
          status: 'completed',
          completed_at: completedAt,
          ...(observationCode ? { last_error_code: observationCode } : {}),
        },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          ...(observationCode ? {} : { last_error_code: 1 }),
        },
      },
    );
    return completed.matchedCount === 1;
  }
}

export const QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER: Provider = {
  provide: QuestProvisionalScoreQueuePort,
  useFactory: (
    pool?: Pool | null,
    conversionModel?: Model<ConversionDocument>,
    questModel?: Model<QuestDocument>,
    jobModel?: Model<QuestProvisionalScoreJobDocument>,
    leaseModel?: Model<QuestProvisionalScoreLeaseDocument>,
    stateModel?: Model<QuestConversionScoreStateDocument>,
  ): QuestProvisionalScoreQueuePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresQuestProvisionalScoreQueueAdapter(pool);
    }
    if (
      !conversionModel ||
      !questModel ||
      !jobModel ||
      !leaseModel ||
      !stateModel
    ) {
      throw new Error(
        'QuestProvisionalScoreQueuePort requires Conversion, Quest, Job, Lease, and State models on MongoDB.',
      );
    }
    return new MongoQuestProvisionalScoreQueueAdapter(
      conversionModel,
      questModel,
      jobModel,
      leaseModel,
      stateModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(QuestProvisionalScoreJob.name), optional: true },
    { token: getModelToken(QuestProvisionalScoreLease.name), optional: true },
    { token: getModelToken(QuestConversionScoreState.name), optional: true },
  ],
};
