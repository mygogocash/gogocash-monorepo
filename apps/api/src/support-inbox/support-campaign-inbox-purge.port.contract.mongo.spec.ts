import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
  type CampaignInboxCursorDocument,
} from '../notification-campaign/schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
  type CampaignInboxItemDocument,
} from '../notification-campaign/schemas/campaign-inbox-item.schema';

import { MongoSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.mongo.adapter';
import {
  describeSupportCampaignInboxPurgePortContract,
  type StoredCampaignInboxFixture,
} from './support-campaign-inbox-purge.port.contract';
import { storedCampaignInboxRow } from './testing/fake-support-campaign-inbox-purge-store';

/**
 * #6468 Part 10c: the "GoGoCash updates" purge port on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`). Rows are written with the raw driver, so a time
 * stored as text or null is stored as it is, and read through the real
 * schemas, so Mongoose casts the filters as it does in production.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoSupportCampaignInboxPurgeAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_campaign_purge_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let items: Model<CampaignInboxItemDocument>;
    let cursors: Model<CampaignInboxCursorDocument>;
    let brokenItems: Model<CampaignInboxItemDocument>;
    let brokenCursors: Model<CampaignInboxCursorDocument>;

    /** A model of `schema` over a view whose every read fails and which takes no write. */
    async function failingModel<T>(
      name: string,
      schema: mongoose.Schema,
    ): Promise<Model<T>> {
      const source = `${name.toLowerCase()}_failing_source`;
      const view = `${name.toLowerCase()}_failing`;
      await connection.db!.createCollection(source);
      await createFailingView(connection, source, view);
      const failingSchema = schema.clone();
      failingSchema.set('collection', view);
      return connection.model(
        `${name}Failing`,
        failingSchema,
        view,
      ) as unknown as Model<T>;
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      items = connection.model<CampaignInboxItemDocument>(
        CampaignInboxItem.name,
        CampaignInboxItemSchema,
      );
      cursors = connection.model<CampaignInboxCursorDocument>(
        CampaignInboxCursor.name,
        CampaignInboxCursorSchema,
      );
      await items.createCollection();
      await cursors.createCollection();
      brokenItems = await failingModel<CampaignInboxItemDocument>(
        CampaignInboxItem.name,
        CampaignInboxItemSchema,
      );
      brokenCursors = await failingModel<CampaignInboxCursorDocument>(
        CampaignInboxCursor.name,
        CampaignInboxCursorSchema,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (
      model: Model<unknown>,
      row: StoredCampaignInboxFixture,
    ) => {
      await connection
        .collection(model.collection.name)
        .insertOne(storedCampaignInboxRow(row));
    };

    const idsIn = async (model: Model<unknown>) =>
      (
        await connection
          .collection(model.collection.name)
          .find({}, { projection: { _id: 1 } })
          .sort({ _id: 1 })
          .toArray()
      ).map((row) => String(row._id));

    describeSupportCampaignInboxPurgePortContract('MongoDB', () => ({
      port: () => new MongoSupportCampaignInboxPurgeAdapter(items, cursors),
      reset: async () => {
        for (const model of [items, cursors]) {
          await connection.collection(model.collection.name).deleteMany({});
        }
      },
      storeItem: (row) => insert(items as Model<unknown>, row),
      storeCursor: (row) => insert(cursors as Model<unknown>, row),
      storedItemIds: () => idsIn(items as Model<unknown>),
      storedCursorIds: () => idsIn(cursors as Model<unknown>),
      brokenPort: () =>
        new MongoSupportCampaignInboxPurgeAdapter(brokenItems, brokenCursors),
    }));

    it('reads the collections the sweep always purged', () => {
      expect(items.collection.name).toBe('campaign_inbox_items');
      expect(cursors.collection.name).toBe('campaign_inbox_cursors');
    });
  },
);
