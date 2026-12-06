import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  SpendBankConnection,
  SpendBankConnectionSchema,
} from 'src/spend-data/schemas/spend-bank-connection.schema';
import {
  SpendCategory,
  SpendCategorySchema,
} from 'src/spend-data/schemas/spend-category.schema';
import {
  SpendImportJob,
  SpendImportJobSchema,
} from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx, SpendTxSchema } from 'src/spend-data/schemas/spend-tx.schema';
import {
  SpendWallet,
  SpendWalletSchema,
} from 'src/spend-data/schemas/spend-wallet.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSpendDataErasureAdapter } from './spend-data-erasure.mongo.adapter';
import {
  describeMongoSpendDataErasureAdapter,
  describeSpendDataErasurePortContract,
  SPEND_COLLECTIONS,
  type SpendCollection,
  type SpendDataErasureContractHarness,
  type SpendRow,
} from './spend-data-erasure.port.contract';

/**
 * #6404 Part 7: the GoGoSpend erasure port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection makes no collection or index on its own (`autoIndex` and
 * `autoCreate` off): the spec makes the five collections with the indexes
 * their schemas declare, so every seed obeys production's unique fences.
 * A broken store is the same model on a second database where that
 * collection's name is a view whose every read fails and which refuses
 * every write; a hook on the model records the server's own error before
 * the adapter sees it.
 */
const SCHEMAS: ReadonlyArray<[string, Schema, SpendCollection]> = [
  [SpendImportJob.name, SpendImportJobSchema, 'spend_import_jobs'],
  [SpendTx.name, SpendTxSchema, 'spend_txs'],
  [SpendWallet.name, SpendWalletSchema, 'spend_wallets'],
  [SpendCategory.name, SpendCategorySchema, 'spend_categories'],
  [
    SpendBankConnection.name,
    SpendBankConnectionSchema,
    'spend_bank_connections',
  ],
];
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'GoGoSpend erasure port on a real MongoDB (#6404 Part 7)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_spend_erasure_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    const models = new Map<SpendCollection, Model<unknown>>();
    const brokenModels = new Map<SpendCollection, Model<unknown>>();
    let observeStoreError: (error: Error) => void = () => undefined;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      for (const [name, schema, collection] of SCHEMAS) {
        const model = connection.model<unknown>(name, schema);
        await model.createCollection();
        await model.createIndexes();
        models.set(collection, model);
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      // A failing view fails a read only when a row reaches its $project.
      await brokenConnection.db!.collection('failing_source').insertOne({});
      for (const [name, schema, collection] of SCHEMAS) {
        await createFailingView(brokenConnection, 'failing_source', collection);
        const brokenSchema = schema.clone();
        // Capture the server's own error before it reaches the adapter.
        brokenSchema.post(
          ['find', 'updateMany', 'deleteMany'],
          (error: Error, _result: unknown, next: (error: Error) => void) => {
            if (error instanceof mongoose.mongo.MongoServerError) {
              observeStoreError(error);
            }
            next(error);
          },
        );
        brokenModels.set(
          collection,
          brokenConnection.model<unknown>(name, brokenSchema),
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const harness = (): SpendDataErasureContractHarness => {
      const adapterOver = (
        model: (collection: SpendCollection) => Model<unknown>,
      ) =>
        new MongoSpendDataErasureAdapter(
          model('spend_import_jobs') as never,
          model('spend_wallets') as never,
          model('spend_categories') as never,
          model('spend_txs') as never,
          model('spend_bank_connections') as never,
        );
      return {
        port: () => adapterOver((collection) => models.get(collection)!),
        brokenPort: (broken, observe) => {
          observeStoreError = observe;
          return adapterOver((collection) =>
            collection === broken
              ? brokenModels.get(collection)!
              : models.get(collection)!,
          );
        },
        reset: async () => {
          for (const collection of SPEND_COLLECTIONS) {
            await connection.collection(collection).deleteMany({});
          }
        },
        store: async (collection, ...rows) => {
          if (rows.length === 0) return;
          await connection
            .collection(collection)
            .insertMany(rows.map((row) => ({ ...row })) as never);
        },
        stored: async (collection) =>
          (await connection
            .collection(collection)
            .find({}, { promoteBuffers: true })
            .sort({ _id: 1 })
            .toArray()) as unknown as SpendRow[],
      };
    };

    describeSpendDataErasurePortContract('MongoDB', harness);
    describeMongoSpendDataErasureAdapter('MongoDB', harness);

    it('erases from the five collections the schemas name, with the indexes they declare', async () => {
      expect(
        SCHEMAS.map(
          ([, , collection]) =>
            models.get(collection)!.collection.collectionName,
        ),
      ).toStrictEqual([...SPEND_COLLECTIONS]);
      for (const [, schema, collection] of SCHEMAS) {
        const indexes = (await connection.collection(collection).indexes())
          .map(({ key }) => JSON.stringify(key))
          .sort();
        expect({ collection, indexes }).toStrictEqual({
          collection,
          indexes: [
            JSON.stringify({ _id: 1 }),
            ...schema.indexes().map(([fields]) => JSON.stringify(fields)),
          ].sort(),
        });
      }
    });
  },
);
