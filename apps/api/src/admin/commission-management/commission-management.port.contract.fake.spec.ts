import { fakeCatalogueModels } from '../testing/fake-catalogue-models';
import { MongoCommissionManagementAdapter } from './commission-management.mongo.adapter';
import { describeCommissionManagementPortContract } from './commission-management.port.contract';

/**
 * #6402 Part 41: the commission management port's shared contract, run in CI
 * on the REAL MongoDB adapter over in-memory models (filters cast as the
 * schema casts them, values compared as MongoDB compares them, `$set` writes
 * with Mongoose's update time, a call the adapter does not send refused). The
 * same contract runs on a real replica set in
 * `commission-management.port.contract.mongo.spec.ts`.
 */
describeCommissionManagementPortContract('in-memory models', () => {
  let models = fakeCatalogueModels();
  return {
    port: () =>
      new MongoCommissionManagementAdapter(
        models.offers as never,
        models.feeRates as never,
      ),
    reset: async () => {
      models = fakeCatalogueModels();
    },
    storeProgrammes: async (...rows) => {
      models.offers.docs.push(...rows.map((row) => ({ ...row })));
    },
    storeFeeRates: async (...rows) => {
      models.feeRates.docs.push(...rows.map((row) => ({ ...row })));
    },
    storedProgramme: async (id) => {
      const row = models.offers.docs.find(
        (doc) => String(doc._id) === id.toHexString(),
      );
      return row ? { ...row } : null;
    },
    brokenPort: () => {
      const broken = fakeCatalogueModels();
      broken.offers.failWith = new Error('store down');
      broken.feeRates.failWith = new Error('store down');
      return new MongoCommissionManagementAdapter(
        broken.offers as never,
        broken.feeRates as never,
      );
    },
    portWithoutFeeStructure: () =>
      new MongoCommissionManagementAdapter(models.offers as never),
  };
});
