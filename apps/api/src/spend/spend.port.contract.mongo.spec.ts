import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { spendIdToObjectId } from './spend.mapping';
import { MongoSpendAdapter } from './spend.mongo.adapter';
import {
  describeSpendPortContract,
  type SpendPortContractHarness,
} from './spend.port.contract';
import {
  SpendCategory,
  SpendCategorySchema,
} from './schemas/spend-category.schema';
import { SpendTx, SpendTxSchema } from './schemas/spend-tx.schema';
import { SpendWallet, SpendWalletSchema } from './schemas/spend-wallet.schema';
import { createFailingView } from 'src/test-support/mongo-port-contract';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoSpendAdapter on a real MongoDB (#6404 Part 3)', () => {
  jest.setTimeout(120_000);
  const database = `data_access_spend_6404_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let wallets: Model<SpendWallet>;
  let categories: Model<SpendCategory>;
  let txs: Model<SpendTx>;
  let brokenTxs: Model<SpendTx>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    wallets = connection.model(SpendWallet.name, SpendWalletSchema);
    categories = connection.model(SpendCategory.name, SpendCategorySchema);
    txs = connection.model(SpendTx.name, SpendTxSchema);
    await Promise.all([
      wallets.createCollection(),
      categories.createCollection(),
      txs.createCollection(),
    ]);
    await Promise.all([
      wallets.createIndexes(),
      categories.createIndexes(),
      txs.createIndexes(),
    ]);
    await createFailingView(connection, txs.collection.name, 'spend_txs_down');
    brokenTxs = connection.model(
      `${SpendTx.name}Failing`,
      SpendTxSchema,
      'spend_txs_down',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const harness = (): SpendPortContractHarness => ({
    port: () => new MongoSpendAdapter(wallets, categories, txs),
    reset: async () => {
      await Promise.all([
        wallets.deleteMany({}),
        categories.deleteMany({}),
        txs.deleteMany({}),
      ]);
    },
    brokenPort: () => new MongoSpendAdapter(wallets, categories, brokenTxs),
    storeWallet: async (row) => {
      const doc = row as Record<string, unknown>;
      await wallets.collection.insertOne({
        ...doc,
        _id: spendIdToObjectId(String(doc._id)),
        user_id: spendIdToObjectId(String(doc.user_id)),
      } as never);
    },
    storeCategory: async (row) => {
      const doc = row as Record<string, unknown>;
      await categories.collection.insertOne({
        ...doc,
        _id: spendIdToObjectId(String(doc._id)),
        user_id: spendIdToObjectId(String(doc.user_id)),
      } as never);
    },
    storeTx: async (row) => {
      const doc = row as Record<string, unknown>;
      await txs.collection.insertOne({
        ...doc,
        _id: spendIdToObjectId(String(doc._id)),
        user_id: spendIdToObjectId(String(doc.user_id)),
        wallet_id: spendIdToObjectId(String(doc.wallet_id)),
        category_id: spendIdToObjectId(String(doc.category_id)),
      } as never);
    },
    countWallets: async (userId) =>
      wallets.countDocuments({ user_id: new Types.ObjectId(userId) }),
    countCategories: async (userId) =>
      categories.countDocuments({ user_id: new Types.ObjectId(userId) }),
    countTxs: async (userId) =>
      txs.countDocuments({ user_id: new Types.ObjectId(userId) }),
  });

  describeSpendPortContract('MongoDB', harness);

  it('keeps spend_txs unique index on member and fingerprint', async () => {
    const indexes = await txs.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: { user_id: 1, fingerprint: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
