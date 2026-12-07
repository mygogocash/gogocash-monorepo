import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type ClientSession, Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Quest, type QuestDocument } from 'src/point/schemas/quest.schema';
import { QuestProvisionalScoreLease } from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';

import {
  RECONCILIATION_LEASE_KEY,
  QuestProvisionalScoreReconciliationPort,
  type QuestProvisionalScoreReconciliationLease,
  type ReconciliationCandidate,
  type ReconciliationCandidateFilter,
  type ReconciliationFailureUpdate,
  type ReconciliationScopeQuery,
} from './quest-provisional-score-reconciliation.port';
import { PostgresQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.postgres.adapter';
import {
  Conversion,
  type ConversionDocument,
} from './schemas/conversion.schema';

/**
 * #6405 Part 19a: the lease commands of
 * `QuestProvisionalScoreReconciliationService`. Each method sends the
 * command the service sent on main, call for call: the same filter, update
 * and options. The take answers the hydrated document's `toObject()` (a
 * stand-in model that answers a plain row passes it on unchanged), and reads
 * a duplicate key exactly as the service did, by `code === 11000` alone.
 * Part 19b moves the write fence, the backoff write and the quest and
 * conversion reads here.
 */
@Injectable()
export class MongoQuestProvisionalScoreReconciliationAdapter extends QuestProvisionalScoreReconciliationPort {
  constructor(
    @InjectModel(QuestProvisionalScoreLease.name)
    private readonly leaseModel: Model<QuestProvisionalScoreLease>,
    @Optional()
    @InjectModel(Quest.name)
    private readonly questModel?: Model<QuestDocument>,
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<ConversionDocument>,
  ) {
    super();
  }

  async takeLease(
    ownerToken: string,
    now: Date,
    expiresAt: Date,
    cycleCutoff: Date,
  ): Promise<QuestProvisionalScoreReconciliationLease | null> {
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
            expires_at: expiresAt,
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
      if (!lease) return null;
      const row =
        typeof (lease as { toObject?: unknown }).toObject === 'function'
          ? lease.toObject()
          : lease;
      return row as unknown as QuestProvisionalScoreReconciliationLease;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return null;
      throw error;
    }
  }

  async startCycle(
    ownerToken: string,
    highWater: Types.ObjectId,
    expiresAt: Date,
  ): Promise<boolean> {
    const result = await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          reconciliation_high_water_id: highWater,
          expires_at: expiresAt,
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

  async renewLease(
    ownerToken: string,
    now: Date,
    expiresAt: Date,
  ): Promise<boolean> {
    const result = await this.leaseModel.updateOne(
      {
        lease_key: RECONCILIATION_LEASE_KEY,
        owner_token: ownerToken,
        expires_at: { $gt: now },
      },
      {
        $set: {
          expires_at: expiresAt,
        },
      },
    );
    return result.matchedCount === 1;
  }

  async checkpoint(
    ownerToken: string,
    cursor: Types.ObjectId,
    expiresAt: Date,
  ): Promise<boolean> {
    const result = await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          reconciliation_cursor_id: cursor,
          expires_at: expiresAt,
          backoff_attempts: 0,
        },
        $unset: { backoff_until: 1, last_error_code: 1 },
      },
    );
    return result.matchedCount === 1;
  }

  async completeCycle(ownerToken: string, now: Date): Promise<void> {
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

  async releaseLease(ownerToken: string, now: Date): Promise<void> {
    await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      { $set: { expires_at: now } },
    );
  }

  async markGraceClosedIncomplete(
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
  }

  private requireQuestModel(): Model<QuestDocument> {
    if (!this.questModel) {
      throw new Error(
        'QuestModel is required on MongoQuestProvisionalScoreReconciliationAdapter',
      );
    }
    return this.questModel;
  }

  private requireConversionModel(): Model<ConversionDocument> {
    if (!this.conversionModel) {
      throw new Error(
        'ConversionModel is required on MongoQuestProvisionalScoreReconciliationAdapter',
      );
    }
    return this.conversionModel;
  }

  private candidateQuery(
    filter: ReconciliationCandidateFilter,
  ): Record<string, unknown> {
    return {
      datetime_conversion: { $gte: filter.windowStart, $lt: filter.windowEnd },
      conversion_id: { $type: 'number', $gte: 1 },
      conversion_status: { $in: [...filter.statuses] },
      quest_synthetic_reward: { $ne: true },
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: null },
      ],
    };
  }

  async isScopeQuestEligible(
    scope: ReconciliationScopeQuery,
  ): Promise<boolean> {
    const quest = await this.requireQuestModel()
      .findOne({
        _id: new Types.ObjectId(String(scope.questId)),
        'provisional_scoring.policy': scope.policy,
        'provisional_scoring.state': { $in: [...scope.states] },
        'provisional_scoring.projection_version': scope.projectionVersion,
        'provisional_scoring.window_start_at': scope.windowStartAt,
        'provisional_scoring.window_end_exclusive_at':
          scope.windowEndExclusiveAt,
        'provisional_scoring.arrival_grace_end_at': scope.arrivalGraceEndAt,
        'provisional_scoring.frozen_at': null,
      } as never)
      .select('_id')
      .lean();
    return Boolean(quest);
  }

  async latestCandidate(
    filter: ReconciliationCandidateFilter,
  ): Promise<ReconciliationCandidate | null> {
    return this.requireConversionModel()
      .findOne(this.candidateQuery(filter))
      .sort({ _id: -1 })
      .select('_id conversion_id')
      .lean<ReconciliationCandidate | null>();
  }

  async candidates(
    filter: ReconciliationCandidateFilter,
    highWater: Types.ObjectId,
    cursor?: Types.ObjectId,
    limit: number = 10,
  ): Promise<ReconciliationCandidate[]> {
    return this.requireConversionModel()
      .find({
        ...this.candidateQuery(filter),
        _id: {
          ...(cursor ? { $gt: cursor } : {}),
          $lte: highWater,
        },
      })
      .sort({ _id: 1 })
      .limit(limit)
      .select('_id conversion_id')
      .lean<ReconciliationCandidate[]>();
  }

  async assertLeaseFenceInRun(
    ownerToken: string,
    expiresAt: Date,
    sessionOrTx: unknown,
    callTimeoutMs: number = 5_000,
  ): Promise<boolean> {
    const session = sessionOrTx as ClientSession | undefined;
    if (
      !session ||
      typeof session.inTransaction !== 'function' ||
      !session.inTransaction()
    ) {
      throw new Error('A write fence check needs an open transaction.');
    }
    const fenced = await this.leaseModel
      .updateOne(
        { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
        {
          $set: { expires_at: expiresAt },
          $inc: { fenced_writes: 1 },
        },
        { session },
      )
      .maxTimeMS(callTimeoutMs)
      .exec();
    return fenced.matchedCount === 1;
  }

  async assertLeaseFenceHeld(
    ownerToken: string,
    callTimeoutMs: number = 5_000,
  ): Promise<boolean> {
    const found = await this.leaseModel
      .exists({ lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken })
      .maxTimeMS(callTimeoutMs)
      .exec();
    return found !== null;
  }

  async persistFailure(
    ownerToken: string,
    update: ReconciliationFailureUpdate,
  ): Promise<void> {
    await this.leaseModel.updateOne(
      { lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken },
      {
        $set: {
          expires_at: update.expiresAt,
          backoff_until: update.backoffUntil,
          backoff_attempts: update.backoffAttempts,
          last_error_code: update.lastErrorCode,
        },
      },
    );
  }
}

export const QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER: Provider = {
  provide: QuestProvisionalScoreReconciliationPort,
  useFactory: (
    pool?: Pool | null,
    leaseModel?: Model<QuestProvisionalScoreLease>,
    questModel?: Model<QuestDocument>,
    conversionModel?: Model<ConversionDocument>,
  ): QuestProvisionalScoreReconciliationPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresQuestProvisionalScoreReconciliationAdapter(pool);
    }
    if (!leaseModel || !questModel || !conversionModel) {
      throw new Error(
        'QuestModel, ConversionModel, and QuestProvisionalScoreLeaseModel are required when DATA_STORE is mongo',
      );
    }
    return new MongoQuestProvisionalScoreReconciliationAdapter(
      leaseModel,
      questModel,
      conversionModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(QuestProvisionalScoreLease.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
  ],
};
