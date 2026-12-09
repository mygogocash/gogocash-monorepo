import { randomUUID } from 'node:crypto';

import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  QuestProvisionalScoreLease,
  type QuestProvisionalScoreLeaseDocument,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';

import { Lease, LeaseLostError, LeasePort } from './lease.port';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  isMongoDuplicateKey,
  mongoSessionOf,
} from './transaction.mongo.adapter';
import type { TransactionToken } from './transaction.port';

const UNIQUE_LEASE_INDEX = 'uniq_quest_provisional_score_lease';

type LeaseIndex = {
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: unknown;
  sparse?: boolean;
  unique?: boolean;
};

type TakenRow = { owner_token?: string } | null;

/**
 * `LeasePort` on the `quest_provisional_score_leases` collection.
 *
 * The take is the scheduler lock's two steps. A compare-and-set on `$$NOW`
 * cannot upsert, because the filter uses `$expr`, so a missing record is
 * created by a second update guarded with `owner_token: { $exists: false }`.
 * The duplicate key from that insert means another holder created it.
 *
 * The reconciliation lease shares this collection and stays on the
 * application clock, in `withdraw`. It is a different key, and it is not a
 * user of this port. The two clocks in one collection are that split, not
 * a bug.
 */
@Injectable()
export class MongoLeaseAdapter extends LeasePort {
  constructor(
    @InjectModel(QuestProvisionalScoreLease.name)
    private readonly leaseModel: Model<QuestProvisionalScoreLeaseDocument>,
  ) {
    super();
  }

  async acquire(key: string, ttlMs: number): Promise<Lease | null> {
    const ownerToken = randomUUID();
    const taken = await this.leaseModel
      .findOneAndUpdate(
        { lease_key: key, $expr: { $lte: ['$expires_at', '$$NOW'] } },
        this.takePipeline(key, ownerToken, ttlMs),
        { returnDocument: 'after', lean: true, updatePipeline: true },
      )
      .exec();
    if (taken) return this.asHeld(key, ownerToken, ttlMs, taken);
    if (await this.recordExists(key)) return null;
    try {
      const created = await this.leaseModel
        .findOneAndUpdate(
          { lease_key: key, owner_token: { $exists: false } },
          this.takePipeline(key, ownerToken, ttlMs),
          {
            upsert: true,
            returnDocument: 'after',
            lean: true,
            updatePipeline: true,
          },
        )
        .exec();
      return created ? this.asHeld(key, ownerToken, ttlMs, created) : null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) return null;
      throw error;
    }
  }

  async renew(lease: Lease, ttlMs: number): Promise<boolean> {
    const renewed = await this.leaseModel
      .updateOne(
        this.owned(lease),
        [{ $set: { expires_at: expiresAfter(ttlMs) } }],
        { updatePipeline: true },
      )
      .exec();
    if (renewed.matchedCount !== 1) return false;
    lease.ttlMs = ttlMs;
    return true;
  }

  async release(lease: Lease): Promise<boolean> {
    const released = await this.leaseModel
      .updateOne(
        this.owned(lease),
        [{ $set: { expires_at: expiresAfter(0) } }],
        { updatePipeline: true },
      )
      .exec();
    return released.matchedCount === 1;
  }

  async assertHeld(lease: Lease): Promise<void> {
    const found = await this.leaseModel.exists(this.owned(lease)).exec();
    if (found === null) throw new LeaseLostError();
  }

  async assertInRun(lease: Lease, tx: TransactionToken): Promise<void> {
    const session = mongoSessionOf(tx);
    if (!session.inTransaction()) {
      throw new Error('A lease fence needs an open transaction.');
    }
    const ttlMs = lease.ttlMs;
    if (ttlMs === undefined) throw new LeaseLostError();
    const fenced = await this.leaseModel
      .updateOne(
        this.owned(lease),
        [
          {
            $set: {
              expires_at: expiresAfter(ttlMs),
              fenced_writes: { $add: [{ $ifNull: ['$fenced_writes', 0] }, 1] },
            },
          },
        ],
        { session, updatePipeline: true },
      )
      .exec();
    if (fenced.matchedCount !== 1) throw new LeaseLostError();
  }

  async storageReady(options: { maxTimeMS: number }): Promise<boolean> {
    try {
      // A read first, so a store that cannot be read (the failing view) throws
      // instead of looking like a missing index. An empty missing collection
      // is code 26 below, which is "not ready".
      await this.leaseModel
        .findOne({})
        .maxTimeMS(options.maxTimeMS)
        .lean()
        .exec();
      const indexes = (await this.leaseModel.collection.indexes({
        maxTimeMS: options.maxTimeMS,
      })) as LeaseIndex[];
      return indexes.some(isUniqueLeaseKey);
    } catch (error) {
      if (namespaceMissing(error)) return false;
      throw error;
    }
  }

  private owned(lease: Lease): { lease_key: string; owner_token: string } {
    return { lease_key: lease.key, owner_token: lease.ownerToken };
  }

  private takePipeline(key: string, ownerToken: string, ttlMs: number) {
    return [
      {
        $set: {
          lease_key: { $ifNull: ['$lease_key', key] },
          owner_token: ownerToken,
          expires_at: expiresAfter(ttlMs),
          createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
        },
      },
    ];
  }

  private async recordExists(key: string): Promise<boolean> {
    return (await this.leaseModel.exists({ lease_key: key }).exec()) !== null;
  }

  private asHeld(
    key: string,
    ownerToken: string,
    ttlMs: number,
    row: TakenRow,
  ): Lease | null {
    if (row?.owner_token !== ownerToken) return null;
    return new Lease(key, ownerToken, ttlMs);
  }
}

/** `$$NOW` plus the ttl. Zero is the database clock itself, for a release. */
function expiresAfter(ttlMs: number): { $add: ['$$NOW', number] } {
  return { $add: ['$$NOW', ttlMs] };
}

function isUniqueLeaseKey(index: LeaseIndex): boolean {
  const key = index.key ?? {};
  return (
    index.name === UNIQUE_LEASE_INDEX &&
    index.unique === true &&
    index.sparse !== true &&
    index.partialFilterExpression === undefined &&
    Object.keys(key).length === 1 &&
    key.lease_key === 1
  );
}

function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

export const LEASE_PORT_PROVIDER: Provider = {
  provide: LeasePort,
  useFactory: (
    pool: Pool | null | undefined,
    leaseModel: Model<QuestProvisionalScoreLeaseDocument> | undefined,
  ): LeasePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      const { PostgresLeaseAdapter } =
        require('./postgres/lease.postgres.adapter') as typeof import('./postgres/lease.postgres.adapter');
      return new PostgresLeaseAdapter(pool);
    }
    if (!leaseModel) {
      throw new Error(
        'QuestProvisionalScoreLease model is required when DATA_STORE is mongo',
      );
    }
    return new MongoLeaseAdapter(leaseModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(QuestProvisionalScoreLease.name), optional: true },
  ],
};
