import mongoose, { type Connection } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  describeAccountClosureCancelPortContract,
  type AccountClosureCancelSeed,
} from './account-closure-payout-cancel.port.contract';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from './schemas/withdrawMethod.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

async function store(broken: boolean) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `closure_cancel_port_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();
  const models = {
    user: connection.model(User.name, UserSchema),
    withdraw: connection.model(Withdraw.name, WithdrawSchema),
    withdrawMethod: connection.model(WithdrawMethod.name, WithdrawMethodSchema),
  };
  const collections = {
    users: models.user.collection,
    withdraws: models.withdraw.collection,
  };

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    if (broken) {
      for (const collection of Object.values(collections)) {
        // Every read of the view fails on the server (code 2), and every
        // write to it is refused (code 166).
        await createFailingView(connection, 'refusal_source', collection.name);
      }
      await connection.collection('refusal_source').insertOne({});
    } else {
      // The unique keys the server keeps refuse what they refuse here too.
      await models.user.createIndexes();
      await models.withdraw.createIndexes();
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    models,
    connection,
    close,
    async reset() {
      if (broken) return;
      for (const collection of Object.values(collections)) {
        await collection.deleteMany({});
      }
    },
    async seed(seed: AccountClosureCancelSeed) {
      for (const key of Object.keys(collections) as Array<
        keyof typeof collections
      >) {
        const rows = seed[key] ?? [];
        if (rows.length) await collections[key].insertMany(rows);
      }
    },
    async stored(name: keyof typeof collections) {
      return collections[name].find({}).toArray();
    },
  };
}

(uri ? describe : describe.skip)(
  'account closure payout cancel on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof store>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await store(false);
      broken = await store(true);
    });

    afterAll(async () => {
      try {
        await clean?.close();
      } finally {
        await broken?.close();
      }
    });

    const adapter = (side: typeof clean) =>
      new MongoAccountClosurePayoutAdapter(
        side.models.user,
        side.models.withdraw,
        side.models.withdrawMethod,
      );
    describeAccountClosureCancelPortContract('MongoDB', () => ({
      reset: () => clean.reset(),
      seed: (rows) => clean.seed(rows),
      stored: (name) => clean.stored(name),
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
      transactions: () => new MongoTransactionAdapter(clean.connection),
      brokenTransactions: () => new MongoTransactionAdapter(broken.connection),
    }));

    it('reads and writes the collections the cancel has always used', () => {
      expect([
        clean.models.user.collection.name,
        clean.models.withdraw.collection.name,
      ]).toStrictEqual(['users', 'withdraws']);
    });
  },
);
