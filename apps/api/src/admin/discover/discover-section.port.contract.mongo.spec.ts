import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { MongoDiscoverSectionAdapter } from './discover-section.mongo.adapter';
import { describeDiscoverSectionPortContract } from './discover-section.port.contract';
import {
  DiscoverSection,
  DiscoverSectionSchema,
  type DiscoverSectionDocument,
} from './schemas/discover-section.schema';

/**
 * #6557 Q1B-2: the discover section's port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoDiscoverSectionAdapter on a real MongoDB (#6557)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_discover_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let sections: Model<DiscoverSectionDocument>;
    let broken: Model<DiscoverSectionDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      sections = connection.model(
        DiscoverSection.name,
        DiscoverSectionSchema,
      ) as never;
      await sections.createCollection();
      await sections.createIndexes();
      await createFailingView(
        connection,
        sections.collection.name,
        'discoversections_failing',
      );
      broken = connection.model(
        `${DiscoverSection.name}Failing`,
        DiscoverSectionSchema,
        'discoversections_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeDiscoverSectionPortContract('MongoDB', () => ({
      port: () => new MongoDiscoverSectionAdapter(sections),
      reset: async () => {
        await sections.deleteMany({});
      },
      stored: () =>
        connection.collection(sections.collection.name).find({}).toArray(),
      store: async (...docs) => {
        await connection.collection(sections.collection.name).insertMany(docs);
      },
      missingId: () => new mongoose.Types.ObjectId().toHexString(),
      brokenPort: () => new MongoDiscoverSectionAdapter(broken),
    }));

    it('keeps the discoversections collection and its unique type index', async () => {
      expect(sections.collection.name).toBe('discoversections');
      const indexes = await sections.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: { type: 1 },
            unique: true,
          }),
        ]),
      );
    });
  },
);
