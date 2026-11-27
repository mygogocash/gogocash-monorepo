import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoInvolveMintQuotaAdapter } from './involve-mint-quota.mongo.adapter';
import { describeInvolveMintQuotaPortContract } from './involve-mint-quota.port.contract';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoInvolveMintQuotaAdapter on a real MongoDB (#6398 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const database = `involve_mint_quota_6398_${process.pid}_${Date.now()}`;
    let connection: Connection;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let deeplinks: any;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
      await deeplinks.createCollection();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeInvolveMintQuotaPortContract('MongoDB', () => ({
      port: () => new MongoInvolveMintQuotaAdapter(deeplinks as never),
      reset: async () => {
        await deeplinks.deleteMany({});
      },
      seedLinks: async (rows) => {
        if (rows.length > 0) {
          await connection
            .collection(deeplinks.collection.name)
            .insertMany(rows);
        }
      },
      links: async () =>
        connection.collection(deeplinks.collection.name).find().toArray(),
    }));
  },
);
