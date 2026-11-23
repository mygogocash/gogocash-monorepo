import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminOfferSaveAdapter } from './admin-offer-save.mongo.adapter';
import { describeAdminOfferSavePortContract } from './admin-offer-save.port.contract';
import {
  FakeOfferSaveStore,
  offerAsRead,
} from './testing/fake-offer-save-models';

/**
 * #6402 Part 43: the admin offer save port's contract in CI. The REAL
 * MongoDB adapter runs over in-memory stand-ins for its two models, and the
 * real `MongoTransactionAdapter` over their connection, so the adapter's own
 * calls and its use of the transaction token are part of the CI gate;
 * `admin-offer-save.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set.
 */
const store = FakeOfferSaveStore.working();
const broken = FakeOfferSaveStore.broken();

const adapterOn = (on: FakeOfferSaveStore, withTerms = true) =>
  new MongoAdminOfferSaveAdapter(
    on.offerModel as never,
    withTerms ? (on.termsModel as never) : undefined,
  );

describeAdminOfferSavePortContract('fake models', () => ({
  port: () => adapterOn(store),
  portWithoutTerms: () => adapterOn(store, false),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  stored: async (kind) => store.rows(kind),
  asRead: (row, options) => offerAsRead(row, options),
  brokenPort: () => adapterOn(broken),
}));
