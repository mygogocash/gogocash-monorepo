import mongoose, { type Connection, type Model, type Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  MongoConversionOrderNumberKeysAdapter,
  type OrderNumberKeysBackfillConversionModel,
} from './conversion-order-number-keys.mongo.adapter';
import {
  describeConversionOrderNumberKeysPortContract,
  modelWhoseCursorFailsAfter,
  type SentOrderNumberKeysFind,
} from './conversion-order-number-keys.port.contract';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';

/**
 * #6405 Part 34c: the order number key backfill's port on a real MongoDB
 * replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The collection is built with the Conversion schema's own indexes, and the
 * connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does. A second connection, which monitors nothing, seeds and reads the
 * rows, writes the rival's key and sets the validator that refuses a key
 * write on one row (code 121, as PR A's recordings do). The broken port runs
 * on a second database whose conversions collection is a view that fails
 * when read and takes no write, so the adapter meets a real store refusal.
 * The late-failing read runs on the real collection, with its cursor failing
 * after the rows it handed over (`modelWhoseCursorFailsAfter`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const CONVERSIONS = 'conversions';

describeLocalMongo(
  'MongoConversionOrderNumberKeysAdapter on a real MongoDB (#6405 Part 34c)',
  () => {
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `order_keys_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let side: Connection;
    let failingDb: Connection;
    let conversionModel: Model<Conversion>;
    let brokenModel: Model<Conversion>;
    const finds: SentOrderNumberKeysFind[] = [];
    const conversions = () => side.db!.collection(CONVERSIONS);

    // The cast the CLI makes: the adapter takes the two calls it sends.
    const backfillModel = (model: Model<Conversion>) =>
      model as unknown as OrderNumberKeysBackfillConversionModel;
    const adapterOver = (model: Model<Conversion>) =>
      new MongoConversionOrderNumberKeysAdapter(backfillModel(model));

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      side = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        if (event.command.find === CONVERSIONS) {
          finds.push({
            projection: event.command.projection,
            sort: event.command.sort,
          });
        }
      });
      conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as Model<Conversion>;
      await conversionModel.createCollection();
      await conversionModel.createIndexes();
      failingDb = connection.useDb(`${database}_failing`, { useCache: true });
      await createFailingView(failingDb, `${CONVERSIONS}_base`, CONVERSIONS);
      brokenModel = failingDb.model(
        Conversion.name,
        ConversionSchema,
      ) as Model<Conversion>;
    });

    afterAll(async () => {
      try {
        await failingDb?.dropDatabase();
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
        await side?.close();
      }
    });

    describeConversionOrderNumberKeysPortContract('mongo', () => ({
      port: () => adapterOver(conversionModel),
      brokenPort: () => adapterOver(brokenModel),
      portWhoseReadFailsAfter: (rows, error) =>
        new MongoConversionOrderNumberKeysAdapter(
          modelWhoseCursorFailsAfter(
            backfillModel(conversionModel),
            rows,
            error,
          ),
        ),
      async reset() {
        await side.db!.command({
          collMod: CONVERSIONS,
          validator: {},
          validationLevel: 'off',
        });
        await conversions().deleteMany({});
        finds.length = 0;
      },
      async seed(rows) {
        if (rows.length) await conversions().insertMany(rows);
      },
      async stored() {
        return conversions().find({}).sort({ _id: 1 }).toArray();
      },
      async keyMeanwhile(id: Types.ObjectId, keys: string[]) {
        const result = await conversions().updateOne(
          { _id: id },
          { $set: { order_number_keys: keys } },
        );
        expect(result.modifiedCount).toBe(1);
      },
      async refuseKeyWrites(id: Types.ObjectId) {
        await side.db!.command({
          collMod: CONVERSIONS,
          validator: {
            $or: [
              { _id: { $ne: id } },
              { order_number_keys: { $exists: false } },
            ],
          },
          validationLevel: 'strict',
          validationAction: 'error',
        });
      },
      sentFinds: () => [...finds],
    }));
  },
);
