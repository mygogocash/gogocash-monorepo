import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import { describeBrandPagesPortContract } from './brand-pages.port.contract';
import { FakeBrandPagesStore } from './testing/fake-brand-pages-models';

/**
 * #6402 Part 40a: the brand pages port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its four models, and the real
 * `MongoTransactionAdapter` over their connection, so the adapter's own calls
 * and its use of the transaction token are part of the CI gate;
 * `brand-pages.port.contract.mongo.spec.ts` runs the same contract on a real
 * replica set.
 */
const store = FakeBrandPagesStore.working();
const broken = FakeBrandPagesStore.broken();

const adapterOn = (on: FakeBrandPagesStore) =>
  new MongoBrandPagesAdapter(
    on.offerModel as never,
    on.brandModel as never,
    on.couponModel as never,
    on.feeRateModel as never,
  );

/** A key whose value is undefined is dropped: the driver would store it as null. */
const definedOnly = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

describeBrandPagesPortContract('fake models', () => ({
  port: () => adapterOn(store),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows.map(definedOnly)),
  stored: async (kind) => store.rows(kind),
  brokenPort: () => adapterOn(broken),
}));
