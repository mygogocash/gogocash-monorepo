import { randomUUID } from 'node:crypto';
import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCampaignOutboxAdapter } from './campaign-outbox.mongo.adapter';
import { describeCampaignOutboxPortContract } from './campaign-outbox.port.contract';
import {
  CampaignOutbox,
  CampaignOutboxSchema,
  type CampaignOutboxDocument,
} from './schemas/campaign-outbox.schema';

/**
 * #6400 Parts 15 and 16: the campaign outbox port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCampaignOutboxAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(180_000);
    const database = `data_access_campaign_outbox_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let outbox: Model<CampaignOutboxDocument>;
    let broken: Model<CampaignOutboxDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      outbox = connection.model(
        CampaignOutbox.name,
        CampaignOutboxSchema,
      ) as never;
      // The indexes are the schema's own, as in production.
      await outbox.createCollection();
      await outbox.createIndexes();
      await createFailingView(
        connection,
        outbox.collection.name,
        'campaign_outbox_failing',
      );
      broken = connection.model(
        `${CampaignOutbox.name}Failing`,
        CampaignOutboxSchema,
        'campaign_outbox_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCampaignOutboxPortContract('MongoDB', () => ({
      port: () => new MongoCampaignOutboxAdapter(outbox),
      reset: async () => {
        await outbox.deleteMany({});
        // A case that dropped the indexes leaves them back, as in production.
        await outbox.createIndexes();
      },
      dropIndexes: async () => {
        await outbox.collection.dropIndexes();
      },
      indexNames: async () =>
        (await outbox.collection.indexes()).map((index) => String(index.name)),
      seed: async (rows) => {
        const ids = [];
        for (const stored of rows) {
          const { available_at, dispatched, ...rest } = stored;
          const doc = {
            campaign_id: new mongoose.Types.ObjectId(),
            idempotency_key: `contract:campaign:${randomUUID()}`,
            ...rest,
            ...(available_at === null ? {} : { available_at }),
            ...(dispatched === undefined ? {} : { dispatched }),
            createdAt: stored.createdAt ?? new Date(),
            updatedAt: stored.createdAt ?? new Date(),
          };
          const result = await outbox.collection.insertOne(doc);
          ids.push(result.insertedId);
        }
        return ids as never;
      },
      stored: async () =>
        (await outbox.collection.find({}).toArray()) as Array<
          Record<string, unknown>
        >,
      brokenPort: () => new MongoCampaignOutboxAdapter(broken),
    }));

    it('keeps the campaign_outbox collection and its four indexes', async () => {
      expect(outbox.collection.name).toBe('campaign_outbox');
      expect(await outbox.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_campaign_outbox_idempotency_key',
            key: { idempotency_key: 1 },
            unique: true,
          }),
          expect.objectContaining({
            name: 'campaign_outbox_dispatch',
            key: { status: 1, available_at: 1, lease_expires_at: 1 },
          }),
          expect.objectContaining({
            name: 'campaign_outbox_by_campaign',
            key: { campaign_id: 1, status: 1 },
          }),
          expect.objectContaining({
            name: 'campaign_outbox_retention',
            key: { status: 1, completed_at: 1 },
          }),
        ]),
      );
    });
  },
);
