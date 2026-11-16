import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  MarketAvailabilityPort,
  type MarketAvailabilitySet,
  type StoredMarketAvailabilityRow,
} from './market-availability.port';
import {
  MarketAvailabilityEntry,
  type MarketAvailabilityEntryDocument,
} from './schemas/market-availability.schema';

/**
 * `MarketAvailabilityPort` on MongoDB, the `market_availability` collection
 * (#6396 Part 3). Each method sends the query the service sent before the
 * move:
 * - `readRows`: `find()`, `lean()`, `exec()`, with no filter, projection
 *   or sort;
 * - `writeRow`: `updateOne({ market }, { $set }, { upsert: true })`, with
 *   no `exec()`. `$set` is the document the service built, unchanged.
 */
@Injectable()
export class MongoMarketAvailabilityAdapter extends MarketAvailabilityPort {
  constructor(
    @InjectModel(MarketAvailabilityEntry.name)
    private readonly entryModel: Model<MarketAvailabilityEntryDocument>,
  ) {
    super();
  }

  async readRows(): Promise<StoredMarketAvailabilityRow[]> {
    return (await this.entryModel
      .find()
      .lean()
      .exec()) as StoredMarketAvailabilityRow[];
  }

  async writeRow(market: string, set: MarketAvailabilitySet): Promise<void> {
    await this.entryModel.updateOne(
      { market },
      { $set: set },
      { upsert: true },
    );
  }
}

/** The market-availability port, on MongoDB, for a module's providers. */
export const MARKET_AVAILABILITY_PORT_PROVIDER: Provider = {
  provide: MarketAvailabilityPort,
  useClass: MongoMarketAvailabilityAdapter,
};
