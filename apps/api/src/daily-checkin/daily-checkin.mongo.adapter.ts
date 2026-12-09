import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  DailyCheckinPort,
  type NewDailyCheckin,
  type StoredDailyCheckin,
} from './daily-checkin.port';
import {
  DailyCheckinFence,
  type DailyCheckinFenceDocument,
} from './schemas/daily-checkin-fence.schema';
import {
  DailyCheckin,
  type DailyCheckinDocument,
} from './schemas/daily-checkin.schema';

/**
 * `DailyCheckinPort` on MongoDB, the `daily_checkins` collection (#6602
 * Part 1). Each method sends the query the check-in code sent before the
 * move, call for call:
 * - `findRecentForMember`: `find` with the member (and `$lte` the day), sorted
 *   newest day first, limited, `.session(session ?? null)`, `.lean().exec()`;
 * - `insert`: `create([row], { session })` with an array, so the session is
 *   used. The result is not read, so no `toObject()` is needed;
 * - `recordSuccessor`: `updateOne({ _id }, { $set: { next_day_key } })` in the
 *   session;
 * - `fenceFirstClaim`: `updateOne({ user_id }, { $inc: { claims: 1 } },
 *   { upsert: true })` on the fence collection, in the session (#6610);
 * - `listForMember`: `find` sorted oldest day first, lean, no session;
 * - `deleteForMember`: `deleteMany` on the rows, then on the member's fence
 *   row, no session;
 * - `ensureStorage`: `createCollection()` then `createIndexes()`, for the rows
 *   and then for the fence collection.
 *
 * Every read is lean, so the schema has no nested path, getter, transform or
 * Map to compare: a row is the stored document as it was.
 */
@Injectable()
export class MongoDailyCheckinAdapter extends DailyCheckinPort {
  constructor(
    @InjectModel(DailyCheckin.name)
    private readonly checkinModel: Model<DailyCheckinDocument>,
    @InjectModel(DailyCheckinFence.name)
    private readonly fenceModel: Model<DailyCheckinFenceDocument>,
  ) {
    super();
  }

  async findRecentForMember(
    userId: Types.ObjectId,
    options: { limit: number; throughDay?: string },
    tx?: TransactionToken,
  ): Promise<StoredDailyCheckin[]> {
    const session = tx ? mongoSessionOf(tx) : undefined;
    return (await this.checkinModel
      .find(
        options.throughDay !== undefined
          ? { user_id: userId, day_key: { $lte: options.throughDay } }
          : { user_id: userId },
      )
      .sort({ day_key: -1 })
      .limit(options.limit)
      .session(session ?? null)
      .lean()
      .exec()) as unknown as StoredDailyCheckin[];
  }

  async insert(row: NewDailyCheckin, tx: TransactionToken): Promise<void> {
    try {
      await this.checkinModel.create([row], { session: mongoSessionOf(tx) });
    } catch (error) {
      // The server has aborted the transaction. Poison the token so a caller
      // that swallows this error still cannot commit.
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async recordSuccessor(
    id: Types.ObjectId,
    nextDayKey: string,
    tx: TransactionToken,
  ): Promise<void> {
    await this.checkinModel
      .updateOne({ _id: id }, { $set: { next_day_key: nextDayKey } })
      .session(mongoSessionOf(tx))
      .exec();
  }

  async fenceFirstClaim(
    userId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<void> {
    await this.fenceModel
      .updateOne({ user_id: userId }, { $inc: { claims: 1 } }, { upsert: true })
      .session(mongoSessionOf(tx))
      .exec();
  }

  async listForMember(userId: Types.ObjectId): Promise<StoredDailyCheckin[]> {
    return (await this.checkinModel
      .find({ user_id: userId })
      .sort({ day_key: 1 })
      .lean()) as unknown as StoredDailyCheckin[];
  }

  async deleteForMember(userId: Types.ObjectId): Promise<number> {
    const result = await this.checkinModel.deleteMany({ user_id: userId });
    // The member's fence row goes with their check-ins: it is keyed on them.
    await this.fenceModel.deleteMany({ user_id: userId });
    return result.deletedCount ?? 0;
  }

  async ensureStorage(): Promise<void> {
    await this.checkinModel.createCollection();
    await this.checkinModel.createIndexes();
    await this.fenceModel.createCollection();
    await this.fenceModel.createIndexes();
  }
}

/** The daily check-in port, switching between MongoDB and Postgres on `DATA_STORE`. */
export const DAILY_CHECKIN_PORT_PROVIDER: Provider = {
  provide: DailyCheckinPort,
  useFactory: (
    pool: Pool | null | undefined,
    checkinModel: Model<DailyCheckinDocument> | undefined,
    fenceModel: Model<DailyCheckinFenceDocument> | undefined,
  ): DailyCheckinPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      const { DailyCheckinPostgresAdapter } =
        require('./daily-checkin.postgres.adapter') as typeof import('./daily-checkin.postgres.adapter');
      return new DailyCheckinPostgresAdapter(pool);
    }
    if (!checkinModel || !fenceModel) {
      throw new Error(
        'DailyCheckin and DailyCheckinFence models are required when DATA_STORE is mongo',
      );
    }
    return new MongoDailyCheckinAdapter(checkinModel, fenceModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(DailyCheckin.name), optional: true },
    { token: getModelToken(DailyCheckinFence.name), optional: true },
  ],
};
