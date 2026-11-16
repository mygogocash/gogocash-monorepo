import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoPartnerAppAdapter } from './partner-app.mongo.adapter';
import { describePartnerAppPortContract } from './partner-app.port.contract';
import {
  PartnerApp,
  PartnerAppSchema,
  type PartnerAppDocument,
} from './schemas/partner-app.schema';

/**
 * The partner apps' port on a REAL MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPartnerAppAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_partner_app_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let apps: Model<PartnerAppDocument>;
  let broken: Model<PartnerAppDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    apps = connection.model(PartnerApp.name, PartnerAppSchema) as never;
    await apps.createCollection();
    // The unique partner_key index the migration builds: it makes a duplicate.
    await apps.createIndexes();
    await createFailingView(connection, apps.collection.name, 'apps_failing');
    broken = connection.model(
      `${PartnerApp.name}Failing`,
      PartnerAppSchema,
      'apps_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePartnerAppPortContract('MongoDB', () => ({
    port: () => new MongoPartnerAppAdapter(apps),
    reset: async () => {
      await apps.deleteMany({});
    },
    stored: () => storedRows(connection, apps.collection.name),
    brokenPort: () => new MongoPartnerAppAdapter(broken),
  }));

  it('keeps the apps collection and its unique partner_key index', async () => {
    expect(apps.collection.name).toBe('partner_apps');
    const indexes = await apps.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { partner_key: 1 }, unique: true }),
      ]),
    );
  });
});
