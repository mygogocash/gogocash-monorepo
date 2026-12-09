import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  requirePlainString,
  sanitizeMongoRecord,
} from 'src/common/mongo-query';

import {
  ShopOrdersWatchRunsPort,
  type ShopOrdersWatchRunWrite,
} from './shop-orders-watch-runs.port';
import { ShopOrdersWatchRun } from './schemas/shop-orders-watch-run.schema';

/**
 * `ShopOrdersWatchRunsPort` on MongoDB (#6401 Part 5). The commands are the
 * ones the runs service sent before the move: `replaceOne` upsert of the
 * day, `deleteMany` of older day ids, `find` of the newest 30 without shops,
 * and `findOne` of one day. The list cap and the read limit are literals, so
 * the contract can pin them without importing this file. Every call uses
 * `.exec()`.
 */
@Injectable()
export class MongoShopOrdersWatchRunsAdapter extends ShopOrdersWatchRunsPort {
  constructor(
    @InjectModel(ShopOrdersWatchRun.name)
    private readonly runModel: Model<ShopOrdersWatchRun>,
  ) {
    super();
  }

  async replaceDay(doc: ShopOrdersWatchRunWrite): Promise<void> {
    const safeId = requirePlainString(doc._id, 'day');
    const safeDoc = sanitizeMongoRecord(
      doc as unknown as Record<string, unknown>,
      'watch run',
    ) as unknown as ShopOrdersWatchRunWrite;
    await this.runModel
      .replaceOne({ _id: safeId }, safeDoc, { upsert: true })
      .exec();
  }

  async deleteOlderThan(beforeDay: string): Promise<void> {
    const safeBeforeDay = requirePlainString(beforeDay, 'day');
    await this.runModel.deleteMany({ _id: { $lt: safeBeforeDay } }).exec();
  }

  async listNewest(): Promise<Array<Record<string, unknown>>> {
    return (await this.runModel
      .find({}, { shops: 0 })
      .sort({ _id: -1 })
      .limit(30)
      .maxTimeMS(3000)
      .lean()
      .exec()) as Array<Record<string, unknown>>;
  }

  async findDay(day: string): Promise<Record<string, unknown> | null> {
    const safeDay = requirePlainString(day, 'day');
    return (await this.runModel
      .findOne({ _id: safeDay })
      .maxTimeMS(3000)
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
  }
}
