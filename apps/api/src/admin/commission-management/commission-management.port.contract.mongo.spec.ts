import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoCommissionManagementAdapter } from './commission-management.mongo.adapter';
import { describeCommissionManagementPortContract } from './commission-management.port.contract';

/**
 * #6402 Part 41: the commission management port on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The collections are made with the schemas' own indexes, so every seed
 * obeys the unique ones. The broken port runs on a second database in which
 * each collection is a view under its real name that fails every read and
 * refuses every write. The collection names are pinned here too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCommissionManagementAdapter on a real MongoDB (#6402 Part 41)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_commission_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let offers: Model<Offer>;
    let feeRates: Model<FeeRate>;
    let brokenOffers: Model<Offer>;
    let brokenFeeRates: Model<FeeRate>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      feeRates = connection.model(FeeRate.name, FeeRateSchema);
      for (const model of [offers, feeRates] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenOffers = brokenConnection.model(Offer.name, OfferSchema);
      brokenFeeRates = brokenConnection.model(FeeRate.name, FeeRateSchema);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of [offers, feeRates] as Model<unknown>[]) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const collectionOf = (model: Model<unknown>) =>
      connection.collection(model.collection.collectionName);
    const insert = async (model: Model<unknown>, rows: object[]) => {
      if (rows.length === 0) return;
      await collectionOf(model).insertMany(
        rows.map((row) => ({ ...row })) as never,
      );
    };

    describeCommissionManagementPortContract('MongoDB', () => ({
      port: () => new MongoCommissionManagementAdapter(offers, feeRates),
      reset: async () => {
        for (const model of [offers, feeRates] as Model<unknown>[]) {
          await collectionOf(model).deleteMany({});
        }
      },
      storeProgrammes: (...rows) => insert(offers as Model<unknown>, rows),
      storeFeeRates: (...rows) => insert(feeRates as Model<unknown>, rows),
      storedProgramme: (id) =>
        collectionOf(offers as Model<unknown>).findOne({ _id: id }),
      brokenPort: () =>
        new MongoCommissionManagementAdapter(brokenOffers, brokenFeeRates),
      portWithoutFeeStructure: () =>
        new MongoCommissionManagementAdapter(offers),
    }));

    it('reads and writes the collections commission management always used', () => {
      expect(offers.collection.collectionName).toBe('offers');
      expect(feeRates.collection.collectionName).toBe('feerates');
    });
  },
);
