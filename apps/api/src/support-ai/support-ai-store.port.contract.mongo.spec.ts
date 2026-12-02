import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  SupportAiDraft,
  SupportAiDraftSchema,
} from './schemas/support-ai-draft.schema';
import {
  SupportAiSpend,
  SupportAiSpendSchema,
} from './schemas/support-ai-spend.schema';
import { MongoSupportAiStoreAdapter } from './support-ai-store.mongo.adapter';
import { describeSupportAiStorePortContract } from './support-ai-store.port.contract';

/**
 * The inbox AI store on a REAL MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoSupportAiStoreAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_support_ai_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let drafts: Model<SupportAiDraft>;
  let spend: Model<SupportAiSpend>;
  let brokenDrafts: Model<SupportAiDraft>;
  let brokenSpend: Model<SupportAiSpend>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    drafts = connection.model(
      SupportAiDraft.name,
      SupportAiDraftSchema,
    ) as never;
    spend = connection.model(
      SupportAiSpend.name,
      SupportAiSpendSchema,
    ) as never;
    for (const m of [drafts, spend] as Model<unknown>[]) {
      await m.createCollection();
      await m.createIndexes();
    }
    await createFailingView(
      connection,
      drafts.collection.name,
      'support_ai_drafts_failing',
    );
    await createFailingView(
      connection,
      spend.collection.name,
      'support_ai_spend_failing',
    );
    brokenDrafts = connection.model(
      `${SupportAiDraft.name}Failing`,
      SupportAiDraftSchema,
      'support_ai_drafts_failing',
    ) as never;
    brokenSpend = connection.model(
      `${SupportAiSpend.name}Failing`,
      SupportAiSpendSchema,
      'support_ai_spend_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeSupportAiStorePortContract('MongoDB', () => ({
    port: () => new MongoSupportAiStoreAdapter(drafts, spend),
    reset: async () => {
      await drafts.deleteMany({});
      await spend.deleteMany({});
    },
    storedDraftKeys: async () =>
      (await connection
        .collection(drafts.collection.name)
        .find({}, { projection: { _id: 0, thread_id: 1, message_id: 1 } })
        .sort({ _id: 1 })
        .toArray()) as unknown as Array<{
        thread_id: string;
        message_id: string;
      }>,
    brokenPort: () => new MongoSupportAiStoreAdapter(brokenDrafts, brokenSpend),
  }));

  it('keeps the collections, the one-draft-per-message fence and the TTL', async () => {
    expect(drafts.collection.name).toBe('support_ai_drafts');
    expect(spend.collection.name).toBe('support_ai_spend');
    expect(await drafts.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_support_ai_draft_message',
          key: { thread_id: 1, message_id: 1 },
          unique: true,
        }),
        expect.objectContaining({
          name: 'support_ai_draft_expiry',
          key: { expire_at: 1 },
          expireAfterSeconds: 0,
        }),
      ]),
    );
    expect(await spend.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_support_ai_spend_month',
          key: { month: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
