import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { describeSupportInboxMemberRecordsPortContract } from './support-inbox-member-records.port.contract';
import {
  fakeSupportInboxMemberRecordsStore,
  storedMemberRecordRow,
  type FakeSupportInboxMemberRecordsStore,
} from './testing/fake-support-inbox-member-records-store';

/**
 * The member-records port contract on the real adapter over an in-memory
 * store, so CI (which skips the replica-set spec) still runs it (#6468 Part
 * 10b). The store compares and sorts as MongoDB does and casts only an
 * `_id` in a filter; see
 * `testing/fake-support-inbox-member-records-store.ts`.
 */
const store = fakeSupportInboxMemberRecordsStore();
const broken = fakeSupportInboxMemberRecordsStore({ down: true });

const adapterOver = (models: FakeSupportInboxMemberRecordsStore) =>
  new MongoSupportInboxMemberRecordsAdapter(
    models.missingOrders as never,
    models.withdraws as never,
    models.conversions as never,
  );

describeSupportInboxMemberRecordsPortContract(
  'the adapter over a fake store',
  () => ({
    port: () => adapterOver(store),
    reset: async () => store.reset(),
    storeClaim: async (row) => {
      store.claims.push(storedMemberRecordRow(row));
    },
    storeWithdrawal: async (row) => {
      store.withdrawals.push(storedMemberRecordRow(row));
    },
    storeConversion: async (row) => {
      store.conversionRows.push(storedMemberRecordRow(row));
    },
    brokenPort: () => adapterOver(broken),
  }),
);
