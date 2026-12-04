import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoStuckReservationsAdapter } from './stuck-reservations.mongo.adapter';
import { describeStuckReservationsPortContract } from './stuck-reservations.port.contract';
import {
  fakeStuckReservationsStore,
  isFakeStuckReservationsDown,
} from './testing/fake-stuck-reservations-store';

/**
 * #6402 Part 32: the stuck-reservations port's contract on the real MongoDB
 * adapter and the real transaction adapter, over in-memory stand-ins for the
 * Deeplink model, the reservations' raw collection and the connection
 * (`testing/fake-stuck-reservations-store.ts`), so the contract runs in CI,
 * where the real-MongoDB spec skips.
 */
describeStuckReservationsPortContract('in-memory stand-ins (CI)', () => {
  const store = fakeStuckReservationsStore();
  return {
    port: () => new MongoStuckReservationsAdapter(store.model as never),
    transactions: () => new MongoTransactionAdapter(store.connection as never),
    reset: async () => store.clear(),
    insertReservations: async (rows) => store.insertReservations(rows),
    insertDeeplinks: async (rows) => store.insertDeeplinks(rows),
    changeReservation: async (id, set, unset) =>
      store.changeReservation(id, set, unset),
    storedReservations: async () => store.storedReservations(),
    brokenPort: () =>
      new MongoStuckReservationsAdapter(store.brokenModel as never),
    isStoreDownError: isFakeStuckReservationsDown,
  };
});
