import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { describeSupportInboxThreadPortContract } from './support-inbox-thread.port.contract';
import {
  fakeSupportInboxThreadStore,
  inIdOrder,
  readMessageRow,
  readThreadRow,
  storedMemberRow,
  storedMessageRow,
  storedThreadRow,
} from './testing/fake-support-inbox-thread-store';

/**
 * The thread port contract on the real adapter over an in-memory store, so CI
 * (which skips the replica-set spec) still runs it (#6468 Part 8). The store
 * compares and orders as MongoDB does and never casts; see
 * `testing/fake-support-inbox-thread-store.ts`.
 */
const store = fakeSupportInboxThreadStore();
const broken = fakeSupportInboxThreadStore({ down: true });

const adapterOver = (models: typeof store) =>
  new MongoSupportInboxThreadAdapter(
    models.threads as never,
    models.messages as never,
    models.users as never,
  );

describeSupportInboxThreadPortContract('the adapter over a fake store', () => ({
  port: () => adapterOver(store),
  reset: async () => store.reset(),
  storeThread: async (row) => {
    store.collections.support_threads.push(storedThreadRow(row));
  },
  storeMessage: async (row) => {
    store.collections.support_messages.push(storedMessageRow(row));
  },
  storeMember: async (row) => {
    store.collections.users.push(storedMemberRow(row));
  },
  storedThreads: async () =>
    inIdOrder(store.collections.support_threads.map(readThreadRow)),
  storedMessages: async () =>
    inIdOrder(store.collections.support_messages.map(readMessageRow)),
  brokenPort: () => adapterOver(broken),
  refusingSystemLines: async (run) => {
    store.refuseSystemLines = true;
    try {
      return await run();
    } finally {
      store.refuseSystemLines = false;
    }
  },
}));
