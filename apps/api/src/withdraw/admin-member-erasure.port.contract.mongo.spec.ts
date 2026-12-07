import mongoose, { type Connection } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAdminMemberErasureAdapter } from './admin-member-erasure.mongo.adapter';
import { describeAdminMemberErasurePortContract } from './admin-member-erasure.port.contract';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

async function store(broken: boolean) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `admin_erasure_port_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();

  const userModel = connection.model(User.name, UserSchema);

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    if (broken) {
      await createFailingView(
        connection,
        'refusal_source',
        userModel.collection.name,
      );
      await connection.collection('refusal_source').insertOne({});
    } else {
      await userModel.createIndexes();
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    userModel,
    connection,
    close,
    async reset() {
      if (broken) return;
      await userModel.collection.deleteMany({});
    },
    async seed(rows: Record<string, unknown>[]) {
      if (rows.length > 0) await userModel.collection.insertMany(rows);
    },
    async stored() {
      return userModel.collection.find({}).toArray();
    },
  };
}

(uri ? describe : describe.skip)(
  'AdminMemberErasurePort on real MongoDB',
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
      new MongoAdminMemberErasureAdapter(side.userModel);
    const runner = (side: typeof clean) =>
      new MongoTransactionAdapter(side.connection);

    describeAdminMemberErasurePortContract('MongoDB', () => ({
      port: () => adapter(clean),
      brokenPort: () => adapter(broken),
      transactions: () => runner(clean),
      brokenTransactions: () => runner(broken),
      reset: () => clean.reset(),
      seed: (rows) => clean.seed(rows),
      stored: () => clean.stored(),
    }));
  },
);
