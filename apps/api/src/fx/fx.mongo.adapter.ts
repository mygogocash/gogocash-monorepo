import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  isMongoDuplicateKey,
} from 'src/data-access/transaction.mongo.adapter';

import { fallbackRefusalUpdate, outageAfterFailure } from './fx-health-update';
import {
  FxPort,
  type FxSnapshotUpsertResult,
  type FxSnapshotWrite,
  type StoredFxHealth,
  type StoredFxSnapshot,
} from './fx.port';
import { PostgresFxAdapter } from './fx.postgres.adapter';
import { FxRateSnapshot } from './schemas/fx-rate-snapshot.schema';
import { FxSourceHealth } from './schemas/fx-source-health.schema';

/**
 * `FxPort` on MongoDB (#6396 Part 1). The commands are the ones the three FX
 * services sent before the move. Snapshot reads are `findById().lean()`.
 * Snapshot writes are the conditional upsert. Health writes are the
 * aggregation-pipeline updates, with `updatePipeline: true`, and the deletes.
 * A duplicate key on the snapshot upsert is `'duplicate'`. Every other store
 * error is rethrown, so the service still sees the driver's error name.
 */
@Injectable()
export class MongoFxAdapter extends FxPort {
  constructor(
    @InjectModel(FxRateSnapshot.name)
    private readonly snapshotModel: Model<FxRateSnapshot>,
    @InjectModel(FxSourceHealth.name)
    private readonly healthModel: Model<FxSourceHealth>,
  ) {
    super();
  }

  async findSnapshot(id: string): Promise<StoredFxSnapshot | null> {
    return (await this.snapshotModel
      .findById(id)
      .lean()
      .exec()) as StoredFxSnapshot | null;
  }

  async upsertSnapshotIfOlder(
    id: string,
    write: FxSnapshotWrite,
  ): Promise<FxSnapshotUpsertResult> {
    try {
      await this.snapshotModel
        .updateOne(
          { _id: id, fetched_at: { $lt: write.fetched_at } },
          {
            $set: {
              rates: write.rates,
              fetched_at: write.fetched_at,
              source: write.source,
              bot_day: write.bot_day,
            },
          },
          { upsert: true },
        )
        .exec();
      return 'stored';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async deleteHealth(id: string): Promise<void> {
    await this.healthModel.deleteOne({ _id: id }).exec();
  }

  async noteHealthFailure(
    id: string,
    at: Date,
  ): Promise<StoredFxHealth | null> {
    return (await this.healthModel
      .findOneAndUpdate({ _id: id }, outageAfterFailure(at), {
        upsert: true,
        returnDocument: 'after',
        updatePipeline: true,
      })
      .lean()
      .exec()) as StoredFxHealth | null;
  }

  async noteHealthRefusal(
    id: string,
    pairs: readonly string[],
    at: Date,
  ): Promise<StoredFxHealth | null> {
    return (await this.healthModel
      .findOneAndUpdate({ _id: id }, fallbackRefusalUpdate(pairs, at), {
        upsert: true,
        returnDocument: 'after',
        updatePipeline: true,
      })
      .lean()
      .exec()) as StoredFxHealth | null;
  }

  async removeRefusedPairs(
    ids: readonly string[],
    pairs: readonly string[],
  ): Promise<number> {
    const cleared = await this.healthModel
      .updateMany(
        { _id: { $in: ids }, refused_pairs: { $in: pairs } },
        [
          {
            $set: {
              refused_pairs: {
                $setDifference: [
                  { $ifNull: ['$refused_pairs', []] },
                  { $literal: pairs },
                ],
              },
            },
          },
        ],
        { updatePipeline: true },
      )
      .exec();
    return cleared?.modifiedCount ?? 0;
  }

  async deleteClearedRefusals(ids: readonly string[], at: Date): Promise<void> {
    await this.healthModel
      .deleteMany({
        _id: { $in: ids },
        refused_pairs: { $size: 0 },
        last_failed_at: { $lte: at },
      })
      .exec();
  }
}

/** The FX port, routed by `DATA_STORE` (`mongo` default, `postgres` fail-closed). */
export const FX_PORT_PROVIDER: Provider = {
  provide: FxPort,
  useFactory: (
    pool: Pool | null | undefined,
    snapshotModel: Model<FxRateSnapshot> | undefined,
    healthModel: Model<FxSourceHealth> | undefined,
  ): FxPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresFxAdapter(pool);
    }
    if (!snapshotModel || !healthModel) {
      throw new Error(
        'MongoFxAdapter requires FxRateSnapshot and FxSourceHealth models when DATA_STORE is mongo.',
      );
    }
    return new MongoFxAdapter(snapshotModel, healthModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(FxRateSnapshot.name), optional: true },
    { token: getModelToken(FxSourceHealth.name), optional: true },
  ],
};
