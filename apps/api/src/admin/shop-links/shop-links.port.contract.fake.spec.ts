import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoShopLinksAdapter } from './shop-links.mongo.adapter';
import { describeShopLinksPortContract } from './shop-links.port.contract';
import {
  BROKEN_SHOP_LINKS_STORE_MESSAGE,
  brokenShopLinksModel,
  fakeShopLinksStores,
} from './testing/fake-shop-links-store';

/**
 * #6402 Part 30: the shop-links port's contract on the real MongoDB adapter
 * over in-memory stand-ins for its four models and its connection
 * (`testing/fake-shop-links-store.ts`), so the contract runs in CI, where the
 * real-MongoDB spec skips.
 */
describeShopLinksPortContract('in-memory stand-ins (CI)', () => {
  const stores = fakeShopLinksStores();
  const adapterOver = (conversionModel: unknown) =>
    new MongoShopLinksAdapter(
      stores.shopLinkModel as never,
      stores.offerModel as never,
      conversionModel as never,
      stores.involveShopModel as never,
    );
  return {
    port: () => adapterOver(stores.conversionModel),
    transactions: () => new MongoTransactionAdapter(stores.connection as never),
    reset: async () => stores.clear(),
    buildFences: async (which) => {
      if (which !== 'feed-shop') stores.buildFence('link-key');
      if (which !== 'link-key') stores.buildFence('feed-shop');
    },
    insert: async (rows) => stores.insert(rows),
    storedShopLinks: async () => stores.storedShopLinks(),
    idOf: (hex) => new Types.ObjectId(hex),
    hexOf: (id) => (id as Types.ObjectId).toHexString(),
    brokenPort: () =>
      new MongoShopLinksAdapter(
        brokenShopLinksModel() as never,
        brokenShopLinksModel() as never,
        brokenShopLinksModel() as never,
        brokenShopLinksModel() as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_SHOP_LINKS_STORE_MESSAGE,
    slowConversionsPort: async (msPerRow) =>
      adapterOver(stores.slowConversionModel(msPerRow)),
    isTimeLimitError: (error) =>
      (error as { codeName?: unknown } | null)?.codeName === 'MaxTimeMSExpired',
  };
});
