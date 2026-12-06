import { MongoRewardsReadAdapter } from './rewards-read.mongo.adapter';
import {
  describeRewardsReadPortContract,
  type RewardsReadStore,
} from './rewards-read.port.contract';
import {
  emptyRewardsDb,
  fakeUserModel,
  fakeWalletAdjustmentModel,
  type FakeRewardsCollection,
  type FakeRewardsDb,
  type FakeRewardsReadOptions,
} from './testing/fake-rewards-read-models';

/**
 * #6405 Part 15c: the rewards read port's contract on the REAL adapter over
 * the in-memory models, so the adapter's queries are part of the CI gate
 * (the real-MongoDB leg skips in CI).
 */
const COLLECTIONS: Record<RewardsReadStore, FakeRewardsCollection> = {
  walletAdjustments: 'walletadjustments',
  conversions: 'conversions',
  scheduledRewards: 'scheduled_rewards',
  users: 'users',
  userAdmins: 'useradmins',
};

describeRewardsReadPortContract('in-memory models', () => {
  let db: FakeRewardsDb = emptyRewardsDb();
  const adapterOn = (
    store: () => FakeRewardsDb,
    options: FakeRewardsReadOptions = {},
  ) =>
    new MongoRewardsReadAdapter(
      fakeWalletAdjustmentModel(store(), options) as never,
      fakeUserModel(store(), options) as never,
    );
  // Six reward credits, a second of server time each, past the 5 s limit.
  const slowDb = emptyRewardsDb();
  slowDb.walletadjustments = Array.from({ length: 6 }, () => ({
    type: 'credit',
    amount: 1,
    admin_id: '5f0000000000000000000a01',
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
  }));
  return {
    port: () => adapterOn(() => db),
    brokenPort: () => adapterOn(() => db, { down: true }),
    slowPort: () => adapterOn(() => slowDb, { msPerRow: 1_000 }),
    recordingPort: () => {
      const sent: Array<number | undefined> = [];
      const wallet = fakeWalletAdjustmentModel(db);
      const aggregate = wallet.aggregate;
      wallet.aggregate = (pipeline, options) => {
        sent.push(options?.maxTimeMS);
        return aggregate(pipeline, options);
      };
      return {
        port: new MongoRewardsReadAdapter(
          wallet as never,
          fakeUserModel(db) as never,
        ),
        maxTimeMSSent: () => sent,
      };
    },
    async reset() {
      db = emptyRewardsDb();
    },
    async store(kind, ...rows) {
      db[COLLECTIONS[kind]].push(...rows);
    },
  };
});
