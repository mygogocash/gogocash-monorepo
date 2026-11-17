import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoAuthProviderAvailabilityAdapter } from './auth-provider-availability.mongo.adapter';
import { describeAuthProviderAvailabilityPortContract } from './auth-provider-availability.port.contract';
import {
  AuthProviderAvailabilityEntry,
  AuthProviderAvailabilityEntrySchema,
  type AuthProviderAvailabilityEntryDocument,
} from './schemas/auth-provider-availability.schema';

/**
 * #6396 Part 5: the auth-provider-availability port on a real MongoDB
 * replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const FAILING = 'auth_provider_availability_failing';

describeLocalMongo(
  'MongoAuthProviderAvailabilityAdapter on a real MongoDB (#6396)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_auth_provider_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let entries: Model<AuthProviderAvailabilityEntryDocument>;
    let broken: Model<AuthProviderAvailabilityEntryDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      entries = connection.model(
        AuthProviderAvailabilityEntry.name,
        AuthProviderAvailabilityEntrySchema,
      ) as never;
      await entries.createCollection();
      await entries.createIndexes();
      await createFailingView(connection, entries.collection.name, FAILING);
      broken = connection.model(
        `${AuthProviderAvailabilityEntry.name}Failing`,
        AuthProviderAvailabilityEntrySchema,
        FAILING,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAuthProviderAvailabilityPortContract('MongoDB', () => ({
      port: () => new MongoAuthProviderAvailabilityAdapter(entries),
      transactions: () => new MongoTransactionAdapter(connection as never),
      reset: async () => {
        await entries.deleteMany({});
        const indexes = await entries.collection.indexes();
        if (indexes.some((index) => index.name === 'platform_1_provider_1')) {
          await entries.collection.dropIndex('platform_1_provider_1');
        }
      },
      stored: () => storedRows(connection, entries.collection.name),
      storeRaw: async (row) => {
        await entries.collection.insertOne(row);
      },
      addLegacyCellFence: async () => {
        await entries.collection.createIndex(
          { platform: 1, provider: 1 },
          { unique: true, name: 'platform_1_provider_1' },
        );
      },
      brokenPort: () => new MongoAuthProviderAvailabilityAdapter(broken),
    }));

    it('keeps the matrix collection and its cell index', async () => {
      expect(entries.collection.name).toBe('auth_provider_availability');
      const indexes = await entries.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { _id: 1 } }),
          expect.objectContaining({
            key: { platform: 1, provider: 1, market: 1 },
            unique: true,
            name: 'uniq_platform_provider_market',
          }),
        ]),
      );
    });
  },
);
