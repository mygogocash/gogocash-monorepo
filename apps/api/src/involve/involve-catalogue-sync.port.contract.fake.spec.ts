import { Types } from 'mongoose';

import {
  isMongoDuplicateKey,
  MongoTransactionAdapter,
} from 'src/data-access/transaction.mongo.adapter';

import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import {
  describeInvolveCatalogueSyncPortContract,
  type SeedRow,
  type StoredRow,
} from './involve-catalogue-sync.port.contract';
import { FakeCatalogueSyncStore } from './testing/fake-involve-catalogue-sync-models';

/**
 * #6465 Part 9: the catalogue-sync port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its two models, and the real
 * `MongoTransactionAdapter` over their connection, so the adapter's own calls
 * and its use of the transaction token are part of the CI gate;
 * `involve-catalogue-sync.port.contract.mongo.spec.ts` runs the same contract
 * on a real replica set.
 */
const store = FakeCatalogueSyncStore.working();
const broken = FakeCatalogueSyncStore.broken();

const adapterOn = (on: FakeCatalogueSyncStore) =>
  new MongoInvolveCatalogueSyncAdapter(
    on.offerModel as never,
    on.feeRateModel as never,
  );

/** `id` becomes an ObjectId `_id`. */
const asStored = ({ id, ...fields }: SeedRow) => ({
  _id: new Types.ObjectId(id),
  ...fields,
});

/** Each ObjectId as hex, in `_id` order. */
const asHex = (rows: Record<string, unknown>[]): StoredRow[] =>
  rows
    .map(
      (row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            value instanceof Types.ObjectId ? value.toHexString() : value,
          ]),
        ) as StoredRow,
    )
    .sort((a, b) => a._id.localeCompare(b._id));

describeInvolveCatalogueSyncPortContract('in-memory models', () => ({
  port: () => adapterOn(store),
  brokenPort: () => adapterOn(broken),
  reset: async () => store.reset(),
  seedOffers: async (rows) => store.insertOffers(rows.map(asStored)),
  seedFeeRates: async (rows) => store.insertFeeRates(rows.map(asStored)),
  storedOffers: async () => asHex(store.offerRows()),
  offerId: (id) => new Types.ObjectId(id),
  isStoreDuplicate: isMongoDuplicateKey,
  run: (fn) => new MongoTransactionAdapter(store.connection as never).run(fn),
}));
