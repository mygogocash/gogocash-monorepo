import type { Model } from 'mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import { MongoAffiliateLifecycleAdapter } from './affiliate-lifecycle.mongo.adapter';

/** Unit specs keep mocking Offer/Brand models; wire them through the adapter. */
export function lifecycleAdapterFromModels(
  offerModel: unknown,
  brandModel: unknown = offerModel,
): MongoAffiliateLifecycleAdapter {
  return new MongoAffiliateLifecycleAdapter(
    offerModel as Model<Offer>,
    brandModel as Model<Brand>,
  );
}
