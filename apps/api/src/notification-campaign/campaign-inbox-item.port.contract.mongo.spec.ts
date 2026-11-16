import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';
import { describeCampaignInboxItemPortContract } from './campaign-inbox-item.port.contract';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
} from './schemas/campaign-inbox-item.schema';

/**
 * #6400 Part 7: the campaign inbox item port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCampaignInboxItemAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_inbox_item_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let model: Model<CampaignInboxItem>;
    let broken: Model<CampaignInboxItem>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      model = connection.model(
        CampaignInboxItem.name,
        CampaignInboxItemSchema,
      ) as never;
      await model.createCollection();
      await model.createIndexes();
      await createFailingView(
        connection,
        model.collection.name,
        'campaign_inbox_items_failing',
      );
      broken = connection.model(
        `${CampaignInboxItem.name}Failing`,
        CampaignInboxItemSchema,
        'campaign_inbox_items_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCampaignInboxItemPortContract('MongoDB', () => ({
      port: () => new MongoCampaignInboxItemAdapter(model as never),
      reset: async () => {
        await model.deleteMany({});
      },
      store: async (item) => {
        await connection
          .collection(model.collection.name)
          .insertOne({ ...item });
      },
      stored: () =>
        connection
          .collection(model.collection.name)
          .find({}, { projection: { _id: 0, user_id: 1, campaign_id: 1 } })
          .toArray() as never,
      brokenPort: () => new MongoCampaignInboxItemAdapter(broken as never),
    }));

    it('keeps the campaign_inbox_items collection name and its indexes', async () => {
      expect(model.collection.name).toBe('campaign_inbox_items');
      const indexes = await model.collection.indexes();
      expect(
        indexes.map(({ name, key, unique }) => ({ name, key, unique })),
      ).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: undefined },
        {
          name: 'uniq_campaign_inbox_item',
          key: { campaign_id: 1, user_id: 1 },
          unique: true,
        },
        {
          name: 'campaign_inbox_items_user_recent',
          key: { user_id: 1, created_at: -1, _id: -1 },
          unique: undefined,
        },
      ]);
    });
  },
);
