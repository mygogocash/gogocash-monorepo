import { fakeCatalogueModels } from '../testing/fake-catalogue-models';
import { MongoAffiliateCatalogAdapter } from './affiliate-catalog.mongo.adapter';
import { describeAffiliateCatalogPortContract } from './affiliate-catalog.port.contract';

/**
 * #6402 Part 41: the catalogue coverage port's shared contract, run in CI on
 * the REAL MongoDB adapter over in-memory models (the `$group` evaluated as
 * MongoDB evaluates it, a missing source apart from null, a stage or
 * operator the read does not send refused). The same contract runs on a real
 * replica set in `affiliate-catalog.port.contract.mongo.spec.ts`.
 */
describeAffiliateCatalogPortContract('in-memory models', () => {
  let models = fakeCatalogueModels();
  return {
    port: () => new MongoAffiliateCatalogAdapter(models.offers as never),
    reset: async () => {
      models = fakeCatalogueModels();
    },
    storeProgrammes: async (...rows) => {
      models.offers.docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeCatalogueModels();
      broken.offers.failWith = new Error('store down');
      return new MongoAffiliateCatalogAdapter(broken.offers as never);
    },
  };
});
