import type {
  ProviderShopBackfillConversionModel,
  ProviderShopBackfillStore,
} from './provider-shop-backfill';

export function createMongoProviderShopBackfillStore(
  conversionModel: ProviderShopBackfillConversionModel,
): ProviderShopBackfillStore {
  return {
    streamCandidates(filter, projection) {
      return conversionModel.find(filter, projection).lean().cursor();
    },
    applyBatch(operations) {
      // `timestamps: false` keeps updatedAt untouched for re-read windows.
      return conversionModel.bulkWrite(operations, {
        ordered: false,
        timestamps: false,
      });
    },
  };
}
