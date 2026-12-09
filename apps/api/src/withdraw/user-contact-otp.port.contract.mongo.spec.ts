import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  UserIdentity,
  UserIdentitySchema,
} from 'src/user/schemas/user-identity.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  UserContactOtp,
  UserContactOtpSchema,
} from './schemas/user-contact-otp.schema';
import { MongoUserContactOtpAdapter } from './user-contact-otp.mongo.adapter';
import {
  describeUserContactOtpPortContract,
  type UserContactOtpContractSeed,
} from './user-contact-otp.port.contract';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

async function store(broken: boolean) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `user_contact_otp_port_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();

  const models = {
    otp: connection.model(UserContactOtp.name, UserContactOtpSchema),
    user: connection.model(User.name, UserSchema),
    identity: connection.model(UserIdentity.name, UserIdentitySchema),
  };
  const collections = {
    otps: models.otp.collection,
    users: models.user.collection,
    identities: models.identity.collection,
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
        await createFailingView(connection, 'refusal_source', collection.name);
      }
      await connection.collection('refusal_source').insertOne({});
    } else {
      await models.otp.createIndexes();
      await models.user.createIndexes();
      await models.identity.createIndexes();
      // Production carries a sparse unique index on users.email (`email_1`).
      await models.user.collection.createIndex(
        { email: 1 },
        { unique: true, sparse: true },
      );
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
    async seed(data: UserContactOtpContractSeed) {
      if (data.users?.length) await collections.users.insertMany(data.users);
      if (data.otps?.length) await collections.otps.insertMany(data.otps);
      if (data.identities?.length) {
        await collections.identities.insertMany(data.identities);
      }
    },
    async storedUsers() {
      return collections.users.find({}).toArray();
    },
    async storedOtps() {
      return collections.otps.find({}).toArray();
    },
  };
}

(uri ? describe : describe.skip)('UserContactOtpPort on real MongoDB', () => {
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
    new MongoUserContactOtpAdapter(
      side.models.otp,
      side.models.user,
      side.models.identity,
    );

  describeUserContactOtpPortContract('MongoDB', () => ({
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    reset: () => clean.reset(),
    seed: (data) => clean.seed(data),
    storedUsers: () => clean.storedUsers(),
    storedOtps: () => clean.storedOtps(),
  }));
});
