import { randomUUID } from 'node:crypto';

import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';

import {
  WriteFenceLostError,
  type HeldSchedulerLock,
  type WriteFence,
} from './scheduler-fence';
import {
  SchedulerLockPort,
  type SchedulerLockSnapshot,
  type SchedulerLockWrite,
} from './scheduler-lock.port';
import { PostgresSchedulerLockAdapter } from './scheduler-lock.postgres.adapter';
import { SchedulerLock } from './scheduler-lock.schema';

/**
 * `SchedulerLockPort` on MongoDB, the `scheduler_locks` collection (#6396
 * Part 4). Every command is the one `SchedulerLockService` sent before the
 * move, including `maxTimeMS`. A duplicate key on the create is the named
 * result `'duplicate'`; any other store error is rethrown.
 */
@Injectable()
export class MongoSchedulerLockAdapter extends SchedulerLockPort {
  constructor(
    @InjectModel(SchedulerLock.name)
    private readonly lockModel: Model<SchedulerLock>,
  ) {
    super();
  }

  async compareAndTake(
    input: SchedulerLockWrite,
  ): Promise<SchedulerLockSnapshot | null> {
    const taken = await this.lockModel
      .findOneAndUpdate(
        {
          _id: input.lockKey,
          $or: [
            { owner_token: input.ownerToken },
            { $expr: { $lte: ['$expires_at', '$$NOW'] } },
          ],
        },
        this.takePipeline(input.ownerToken, input.ttlMs),
        { returnDocument: 'after', lean: true, updatePipeline: true },
      )
      .maxTimeMS(input.callTimeoutMs)
      .exec();
    return snapshot(taken);
  }

  async recordExists(lockKey: string, callTimeoutMs: number): Promise<boolean> {
    return (
      (await this.lockModel
        .exists({ _id: lockKey })
        .maxTimeMS(callTimeoutMs)) !== null
    );
  }

  async createIfAbsent(
    input: SchedulerLockWrite,
  ): Promise<SchedulerLockSnapshot | null | 'duplicate'> {
    try {
      const created = await this.lockModel
        .findOneAndUpdate(
          { _id: input.lockKey, owner_token: { $exists: false } },
          this.takePipeline(input.ownerToken, input.ttlMs),
          {
            upsert: true,
            returnDocument: 'after',
            lean: true,
            updatePipeline: true,
          },
        )
        .maxTimeMS(input.callTimeoutMs)
        .exec();
      return snapshot(created);
    } catch (error) {
      // Today's service caught only a top-level 11000. 11001 still throws.
      if (
        isMongoDuplicateKey(error) &&
        (error as { code?: number }).code === 11000
      ) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async renew(input: SchedulerLockWrite): Promise<boolean> {
    const renewed = await this.lockModel
      .updateOne(
        { _id: input.lockKey, owner_token: input.ownerToken },
        [{ $set: { expires_at: { $add: ['$$NOW', input.ttlMs] } } }],
        { updatePipeline: true },
      )
      .maxTimeMS(input.callTimeoutMs)
      .exec();
    return renewed.matchedCount === 1;
  }

  async release(input: {
    lockKey: string;
    ownerToken: string;
    callTimeoutMs: number;
  }): Promise<boolean> {
    const released = await this.lockModel
      .updateOne(
        { _id: input.lockKey, owner_token: input.ownerToken },
        { $set: { expires_at: new Date(0) } },
      )
      .maxTimeMS(input.callTimeoutMs)
      .exec();
    return released.matchedCount === 1;
  }

  heldFence(held: HeldSchedulerLock): WriteFence {
    const filter = Object.freeze({
      _id: held.lockKey,
      owner_token: held.ownerToken,
      counter: held.counter,
      incarnation: held.incarnation,
    });
    const callTimeoutMs = held.callTimeoutMs;
    const lockModel = this.lockModel;
    return Object.freeze({
      async assertInSession(session): Promise<void> {
        if (!session.inTransaction()) {
          throw new Error('A write fence check needs an open transaction.');
        }
        const fenced = await lockModel
          .updateOne({ ...filter }, { $inc: { fenced_writes: 1 } }, { session })
          .maxTimeMS(callTimeoutMs)
          .exec();
        if (fenced.matchedCount !== 1) throw new WriteFenceLostError();
      },
      async assertInTransaction(tx): Promise<void> {
        return this.assertInSession(mongoSessionOf(tx));
      },
      async assertHeld(): Promise<void> {
        const found = await lockModel
          .exists({ ...filter })
          .maxTimeMS(callTimeoutMs)
          .exec();
        if (found === null) throw new WriteFenceLostError();
      },
    });
  }

  /** Same owner keeps the counter; a different owner raises it by one. */
  private takePipeline(ownerToken: string, ttlMs: number) {
    return [
      {
        $set: {
          counter: {
            $cond: [
              { $eq: ['$owner_token', ownerToken] },
              '$counter',
              { $add: [{ $ifNull: ['$counter', 0] }, 1] },
            ],
          },
          owner_token: ownerToken,
          expires_at: { $add: ['$$NOW', ttlMs] },
          incarnation: {
            $ifNull: ['$incarnation', { $literal: randomUUID() }],
          },
        },
      },
    ];
  }
}

function snapshot(
  doc: Pick<SchedulerLock, 'owner_token' | 'counter' | 'incarnation'> | null,
): SchedulerLockSnapshot | null {
  if (!doc) return null;
  return {
    owner_token: doc.owner_token,
    counter: doc.counter,
    incarnation: doc.incarnation ?? null,
  };
}

/** The scheduler-lock port, routed by `DATA_STORE` (`mongo` default, `postgres` fail-closed). */
export const SCHEDULER_LOCK_PORT_PROVIDER: Provider = {
  provide: SchedulerLockPort,
  useFactory: (
    pool: Pool | null | undefined,
    lockModel: Model<SchedulerLock> | undefined,
  ): SchedulerLockPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresSchedulerLockAdapter(pool);
    }
    if (!lockModel) {
      throw new Error(
        'MongoSchedulerLockAdapter requires SchedulerLock model when DATA_STORE is mongo.',
      );
    }
    return new MongoSchedulerLockAdapter(lockModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(SchedulerLock.name), optional: true },
  ],
};
