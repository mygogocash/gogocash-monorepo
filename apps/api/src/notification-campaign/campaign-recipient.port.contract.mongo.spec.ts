import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCampaignRecipientAdapter } from './campaign-recipient.mongo.adapter';
import { describeCampaignRecipientPortContract } from './campaign-recipient.port.contract';
import {
  CampaignRecipient,
  CampaignRecipientSchema,
  type CampaignRecipientDocument,
} from './schemas/campaign-recipient.schema';

/**
 * #6400 Part 17: the campaign recipient port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCampaignRecipientAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(180_000);
    const database = `data_access_campaign_recipient_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let recipients: Model<CampaignRecipientDocument>;
    let broken: Model<CampaignRecipientDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      recipients = connection.model(
        CampaignRecipient.name,
        CampaignRecipientSchema,
      ) as never;
      // The unique index is the schema's own, as in production.
      await recipients.createCollection();
      await recipients.createIndexes();
      await createFailingView(
        connection,
        recipients.collection.name,
        'campaign_recipients_failing',
      );
      broken = connection.model(
        `${CampaignRecipient.name}Failing`,
        CampaignRecipientSchema,
        'campaign_recipients_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCampaignRecipientPortContract('MongoDB', () => ({
      port: () => new MongoCampaignRecipientAdapter(recipients),
      reset: async () => {
        await recipients.deleteMany({});
        // A case that dropped the index leaves it back, as in production.
        await recipients.createIndexes();
      },
      dropIndexes: async () => {
        await recipients.collection.dropIndexes();
      },
      indexes: async () =>
        (await recipients.collection.indexes()).map((index) => ({
          name: String(index.name),
          key: index.key as Record<string, number>,
          unique: index.unique,
        })),
      stored: async () =>
        (await recipients.collection.find({}).toArray()) as Array<
          Record<string, unknown>
        >,
      brokenPort: () => new MongoCampaignRecipientAdapter(broken),
    }));

    it('keeps the campaign_recipients collection and its unique index', async () => {
      expect(recipients.collection.name).toBe('campaign_recipients');
      expect(await recipients.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_campaign_recipient',
            key: { campaign_id: 1, user_id: 1 },
            unique: true,
          }),
        ]),
      );
    });
  },
);
