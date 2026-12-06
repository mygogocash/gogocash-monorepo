import mongoose, { type Connection } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import {
  describeAccountClosurePayoutPortContract,
  type AccountClosurePayoutSeed,
} from './account-closure-payout.port.contract';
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
        `closure_payout_port_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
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
    withdrawmethods: models.withdrawMethod.collection,
  };

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    for (const collection of Object.values(collections)) {
      if (broken) {
        // Every read of the view fails on the server (code 2).
        await createFailingView(connection, 'refusal_source', collection.name);
      } else {
        await connection.db!.createCollection(collection.name);
      }
    }
    if (broken) {
      await connection.collection('refusal_source').insertOne({});
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    models,
    close,
    async reset() {
      if (broken) return;
      for (const collection of Object.values(collections)) {
        await collection.deleteMany({});
      }
    },
    async seed(seed: AccountClosurePayoutSeed) {
      for (const key of Object.keys(collections) as Array<
        keyof typeof collections
      >) {
        const rows = seed[key] ?? [];
        if (rows.length) await collections[key].insertMany(rows);
      }
    },
  };
}

(uri ? describe : describe.skip)(
  'account closure payout plan reads on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof store>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await store(false);
      broken = await store(true);
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    const adapter = (side: typeof clean) =>
      new MongoAccountClosurePayoutAdapter(
        side.models.user,
        side.models.withdraw,
        side.models.withdrawMethod,
      );
    describeAccountClosurePayoutPortContract('MongoDB', () => ({
      reset: () => clean.reset(),
      seed: (rows) => clean.seed(rows),
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
    }));

    it('reads the collections the plan has always read', () => {
      expect([
        clean.models.user.collection.name,
        clean.models.withdraw.collection.name,
        clean.models.withdrawMethod.collection.name,
      ]).toStrictEqual(['users', 'withdraws', 'withdrawmethods']);
    });
  },
);
