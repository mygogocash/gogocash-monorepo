import mongoose, { type Connection, type Model } from 'mongoose';

import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.mongo.adapter';
import { describeQuestProvisionalScoreReconciliationPortContract } from './quest-provisional-score-reconciliation.port.contract';

/**
 * #6405 Part 19a: the quest provisional-score re-pull's lease port contract
 * on a real replica set (`npm run test:mongo -w gogocash-api`; skipped
 * without one), on a connection that neither builds indexes nor creates
 * collections by itself. The schema's unique `lease_key` index is built
 * once, as production has it, so a take of a held lease meets the server's
 * own duplicate key. Rows go in through the driver, as given. The broken
 * store is a second database whose lease collection is a view that refuses
 * every write.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

(uri ? describe : describe.skip)(
  'quest provisional-score re-pull lease on real MongoDB',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_score_reconciliation_port_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let broken: Connection;
    let leases: Model<QuestProvisionalScoreLease>;
    let brokenLeases: Model<QuestProvisionalScoreLease>;
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(uri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      leases = connection.model(
        QuestProvisionalScoreLease.name,
        QuestProvisionalScoreLeaseSchema,
      );
      await connection.db!.createCollection(leases.collection.name);
      await leases.createIndexes();
      broken = connection.useDb(`${database}_broken`, { useCache: false });
      brokenLeases = broken.model(
        QuestProvisionalScoreLease.name,
        QuestProvisionalScoreLeaseSchema,
      );
      await createFailingView(
        broken,
        'refusal_source',
        brokenLeases.collection.name,
      );
      await broken.collection('refusal_source').insertOne({});
      const view = () => broken.db!.collection(brokenLeases.collection.name);
      const sample = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      await sample(() =>
        view().findOneAndUpdate(
          { lease_key: 'k' },
          { $set: { owner_token: 't' } },
          { upsert: true, returnDocument: 'after' },
        ),
      );
      await sample(() =>
        view().updateOne(
          { lease_key: 'k', owner_token: 't' },
          { $set: { expires_at: new Date() } },
        ),
      );
    });

    afterAll(async () => {
      await broken?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const col = () => connection.db!.collection(leases.collection.name);

    describeQuestProvisionalScoreReconciliationPortContract('MongoDB', () => ({
      port: () => new MongoQuestProvisionalScoreReconciliationAdapter(leases),
      brokenPort: () =>
        new MongoQuestProvisionalScoreReconciliationAdapter(brokenLeases),
      reset: async () => {
        await col().deleteMany({});
      },
      store: async (rows) => {
        if (rows.length === 0) return;
        await col().insertMany(rows.map((row) => ({ ...row })) as never[]);
      },
      stored: async () =>
        (await col().find().sort({ _id: 1 }).toArray()) as unknown as Array<
          Record<string, unknown>
        >,
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    it('keeps the leases in quest_provisional_score_leases, one row per key', async () => {
      expect(leases.collection.name).toBe('quest_provisional_score_leases');
      const unique = (await col().indexes()).find(
        (index) => index.name === 'uniq_quest_provisional_score_lease',
      );
      expect(unique).toMatchObject({ key: { lease_key: 1 }, unique: true });
    });
  },
);
