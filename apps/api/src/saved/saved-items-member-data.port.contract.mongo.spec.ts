import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSavedItemsMemberDataAdapter } from './saved-items-member-data.mongo.adapter';
import { describeSavedItemsMemberDataPortContract } from './saved-items-member-data.port.contract';
import { SavedItem, SavedItemSchema } from './schemas/saved-item.schema';

/**
 * #6397 Part 2: the saved-items member-data port on a real MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoSavedItemsMemberDataAdapter on a real MongoDB (#6397)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_saved_member_6397_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let saved: Model<SavedItem>;
    let brokenSaved: Model<SavedItem>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      saved = connection.model(SavedItem.name, SavedItemSchema);
      await saved.createCollection();
      await saved.createIndexes();
      await createFailingView(
        connection,
        saved.collection.name,
        'saved_items_member_failing',
      );
      brokenSaved = connection.model(
        `${SavedItem.name}MemberFailing`,
        SavedItemSchema,
        'saved_items_member_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSavedItemsMemberDataPortContract('MongoDB', () => ({
      port: () => new MongoSavedItemsMemberDataAdapter(saved),
      reset: async () => {
        await saved.deleteMany({});
      },
      insertSaved: async (doc) => {
        await saved.collection.insertOne({
          user_id: new mongoose.Types.ObjectId(doc.userId),
          kind: doc.kind,
          ref: doc.ref,
          createdAt: doc.createdAt,
          updatedAt: doc.createdAt,
        });
      },
      countSaved: (userId) =>
        saved.countDocuments({
          user_id: new mongoose.Types.ObjectId(userId),
        }),
      brokenPort: () => new MongoSavedItemsMemberDataAdapter(brokenSaved),
    }));
  },
);
