import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';
import { describeNotificationCampaignPortContract } from './notification-campaign.port.contract';
import {
  NotificationCampaignDoc,
  NotificationCampaignSchema,
} from './schemas/notification-campaign.schema';

/**
 * #6400 Parts 7, 9, 19 and 21: the notification campaign port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoNotificationCampaignAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_campaign_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let model: Model<NotificationCampaignDoc>;
    let broken: Model<NotificationCampaignDoc>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      model = connection.model(
        NotificationCampaignDoc.name,
        NotificationCampaignSchema,
      ) as never;
      await model.createCollection();
      await model.createIndexes();
      await createFailingView(
        connection,
        model.collection.name,
        'notification_campaigns_failing',
      );
      broken = connection.model(
        `${NotificationCampaignDoc.name}Failing`,
        NotificationCampaignSchema,
        'notification_campaigns_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeNotificationCampaignPortContract('MongoDB', () => ({
      port: () => new MongoNotificationCampaignAdapter(model as never),
      reset: async () => {
        await model.deleteMany({});
      },
      store: async (campaign) => {
        await connection
          .collection(model.collection.name)
          .insertOne({ ...campaign });
      },
      stored: async (id) =>
        connection.collection(model.collection.name).findOne({ _id: id }),
      cancel: async (id) => {
        const result = await connection
          .collection(model.collection.name)
          .updateOne(
            { _id: id, status: 'sending' },
            { $set: { status: 'cancelled', cancelled_at: new Date() } },
          );
        return result.matchedCount === 1;
      },
      brokenPort: () => new MongoNotificationCampaignAdapter(broken as never),
      referenceCreate: async (fields) =>
        (await model.create(fields)).toObject() as unknown as Record<
          string,
          unknown
        >,
      dropIndexes: async () => {
        await model.collection.dropIndexes();
      },
      declaredIndexNames: () =>
        NotificationCampaignSchema.indexes().map(
          ([, options]) => options?.name as string,
        ),
      indexNames: async () =>
        (await model.collection.indexes()).map(({ name }) => name as string),
    }));

    it('keeps the notification_campaigns collection name and its indexes', async () => {
      expect(model.collection.name).toBe('notification_campaigns');
      const indexes = await model.collection.indexes();
      expect(
        indexes.map(({ name, key, unique }) => ({ name, key, unique })),
      ).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: undefined },
        {
          name: 'notification_campaigns_market_recent',
          key: { market: 1, createdAt: -1 },
          unique: undefined,
        },
        {
          name: 'notification_campaigns_schedule_due',
          key: { status: 1, scheduled_at: 1, schedule_lease_expires_at: 1 },
          unique: undefined,
        },
      ]);
    });
  },
);
