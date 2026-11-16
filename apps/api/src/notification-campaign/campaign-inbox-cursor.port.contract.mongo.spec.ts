import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';
import { describeCampaignInboxCursorPortContract } from './campaign-inbox-cursor.port.contract';
import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
} from './schemas/campaign-inbox-cursor.schema';

/**
 * #6400 Part 7: the campaign inbox cursor port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCampaignInboxCursorAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_inbox_cursor_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let model: Model<CampaignInboxCursor>;
    let broken: Model<CampaignInboxCursor>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      model = connection.model(
        CampaignInboxCursor.name,
        CampaignInboxCursorSchema,
      ) as never;
      await model.createCollection();
      await model.createIndexes();
      await createFailingView(
        connection,
        model.collection.name,
        'campaign_inbox_cursors_failing',
      );
      broken = connection.model(
        `${CampaignInboxCursor.name}Failing`,
        CampaignInboxCursorSchema,
        'campaign_inbox_cursors_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCampaignInboxCursorPortContract('MongoDB', () => ({
      port: () => new MongoCampaignInboxCursorAdapter(model as never),
      reset: async () => {
        await model.deleteMany({});
      },
      store: async (cursor) => {
        await connection
          .collection(model.collection.name)
          .insertOne({ ...cursor });
      },
      storedUsers: async () =>
        (
          await connection
            .collection(model.collection.name)
            .find({}, { projection: { user_id: 1 } })
            .toArray()
        ).map((row) => row.user_id) as never,
      storedReadThrough: async (user) => {
        const row = await connection
          .collection(model.collection.name)
          .findOne({ user_id: user }, { projection: { read_through_at: 1 } });
        return (row?.read_through_at as Date | undefined) ?? null;
      },
      brokenPort: () => new MongoCampaignInboxCursorAdapter(broken as never),
    }));

    it('keeps the campaign_inbox_cursors collection name and its indexes, and ensureIndexes builds exactly them again', async () => {
      expect(model.collection.name).toBe('campaign_inbox_cursors');
      await model.collection.dropIndexes();
      expect(await model.collection.indexes()).toHaveLength(1);
      const adapter = new MongoCampaignInboxCursorAdapter(model as never);
      await adapter.ensureIndexes();
      await adapter.ensureIndexes();
      const indexes = await model.collection.indexes();
      expect(
        indexes.map(({ name, key, unique }) => ({ name, key, unique })),
      ).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: undefined },
        {
          name: 'uniq_campaign_inbox_cursor_user',
          key: { user_id: 1 },
          unique: true,
        },
      ]);
    });
  },
);
