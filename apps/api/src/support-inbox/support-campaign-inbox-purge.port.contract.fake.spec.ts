import { MongoSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.mongo.adapter';
import { describeSupportCampaignInboxPurgePortContract } from './support-campaign-inbox-purge.port.contract';
import {
  fakeSupportCampaignInboxPurgeStore,
  type FakeSupportCampaignInboxPurgeStore,
} from './testing/fake-support-campaign-inbox-purge-store';

/**
 * The "GoGoCash updates" purge port contract on the real adapter over an
 * in-memory store, so CI (which skips the replica-set spec) still runs it
 * (#6468 Part 10c). The store compares as MongoDB does and does not cast; see
 * `testing/fake-support-campaign-inbox-purge-store.ts`.
 */
const store = fakeSupportCampaignInboxPurgeStore();
const broken = fakeSupportCampaignInboxPurgeStore({ down: true });

const adapterOver = (models: FakeSupportCampaignInboxPurgeStore) =>
  new MongoSupportCampaignInboxPurgeAdapter(
    models.items as never,
    models.cursors as never,
  );

describeSupportCampaignInboxPurgePortContract(
  'the adapter over a fake store',
  () => ({
    port: () => adapterOver(store),
    reset: async () => store.reset(),
    storeItem: async (row) => store.storeItem(row),
    storeCursor: async (row) => store.storeCursor(row),
    storedItemIds: async () => store.itemIds(),
    storedCursorIds: async () => store.cursorIds(),
    brokenPort: () => adapterOver(broken),
  }),
);
