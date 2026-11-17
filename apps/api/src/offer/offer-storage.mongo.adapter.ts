import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { LANDING_RAIL_MARKET_INDEX_NAME } from './landing-rail-market-index.reporter';
import {
  OfferStoragePort,
  type LandingRailStorageReady,
  type SpecificPageBannerStorageReady,
} from './offer-storage.port';
import { Banner } from './schemas/banner.schema';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { Offer } from './schemas/offer.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME } from './specific-page-banner-market-index.reporter';

const LEGACY_RAIL_ID_KEY = JSON.stringify({ railId: 1 });
const LEGACY_TARGET_KEY = JSON.stringify({ target: 1 });
const CLONED_HOME_MARKET_KEY = JSON.stringify({ market: 1 });

/**
 * `OfferStoragePort` on MongoDB (#6463 Part 7). The three methods send the
 * commands the reporters and `OfferService.migrateLegacyOfferIndex` sent
 * before the move, on the same collections, and return only the names those
 * callers logged. A store error is rethrown, so the caller still logs its
 * warning and startup still continues.
 */
@Injectable()
export class MongoOfferStorageAdapter extends OfferStoragePort {
  constructor(
    @InjectModel(LandingRailConfig.name)
    private readonly landingRailConfigModel: Model<LandingRailConfig>,
    @InjectModel(SPECIFIC_PAGE_BANNER_MODEL)
    private readonly specificPageBannerModel: Model<Banner>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async ensureLandingRailMarketIndex(): Promise<LandingRailStorageReady> {
    const collection = this.landingRailConfigModel.collection;
    const dbName = this.landingRailConfigModel.db.name;
    await collection.updateMany(
      {
        $or: [{ market: { $exists: false } }, { market: null }, { market: '' }],
      },
      { $set: { market: 'TH' } },
    );

    const indexes = await collection.indexes();
    const legacy = indexes.find(
      (index) =>
        JSON.stringify(index.key) === LEGACY_RAIL_ID_KEY &&
        index.unique === true &&
        index.name !== LANDING_RAIL_MARKET_INDEX_NAME,
    );
    if (legacy?.name) {
      await collection.dropIndex(legacy.name);
    }

    await collection.createIndex(
      { railId: 1, market: 1 },
      { unique: true, name: LANDING_RAIL_MARKET_INDEX_NAME },
    );
    return { dbName, droppedLegacyName: legacy?.name ?? null };
  }

  async ensureSpecificPageBannerMarketIndex(): Promise<SpecificPageBannerStorageReady> {
    const collection = this.specificPageBannerModel.collection;
    const dbName = this.specificPageBannerModel.db.name;
    const indexes = await collection.indexes();
    const droppedNames: string[] = [];
    for (const index of indexes) {
      const key = JSON.stringify(index.key);
      const dropLegacyTarget =
        key === LEGACY_TARGET_KEY &&
        index.unique === true &&
        index.name !== SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME;
      const dropClonedHomeMarket =
        key === CLONED_HOME_MARKET_KEY && index.unique === true;
      if ((dropLegacyTarget || dropClonedHomeMarket) && index.name) {
        await collection.dropIndex(index.name);
        droppedNames.push(index.name);
      }
    }

    await collection.createIndex(
      { target: 1, market: 1 },
      {
        unique: true,
        sparse: true,
        name: SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME,
      },
    );
    return { dbName, droppedNames };
  }

  async dropLegacyOfferIndex(): Promise<boolean> {
    const indexes = await this.offerModel.collection.indexes();
    const legacy = indexes.find((idx) => idx.name === 'offer_id_1');
    if (legacy) {
      await this.offerModel.collection.dropIndex('offer_id_1');
      return true;
    }
    return false;
  }
}

/** The offer storage port, on MongoDB, for `OfferModule`'s providers. */
export const OFFER_STORAGE_PORT_PROVIDER: Provider = {
  provide: OfferStoragePort,
  useClass: MongoOfferStorageAdapter,
};
