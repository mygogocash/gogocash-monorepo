import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAdminMoneyAdapter } from './admin-money.mongo.adapter';
import {
  describeAdminMoneyPortContract,
  type AdminMoneyStore,
} from './admin-money.port.contract';
import { feeRateAsRead } from './testing/fake-admin-money-models';

/**
 * #6405 Part 32: the admin money port (the fee singleton slice) on a REAL
 * MongoDB replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The two collections are made with their schemas' own indexes, and the runs
 * are the real `MongoTransactionAdapter`'s. The broken port runs on a second
 * database of the same client, in which each collection is a view that fails
 * every read and refuses every write. A stored fee record as the schema reads
 * it back is the fee model's own hydration (`feeRateAsRead`, the real schema
 * on a connection that never opens).
 *
 * Two cases only a real store shows follow the contract: the collection
 * names, and two runs that save the fee at once (the driver re-runs the one
 * that meets the other's write, and neither change is lost).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = { feeRates: Model<FeeRate>; terms: Model<BrandTermsVersion> };

function modelsOn(connection: Connection): Models {
  return {
    feeRates: connection.model<FeeRate>(FeeRate.name, FeeRateSchema),
    terms: connection.model<BrandTermsVersion>(
      BrandTermsVersion.name,
      BrandTermsVersionSchema,
    ),
  };
}

const adapterOn = (models: Models, withTerms = true) =>
  new MongoAdminMoneyAdapter(
    models.feeRates,
    withTerms ? models.terms : undefined,
  );

describeLocalMongo(
  'MongoAdminMoneyAdapter on a real MongoDB (#6405 Part 32)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_money_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: AdminMoneyStore) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const model of Object.values(models)) {
        await model.createCollection();
        await model.createIndexes();
      }

      // The broken database shares the working connection's client, so a run
      // token of the working connection is usable on it: the in-run cases of
      // "a store that is down" then fail on the failing views, not on a
      // session of another client.
      brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of Object.values(brokenModels)) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      // One client serves both databases: closing the working connection
      // closes it for the broken one too.
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The contract's test-only unique key on a fee record's `system`. */
    const UNIQUE_SYSTEM = 'contract_only_unique_system';

    const reset = async () => {
      if (await collectionOf('feeRates').indexExists(UNIQUE_SYSTEM)) {
        await collectionOf('feeRates').dropIndex(UNIQUE_SYSTEM);
      }
      for (const kind of ['feeRates', 'terms'] as const) {
        await collectionOf(kind).deleteMany({});
      }
    };

    describeAdminMoneyPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      portWithoutTerms: () => adapterOn(models, false),
      transactions: () => new MongoTransactionAdapter(connection),
      reset,
      uniqueSystemKey: async () => {
        await collectionOf('feeRates').createIndex(
          { system: 1 },
          { unique: true, name: UNIQUE_SYSTEM },
        );
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(
          rows.map((row) => ({ ...row })) as never,
        );
      },
      stored: async (kind) =>
        (await collectionOf(kind).find({}).toArray()) as Record<
          string,
          unknown
        >[],
      asRead: (row) => feeRateAsRead(row),
      brokenPort: () => adapterOn(brokenModels),
    }));

    describe('what only a real store shows', () => {
      beforeEach(reset);

      it('reads and writes the two collections the admin fee save always used', () => {
        expect(models.feeRates.collection.collectionName).toBe('feerates');
        expect(models.terms.collection.collectionName).toBe(
          'brand_terms_versions',
        );
      });

      it("keeps both changes when two runs save the fee at once: the driver re-runs the run that meets the other's write", async () => {
        const id = '6405f3000000000000000001';
        await collectionOf('feeRates').insertOne({
          _id: new mongoose.Types.ObjectId(id),
          system: 20,
          referral_bonus_percent: 10,
        } as never);
        const port = adapterOn(models);
        const transactions = new MongoTransactionAdapter(connection);
        let attempts = 0;
        let release!: () => void;
        const bothRead = new Promise<void>((resolve) => {
          release = resolve;
        });
        let reads = 0;

        const save = (fields: Record<string, unknown>) =>
          transactions.run(async (tx) => {
            attempts += 1;
            await port.feeRateInRun(id, tx);
            reads += 1;
            if (reads === 2) release();
            // Each run holds its snapshot until the other has read too, so the
            // two writes meet.
            await Promise.race([
              bothRead,
              new Promise((resolve) => setTimeout(resolve, 2_000)),
            ]);
            return port.setFeeRate(id, fields, tx);
          });

        await Promise.all([
          save({ system: 25 }),
          save({ referral_bonus_percent: 15 }),
        ]);

        const [row] = await collectionOf('feeRates').find({}).toArray();
        expect(row).toMatchObject({ system: 25, referral_bonus_percent: 15 });
        expect(attempts).toBeGreaterThan(2);
      });
    });
  },
);
