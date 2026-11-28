import { Types } from 'mongoose';

import type { SupportMessageDocument } from './schemas/support-message.schema';
import type { SupportThreadDocument } from './schemas/support-thread.schema';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { describeSupportInboxStorePortContract } from './support-inbox-store.port.contract';
import {
  standInFailingModel,
  standInMessageModel,
  standInThreadModel,
  type StandInStore,
} from './testing/fake-support-inbox-store-models';

/**
 * The same contract on the MongoDB adapter over the in-memory stand-in, so
 * CI (which skips the replica-set spec) still runs it (#6468 Part 9b). The
 * stand-in's rules are in `testing/fake-support-inbox-store-models.ts`.
 */

type Row = Record<string, unknown>;

function byId(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => {
    const left = String(a._id);
    const right = String(b._id);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

describeSupportInboxStorePortContract('in-memory stand-in', () => {
  const store: StandInStore = { threads: [], messages: [] };
  return {
    store: () =>
      new MongoSupportInboxStoreAdapter(
        standInThreadModel(store),
        standInMessageModel(store),
      ),
    failing: () =>
      new MongoSupportInboxStoreAdapter(
        standInFailingModel<SupportThreadDocument>(),
        standInFailingModel<SupportMessageDocument>(),
      ),
    reset: async () => {
      store.threads.length = 0;
      store.messages.length = 0;
    },
    seed: async (rows) => {
      for (const row of rows.threads ?? []) store.threads.push({ ...row });
      for (const row of rows.messages ?? []) store.messages.push({ ...row });
    },
    threads: async () => byId(store.threads.map((row) => ({ ...row }))),
    messages: async () => byId(store.messages.map((row) => ({ ...row }))),
    removeThread: async (id) => {
      const index = store.threads.findIndex(
        (row) => String(row._id) === new Types.ObjectId(id).toHexString(),
      );
      if (index >= 0) store.threads.splice(index, 1);
    },
  };
});
