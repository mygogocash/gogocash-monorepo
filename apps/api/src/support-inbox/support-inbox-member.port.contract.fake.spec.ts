import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';
import { describeSupportInboxMemberPortContract } from './support-inbox-member.port.contract';
import {
  fakeSupportInboxMemberStore,
  storedMemberRow,
} from './testing/fake-support-inbox-member-store';

/**
 * The member port contract on the real adapter over an in-memory store, so
 * CI (which skips the replica-set spec) still runs it (#6468 Part 10a). The
 * store compares as MongoDB does and casts only an `_id` in a filter; see
 * `testing/fake-support-inbox-member-store.ts`.
 */
const store = fakeSupportInboxMemberStore();
const broken = fakeSupportInboxMemberStore({ down: true });

describeSupportInboxMemberPortContract('the adapter over a fake store', () => ({
  port: () => new MongoSupportInboxMemberAdapter(store.users as never),
  reset: async () => store.reset(),
  storeMember: async (row) => {
    store.rows.push(storedMemberRow(row));
  },
  brokenPort: () => new MongoSupportInboxMemberAdapter(broken.users as never),
}));
