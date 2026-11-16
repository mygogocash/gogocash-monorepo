import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoPartnerCredentialAdapter } from './partner-credential.mongo.adapter';
import { describePartnerCredentialPortContract } from './partner-credential.port.contract';
import {
  PartnerCredential,
  PartnerCredentialSchema,
  type PartnerCredentialDocument,
} from './schemas/partner-credential.schema';

/**
 * The partner credentials' port on a REAL MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPartnerCredentialAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_partner_credential_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let credentials: Model<PartnerCredentialDocument>;
  let broken: Model<PartnerCredentialDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    credentials = connection.model(
      PartnerCredential.name,
      PartnerCredentialSchema,
    ) as never;
    await credentials.createCollection();
    // The unique credential_id index the migration builds: it makes a duplicate.
    await credentials.createIndexes();
    await createFailingView(
      connection,
      credentials.collection.name,
      'credentials_failing',
    );
    broken = connection.model(
      `${PartnerCredential.name}Failing`,
      PartnerCredentialSchema,
      'credentials_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePartnerCredentialPortContract('MongoDB', () => ({
    port: () => new MongoPartnerCredentialAdapter(credentials),
    reset: async () => {
      await credentials.deleteMany({});
    },
    stored: () => storedRows(connection, credentials.collection.name),
    brokenPort: () => new MongoPartnerCredentialAdapter(broken),
    store: async (row, createdAt) => {
      const result = await credentials.collection.insertOne({
        ...row,
        created_at: createdAt,
      });
      return result.insertedId;
    },
  }));

  it('keeps the credentials collection and its unique credential_id index', async () => {
    expect(credentials.collection.name).toBe('partner_credentials');
    const indexes = await credentials.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { credential_id: 1 }, unique: true }),
      ]),
    );
  });
});
