import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoMediaAdapter } from './media.mongo.adapter';
import { describeMediaPortContract } from './media.port.contract';
import {
  MediaOriginalArchive,
  MediaOriginalArchiveSchema,
  type MediaOriginalArchiveDocument,
} from './schemas/media-original-archive.schema';

/**
 * #6396 Part 1: the media port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoMediaAdapter on a real MongoDB (#6396)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_media_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let archive: Model<MediaOriginalArchiveDocument>;
  let broken: Model<MediaOriginalArchiveDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    archive = connection.model(
      MediaOriginalArchive.name,
      MediaOriginalArchiveSchema,
    ) as never;
    await archive.createCollection();
    await archive.createIndexes();
    await createFailingView(
      connection,
      archive.collection.name,
      'media_original_archive_failing',
    );
    broken = connection.model(
      `${MediaOriginalArchive.name}Failing`,
      MediaOriginalArchiveSchema,
      'media_original_archive_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeMediaPortContract('MongoDB', () => ({
    port: () => new MongoMediaAdapter(archive),
    reset: async () => {
      await archive.deleteMany({});
    },
    stored: () => storedRows(connection, archive.collection.name),
    brokenPort: () => new MongoMediaAdapter(broken),
  }));

  it('keeps the archive collection and its unique object-key index', async () => {
    expect(archive.collection.name).toBe('media_original_archive');
    const indexes = await archive.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { _id: 1 } }),
        expect.objectContaining({
          key: { object_key: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
