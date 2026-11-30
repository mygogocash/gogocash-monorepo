import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoRevenueCatWebhookInboxAdapter } from './revenuecat-webhook-inbox.mongo.adapter';
import { describeRevenueCatWebhookInboxPortContract } from './revenuecat-webhook-inbox.port.contract';
import {
  RevenueCatWebhookInbox,
  RevenueCatWebhookInboxSchema,
} from './schemas/revenuecat-webhook-inbox.schema';

/**
 * #6404 Part 5: the webhook inbox port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection makes no collection or index on its own (`autoIndex` and
 * `autoCreate` off): the spec makes the inbox and the one index its schema
 * declares, so the unique event id fence is the server's own. The broken
 * port runs on a second database in which the inbox is a view whose every
 * read fails and which refuses every write.
 */
const INBOX = 'revenuecat_webhook_inbox';
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'RevenueCat webhook inbox port on a real MongoDB (#6404 Part 5)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_revenuecat_inbox_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let inbox: Model<RevenueCatWebhookInbox>;
    let brokenInbox: Model<RevenueCatWebhookInbox>;
    let observeStoreError: (error: Error) => void;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      inbox = connection.model<RevenueCatWebhookInbox>(
        RevenueCatWebhookInbox.name,
        RevenueCatWebhookInboxSchema,
      );
      await inbox.createCollection();
      await inbox.createIndexes();

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      const brokenSchema = RevenueCatWebhookInboxSchema.clone();
      // Capture the server's own error before it reaches the adapter.
      brokenSchema.post(
        ['findOne', 'save', 'findOneAndUpdate', 'updateOne'],
        (error: Error, _result: unknown, next: (error: Error) => void) => {
          if (error instanceof mongoose.mongo.MongoServerError) {
            observeStoreError(error);
          }
          next(error);
        },
      );
      brokenInbox = brokenConnection.model<RevenueCatWebhookInbox>(
        RevenueCatWebhookInbox.name,
        brokenSchema,
      );
      await brokenConnection.db!.createCollection('failing_source');
      await createFailingView(brokenConnection, 'failing_source', INBOX);
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeRevenueCatWebhookInboxPortContract('MongoDB', () => ({
      port: () => new MongoRevenueCatWebhookInboxAdapter(inbox),
      brokenPort: (observe) => {
        observeStoreError = observe;
        return new MongoRevenueCatWebhookInboxAdapter(brokenInbox);
      },
      reset: async () => {
        await connection.collection(INBOX).deleteMany({});
      },
      store: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(INBOX)
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      rows: async () =>
        (await storedRows(connection, INBOX)).map(
          ({ createdAt: _createdAt, updatedAt: _updatedAt, ...row }) => row,
        ),
    }));

    it('reads and writes the inbox collection, whose one index beside _id is the unique event id the schema declares', async () => {
      expect(inbox.collection.collectionName).toBe(INBOX);
      const indexes = await connection.collection(INBOX).indexes();
      expect(
        indexes.map(({ name, key, unique }) => ({ name, key, unique })),
      ).toStrictEqual([
        { name: '_id_', key: { _id: 1 }, unique: undefined },
        {
          name: 'uniq_revenuecat_webhook_event_id',
          key: { event_id: 1 },
          unique: true,
        },
      ]);
    });
  },
);
