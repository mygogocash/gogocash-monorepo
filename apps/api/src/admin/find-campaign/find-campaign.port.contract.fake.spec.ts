import { fakeCatalogueModels } from '../testing/fake-catalogue-models';
import { MongoFindCampaignAdapter } from './find-campaign.mongo.adapter';
import { describeFindCampaignPortContract } from './find-campaign.port.contract';

/**
 * #6402 Part 41: the Find a campaign port's shared contract, run in CI on the
 * REAL MongoDB adapter over in-memory models (filters cast as the schema
 * casts them, values compared as MongoDB compares them, a call the reads do
 * not send refused). The same contract runs on a real replica set in
 * `find-campaign.port.contract.mongo.spec.ts`.
 */
describeFindCampaignPortContract('in-memory models', () => {
  let models = fakeCatalogueModels();
  const adapterOn = (on: typeof models) =>
    new MongoFindCampaignAdapter(on.offers as never, on.brands as never);
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = fakeCatalogueModels();
    },
    storeProgrammes: async (...rows) => {
      models.offers.docs.push(...rows.map((row) => ({ ...row })));
    },
    storeBrands: async (...rows) => {
      models.brands.docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeCatalogueModels();
      broken.offers.failWith = new Error('store down');
      broken.brands.failWith = new Error('store down');
      return adapterOn(broken);
    },
  };
});
