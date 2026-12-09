import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoEmailOtpAdapter } from './email-otp.mongo.adapter';
import { describeEmailOtpPortContract } from './email-otp.port.contract';
import {
  EmailOtpVerification,
  EmailOtpVerificationSchema,
  type EmailOtpVerificationDocument,
} from './schemas/email-otp.schema';

/**
 * #6399 Part 5: the email OTP port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skips without one). The unique
 * address index and the TTL index are the server's own. The broken port
 * reads and writes a view that fails every read and refuses every write.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const REFUSED = 'emailotpverifications_refused';

describeMongo('MongoEmailOtpAdapter on a real replica set', () => {
  let connection: Connection;
  let model: Model<EmailOtpVerificationDocument>;
  let broken: Model<EmailOtpVerificationDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(uri!, `email_otp_p5_${new Types.ObjectId()}`),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    model = connection.model<EmailOtpVerificationDocument>(
      EmailOtpVerification.name,
      EmailOtpVerificationSchema,
    );
    await model.createCollection();
    await model.createIndexes();
    await createFailingView(connection, model.collection.name, REFUSED);
    broken = connection.model<EmailOtpVerificationDocument>(
      'RefusedEmailOtpVerification',
      EmailOtpVerificationSchema,
      REFUSED,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeEmailOtpPortContract('mongo', {
    port: () => new MongoEmailOtpAdapter(model),
    brokenPort: () => new MongoEmailOtpAdapter(broken),
    reset: async () => {
      await model.collection.deleteMany({});
    },
    seed: async (rows) => {
      await model.collection.insertMany(rows.map((row) => ({ ...row })));
    },
    stored: async () =>
      (await model.collection.find().sort({ _id: 1 }).toArray()).map(
        ({ createdAt: _c, updatedAt: _u, __v: _v, ...row }) => row,
      ),
  });

  it('keeps the collection name, the unique address and the TTL expiry', async () => {
    expect(model.collection.name).toBe('emailotpverifications');
    const indexes = (await model.collection.indexes()).map(
      ({ key, unique, expireAfterSeconds }) => ({
        key,
        unique,
        expireAfterSeconds,
      }),
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        { key: { email: 1 }, unique: true, expireAfterSeconds: undefined },
        { key: { expiresAt: 1 }, unique: undefined, expireAfterSeconds: 0 },
      ]),
    );
  });
});
