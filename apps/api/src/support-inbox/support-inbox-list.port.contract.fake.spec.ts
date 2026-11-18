import { Types } from 'mongoose';

import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { describeSupportInboxListPortContract } from './support-inbox-list.port.contract';
import { fakeSupportInboxListStore } from './testing/fake-support-inbox-list-store';

/**
 * The inbox list port contract on the real adapter over an in-memory store,
 * so CI (which skips the replica-set spec) still runs it (#6468 Part 7a). The
 * store reads each pipeline stage as MongoDB does and never casts; see
 * `testing/fake-support-inbox-list-store.ts`.
 */

type Row = Record<string, unknown>;

/** A fixture as the store holds it: the named ids as ObjectIds, and `undefined` left out. */
function stored(row: object, idKeys: readonly string[]): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined) continue;
    out[key] =
      idKeys.includes(key) && typeof value === 'string'
        ? new Types.ObjectId(value)
        : value;
  }
  return out;
}

const store = fakeSupportInboxListStore();
const broken = fakeSupportInboxListStore({ down: true });

describeSupportInboxListPortContract('the adapter over a fake store', () => ({
  port: () =>
    new MongoSupportInboxListAdapter(
      store.threads as never,
      store.users as never,
    ),
  reset: async () => store.reset(),
  storeThread: async (row) => {
    store.collections.support_threads.push(
      stored(row, ['_id', 'gogocash_user_id']),
    );
  },
  storeMessage: async (row) => {
    store.collections.support_messages.push(stored(row, ['_id', 'thread_id']));
  },
  storeMember: async (row) => {
    store.collections.users.push(stored(row, ['_id']));
  },
  brokenPort: () =>
    new MongoSupportInboxListAdapter(
      broken.threads as never,
      broken.users as never,
    ),
}));
