import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, type Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { QuestProvisionalScoreLease } from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';

import {
  RECONCILIATION_LEASE_KEY,
  QuestProvisionalScoreReconciliationPort,
  type QuestProvisionalScoreReconciliationLease,
} from './quest-provisional-score-reconciliation.port';
import { PostgresQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.postgres.adapter';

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
}

export const QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER: Provider = {
  provide: QuestProvisionalScoreReconciliationPort,
  useFactory: (
    pool?: Pool | null,
    leaseModel?: Model<QuestProvisionalScoreLease>,
  ): QuestProvisionalScoreReconciliationPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresQuestProvisionalScoreReconciliationAdapter(pool);
    }
    if (!leaseModel) {
      throw new Error(
        'QuestProvisionalScoreLeaseModel is required when DATA_STORE is mongo',
      );
    }
    return new MongoQuestProvisionalScoreReconciliationAdapter(leaseModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(QuestProvisionalScoreLease.name), optional: true },
  ],
};
