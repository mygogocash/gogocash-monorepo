import type { TransactionPort } from 'src/data-access/transaction.port';
import { randomUUID } from 'node:crypto';

import { createConnection, Types, type Connection } from 'mongoose';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import { MongoQuestConfigFenceAdapter } from './quest-config-fence.mongo.adapter';
import type { QuestConfigFencePort } from './quest-config-fence.port';
import {
  describeQuestConfigFencePortContract,
  fenceFixtures,
  type FenceFixtures,
} from './quest-config-fence.port.contract';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QuestTaskStateInspectorService } from './quest-task-state-inspector.service';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import {
  QuestSourceConfigFence,
  QuestSourceConfigFenceSchema,
} from './schemas/quest-source-config-fence.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

describeMongo('QuestConfigFencePort on real MongoDB', () => {
  let connection: Connection;
  let transaction: MongoTransactionAdapter;
  let port: QuestConfigFencePort;
  const fixture = fenceFixtures();
  const target = new Types.ObjectId(fixture.quests[4]._id);

  beforeAll(async () => {
    connection = await createConnection(uri!, {
      dbName: `quest_config_contract_${randomUUID()}`,
      autoCreate: false,
      autoIndex: false,
    }).asPromise();
    const quests = connection.model(Quest.name, QuestSchema);
    const fences = connection.model(
      QuestSourceConfigFence.name,
      QuestSourceConfigFenceSchema,
    );
    const progress = connection.model(
      QuestTaskProgress.name,
      QuestTaskProgressSchema,
    );
    const points = connection.model(Point.name, PointSchema);
    const accounts = connection.model(
      QuestAccountTransition.name,
      QuestAccountTransitionSchema,
    );
    const conversions = connection.model(
      QuestConversionTransition.name,
      QuestConversionTransitionSchema,
    );
    for (const model of [
      quests,
      fences,
      progress,
      points,
      accounts,
      conversions,
    ]) {
      await model.createCollection();
      await model.createIndexes();
    }
    transaction = new MongoTransactionAdapter(connection);
    port = new MongoQuestConfigFenceAdapter(
      quests,
      fences,
      progress,
      points,
      accounts,
      conversions,
    );
  });

  afterAll(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  });

  function harness() {
    const quests = connection.model(Quest.name).collection;
    const fences = connection.db!.collection<FenceFixtures['fences'][number]>(
      connection.model(QuestSourceConfigFence.name).collection.name,
    );
    const progress = connection.model(QuestTaskProgress.name).collection;
    const points = connection.model(Point.name).collection;
    const accounts = connection.model(QuestAccountTransition.name).collection;
    const conversions = connection.model(
      QuestConversionTransition.name,
    ).collection;
    return {
      port: () => port,
      run: transaction.run.bind(transaction),
      async reset() {
        for (const collection of [
          quests,
          fences,
          progress,
          points,
          accounts,
          conversions,
        ]) {
          await collection.deleteMany({});
        }
        const fresh = fenceFixtures();
        await quests.insertMany(
          fresh.quests.map((row) => ({
            ...row,
            _id: new Types.ObjectId(row._id),
          })),
        );
        await fences.insertMany(fresh.fences);
        await progress.insertMany(
          fresh.progress.map((row) => ({
            quest_id: new Types.ObjectId(row.quest_id),
          })),
        );
        await points.insertMany(fresh.points);
        await accounts.insertMany(fresh.accounts);
        await conversions.insertMany(
          fresh.conversions.map((row, i) => ({
            ...row,
            transition_id: `synthetic-${i}`,
            provider_conversion_id: `synthetic-${i}`,
          })),
        );
      },
      async stored() {
        const fence = await fences.findOne({
          _id: QUEST_TASK_V2_CANONICAL_FENCE_ID,
        });
        const quest = await quests.findOne({ _id: target });
        return {
          revision: fence!.revision,
          frozenAt: quest!.task_v2_state_frozen_at,
          frozenRevision: quest!.task_v2_state_frozen_revision,
          frozenReason: quest!.task_v2_state_frozen_reason,
        };
      },
    };
  }

  describeQuestConfigFencePortContract('shared contract', harness);

  it('returns the native duplicate from a config edit and rolls back the fence and callback write', async () => {
    const store = harness();
    await store.reset();
    const inspector = new QuestTaskStateInspectorService(
      transaction,
      port,
      { assertEnabledAndReady: async () => undefined } as never,
      new QuestRevisionFenceService(port),
    );
    const quests = connection.model(Quest.name).collection;
    let nativeError: unknown;
    const edit = inspector.withTaskConfigEditFence(
      String(target),
      async (_state, session) => {
        await quests.updateOne(
          { _id: target },
          { $set: { config_revision: 17 } },
          { session },
        );
        try {
          await quests.insertOne({ _id: target }, { session });
        } catch (error) {
          nativeError = error;
          throw error;
        }
      },
    );

    await expect(edit).rejects.toMatchObject({
      name: 'MongoServerError',
      code: 11000,
    });
    await expect(edit).rejects.toBe(nativeError);
    expect(await store.stored()).toMatchObject({ revision: 4 });
    expect(await quests.findOne({ _id: target })).toMatchObject({
      config_revision: 4,
    });
  });

  it('propagates a server refusal from every storage method', async () => {
    await harness().reset();
    const definitions = [
      [Quest, QuestSchema],
      [QuestSourceConfigFence, QuestSourceConfigFenceSchema],
      [QuestTaskProgress, QuestTaskProgressSchema],
      [Point, PointSchema],
      [QuestAccountTransition, QuestAccountTransitionSchema],
      [QuestConversionTransition, QuestConversionTransitionSchema],
    ] as const;
    const brokenModels = await Promise.all(
      definitions.map(async ([model, schema]) => {
        const name = `broken_${model.name}`;
        await createFailingView(
          connection,
          connection.model(model.name).collection.name,
          name,
        );
        return connection.model(name, schema, name);
      }),
    );
    const broken = new MongoQuestConfigFenceAdapter(
      brokenModels[0] as never,
      brokenModels[1] as never,
      brokenModels[2] as never,
      brokenModels[3] as never,
      brokenModels[4] as never,
      brokenModels[5] as never,
    );
    const now = fixture.quests[4].start_date;
    const attempts: Array<Parameters<TransactionPort['run']>[0]> = [
      (tx) => broken.readSourceFence(tx),
      (tx) => broken.advanceSourceFence(4, tx),
      (tx) => broken.findFreezeCandidates(now, tx),
      (tx) => broken.freezeQuest(target, 4, now, now, tx),
      (tx) => broken.readConfigWindow(target, tx),
      (tx) => broken.hasProgress(target, tx),
      (tx) => broken.hasAward(String(target), tx),
      (tx) => broken.hasAccountSource(now, now, tx),
      (tx) => broken.hasConversionSource(now, now, tx),
    ];
    for (const attempt of attempts) {
      await expect(transaction.run(attempt)).rejects.toMatchObject({
        name: 'MongoServerError',
      });
    }
  });
});
