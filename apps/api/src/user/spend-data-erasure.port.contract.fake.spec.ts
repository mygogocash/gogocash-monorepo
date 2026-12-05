import { mongo } from 'mongoose';

import { failingSpendModel, FakeSpendModel } from './spend-data-erasure.fake';
import { MongoSpendDataErasureAdapter } from './spend-data-erasure.mongo.adapter';
import {
  describeMongoSpendDataErasureAdapter,
  describeSpendDataErasurePortContract,
  SPEND_COLLECTIONS,
  type SpendCollection,
  type SpendDataErasureContractHarness,
  type SpendRow,
} from './spend-data-erasure.port.contract';

/**
 * The GoGoSpend erasure port's shared contract, run in CI (#6404 Part 7):
 * the real MongoDB adapter over in-memory collections that compare as
 * MongoDB compares and throw on anything the adapter does not send. The
 * same contract runs on a replica set in
 * `spend-data-erasure.port.contract.mongo.spec.ts`.
 */
function fakeHarness(): SpendDataErasureContractHarness {
  let models = new Map<SpendCollection, FakeSpendModel>();
  const adapterOver = (model: (collection: SpendCollection) => unknown) =>
    new MongoSpendDataErasureAdapter(
      model('spend_import_jobs') as never,
      model('spend_wallets') as never,
      model('spend_categories') as never,
      model('spend_txs') as never,
      model('spend_bank_connections') as never,
    );
  return {
    port: () => adapterOver((collection) => models.get(collection)),
    brokenPort: (broken, observeStoreError) => {
      const failure = new mongo.MongoServerError({
        message: `${broken} store refused the call`,
        code: 166,
        codeName: 'CommandNotSupportedOnView',
      });
      observeStoreError(failure);
      return adapterOver((collection) =>
        collection === broken
          ? failingSpendModel(failure)
          : models.get(collection),
      );
    },
    reset: async () => {
      models = new Map(
        SPEND_COLLECTIONS.map((collection) => [
          collection,
          new FakeSpendModel(),
        ]),
      );
    },
    store: async (collection, ...rows) => {
      models.get(collection)!.rows.push(...rows.map((row) => ({ ...row })));
    },
    stored: async (collection) =>
      [...models.get(collection)!.rows]
        .map((row) => ({ ...row }) as SpendRow)
        .sort((a, b) => a._id.toHexString().localeCompare(b._id.toHexString())),
  };
}

describeSpendDataErasurePortContract('in-memory collections', fakeHarness);
describeMongoSpendDataErasureAdapter('in-memory collections', fakeHarness);
