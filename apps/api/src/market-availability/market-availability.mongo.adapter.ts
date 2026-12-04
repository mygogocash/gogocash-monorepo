import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  LegalDocument,
  type LegalDocumentDocument,
} from '../legal-documents/schemas/legal-document.schema';
import {
  FeeRate,
  type FeeRateDocument,
} from '../withdraw/schemas/feeRate.schema';
import {
  MarketAvailabilityPort,
  type MarketAvailabilitySet,
  type StoredFeeRate,
  type StoredLegalDocumentMarket,
  type StoredMarketAvailabilityRow,
} from './market-availability.port';
import {
  MarketAvailabilityEntry,
  type MarketAvailabilityEntryDocument,
} from './schemas/market-availability.schema';

/**
 * `MarketAvailabilityPort` on MongoDB, the `market_availability` collection
 * (#6396 Part 3), and since Part 9 the two read-only lookups the readiness
 * report makes in collections other modules own (`feerates`,
 * `legal_documents`). Each method sends the query the service sent before
 * the move:
 * - `readRows`: `find()`, `lean()`, `exec()`, with no filter, projection
 *   or sort;
 * - `writeRow`: `updateOne({ market }, { $set }, { upsert: true })`, with
 *   no `exec()`. `$set` is the document the service built, unchanged;
 * - `readFeeRate`: `findOne()`, `lean()`, `exec()`, with no filter;
 * - `readLegalDocumentMarkets`: `find({ market: { $ne: null } }, { market:
 *   1 })`, `lean()`, `exec()`. Each answer keeps only `market`.
 */
@Injectable()
export class MongoMarketAvailabilityAdapter extends MarketAvailabilityPort {
  constructor(
    @InjectModel(MarketAvailabilityEntry.name)
    private readonly entryModel: Model<MarketAvailabilityEntryDocument>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRateDocument>,
    @InjectModel(LegalDocument.name)
    private readonly legalDocumentModel: Model<LegalDocumentDocument>,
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

  /**
   * Not `async`: it hands back the query's own promise, so a failed fee read
   * rejects the readiness report in the same microtask turn as before the
   * move. An `async` wrapper adds turns, and the reads started beside it
   * then reach the wire before the failure lands (recorded step
   * `07-view-fee-down` holds no command).
   */
  readFeeRate(): Promise<StoredFeeRate | null> {
    return this.feeRateModel.findOne().lean<StoredFeeRate>().exec();
  }

  async readLegalDocumentMarkets(): Promise<StoredLegalDocumentMarket[]> {
    const documents = await this.legalDocumentModel
      .find({ market: { $ne: null } }, { market: 1 })
      .lean()
      .exec();
    return documents.map((document) => ({ market: document.market }));
  }
}

/** The market-availability port, on MongoDB, for a module's providers. */
export const MARKET_AVAILABILITY_PORT_PROVIDER: Provider = {
  provide: MarketAvailabilityPort,
  useClass: MongoMarketAvailabilityAdapter,
};
