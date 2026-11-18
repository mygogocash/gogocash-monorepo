import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoPolicyMediaWriteAdapter } from './policy-media-write.mongo.adapter';
import { describePolicyMediaWritePortContract } from './policy-media-write.port.contract';
import {
  FakePolicyMediaWriteStore,
  throwingCommandModel,
} from './testing/fake-policy-media-write-store';

/**
 * The port contract on the real adapter over the in-memory store, so CI
 * (which skips the replica-set spec) runs it too (#6462 Part 6).
 */
describe('MongoPolicyMediaWriteAdapter on the fake store (#6462 Part 6)', () => {
  const store = new FakePolicyMediaWriteStore();

  describePolicyMediaWritePortContract('fake', () => ({
    port: () => new MongoPolicyMediaWriteAdapter(store.commandModel() as never),
    transactions: () =>
      new MongoTransactionAdapter(store.connection() as never),
    brokenPort: () =>
      new MongoPolicyMediaWriteAdapter(throwingCommandModel() as never),
    reset: async () => store.reset(),
    newId: () => new Types.ObjectId(),
    sameId: (left, right) =>
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right),
    storeCommands: async (rows) => store.insert(rows),
    commandRows: async () =>
      [...store.commands].sort((left, right) =>
        String(left._id).localeCompare(String(right._id)),
      ),
  }));
});
