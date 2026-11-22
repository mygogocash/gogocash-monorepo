import { FakeSpendPort } from './spend.port.fake';
import { describeSpendPortContract } from './spend.port.contract';

describe('FakeSpendPort (CI)', () => {
  let fake: FakeSpendPort;

  describeSpendPortContract('fake store', () => ({
    port: () => fake,
    reset: async () => {
      fake = new FakeSpendPort();
    },
    brokenPort: () => {
      const broken = new FakeSpendPort();
      broken.failWith = new Error('database unavailable');
      return broken;
    },
    storeWallet: async (row) => {
      fake.wallets.push(row);
    },
    storeCategory: async (row) => {
      fake.categories.push(row);
    },
    storeTx: async (row) => {
      fake.txs.push(row);
    },
    countWallets: async (userId) =>
      fake.wallets.filter((row) => String(row.user_id) === userId).length,
    countCategories: async (userId) =>
      fake.categories.filter((row) => String(row.user_id) === userId).length,
    countTxs: async (userId) =>
      fake.txs.filter((row) => String(row.user_id) === userId).length,
  }));
});
