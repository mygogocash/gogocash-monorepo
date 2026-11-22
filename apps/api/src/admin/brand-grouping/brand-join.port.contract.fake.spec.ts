import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { plainRows } from 'src/offer/offer-plain-rows';

import { MongoBrandJoinAdapter } from './brand-join.mongo.adapter';
import { describeBrandJoinPortContract } from './brand-join.port.contract';
import { FakeBrandJoinStore } from './testing/fake-brand-join-models';

/**
 * #6402 Part 38: the brand join port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its four models, and the real
 * `MongoTransactionAdapter` over their connection, so the adapter's own calls
 * and its use of the transaction token are part of the CI gate;
 * `brand-join.port.contract.mongo.spec.ts` runs the same contract on a real
 * replica set.
 */
const store = FakeBrandJoinStore.working();
const broken = FakeBrandJoinStore.broken();

const adapterOn = (on: FakeBrandJoinStore) =>
  new MongoBrandJoinAdapter(
    on.offerModel as never,
    on.brandModel as never,
    on.joinModel as never,
    on.routeModel as never,
  );

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

/** A key whose value is undefined is dropped: the driver would store it as null. */
const definedOnly = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

describeBrandJoinPortContract('fake models', () => ({
  port: () => adapterOn(store),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows.map(definedOnly)),
  storeIn: async (tx, kind, ...rows) =>
    store.insertIn(mongoSessionOf(tx), kind, rows.map(definedOnly)),
  stored: async (kind) => store.rows(kind).map(textRow),
  brokenPort: () => adapterOn(broken),
}));
