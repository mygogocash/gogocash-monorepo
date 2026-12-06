import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';
import { MongoQuestConfigFenceAdapter } from 'src/quest-task-engine/quest-config-fence.mongo.adapter';
import { QuestRevisionFenceService } from 'src/quest-task-engine/quest-revision-fence.service';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from 'src/quest-task-engine/quest-task-index.contract';
import { QuestTaskStateInspectorService } from 'src/quest-task-engine/quest-task-state-inspector.service';
import { QuestAccountTransitionSchema } from 'src/quest-task-engine/schemas/quest-account-transition.schema';
import { QuestConversionTransitionSchema } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestSourceConfigFence,
  QuestSourceConfigFenceSchema,
} from 'src/quest-task-engine/schemas/quest-source-config-fence.schema';
import { QuestTaskProgressSchema } from 'src/quest-task-engine/schemas/quest-task-progress.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoQuestMediaCleanupAdapter } from './quest-media-cleanup.mongo.adapter';
import { QuestMediaCleanupService } from './quest-media-cleanup.service';
import { MongoQuestMediaQaAdapter } from './quest-media-qa.mongo.adapter';
import { QuestMediaQaService } from './quest-media-qa.service';
import { MongoQuestMediaWriteAdapter } from './quest-media-write.mongo.adapter';
import {
  questMediaPayloadHash,
  QuestMediaWriteInput,
  QuestMediaWriteService,
} from './quest-media-write.service';
import type { QuestEconomicCommitFence } from './quest-task.contract';
import { PointSchema } from './schemas/point.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  QuestMediaCleanup,
  QuestMediaCleanupDocument,
  QuestMediaCleanupSchema,
} from './schemas/quest-media-cleanup.schema';
import {
  QuestMediaWriteCommand,
  QuestMediaWriteCommandDocument,
  QuestMediaWriteCommandSchema,
} from './schemas/quest-media-write-command.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const ROLES = [
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
] as const;

describeLocalMongo(
  'quest media durability and exact cleanup (local Mongo)',
  () => {
    const databaseName = `gogocash_quest_media_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let questModel: Model<Quest>;
    let commandModel: Model<QuestMediaWriteCommand>;
    let cleanupModel: Model<QuestMediaCleanup>;
    let media: {
      prepareCommandOwned: jest.Mock;
      putCommandOwned: jest.Mock;
      deleteCommandOwnedStrict: jest.Mock;
      verifyCommandOwnedAbsentStrict: jest.Mock;
    };
    let cleanup: QuestMediaCleanupService;
    let writer: QuestMediaWriteService;
    let sourceConfigFenceModel: Model<QuestSourceConfigFence>;
    let inspector: QuestTaskStateInspectorService;
    const originalEnv = process.env;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
      questModel = connection.model(
        'QuestMediaMongoQuest',
        QuestSchema,
        'quests',
      );
      // The task-v2 edit fence (#6563): the real inspector opens the
      // transaction PointService.taskV2EconomicCommitFence hands the writer.
      sourceConfigFenceModel = connection.model(
        'QuestMediaMongoSourceConfigFence',
        QuestSourceConfigFenceSchema,
        'quest_source_config_fence',
      );
      const fenceReadModels = [
        connection.model(
          'QuestMediaMongoProgress',
          QuestTaskProgressSchema,
          'quest_task_progress',
        ),
        connection.model('QuestMediaMongoPoint', PointSchema, 'points'),
        connection.model(
          'QuestMediaMongoAccountTransition',
          QuestAccountTransitionSchema,
          'quest_account_transitions',
        ),
        connection.model(
          'QuestMediaMongoConversionTransition',
          QuestConversionTransitionSchema,
          'quest_conversion_transitions',
        ),
      ];
      // Let the models' own index builds finish before any transaction runs
      // (a background build mid-transaction is a catalog WriteConflict).
      await Promise.all(
        [questModel, sourceConfigFenceModel, ...fenceReadModels].map((model) =>
          model.init(),
        ),
      );
      const fencePort = new MongoQuestConfigFenceAdapter(
        questModel as never,
        sourceConfigFenceModel as never,
        fenceReadModels[0] as never,
        fenceReadModels[1] as never,
        fenceReadModels[2] as never,
        fenceReadModels[3] as never,
      );
      inspector = new QuestTaskStateInspectorService(
        new MongoTransactionAdapter(connection),
        fencePort,
        {
          assertEnabledAndReady: jest.fn().mockResolvedValue({
            supported: true,
          }),
        } as never,
        new QuestRevisionFenceService(fencePort),
      );
      commandModel = connection.model(
        'QuestMediaMongoCommand',
        QuestMediaWriteCommandSchema,
        'quest_media_write_commands',
      );
      cleanupModel = connection.model(
        'QuestMediaMongoCleanup',
        QuestMediaCleanupSchema,
        'quest_media_cleanup',
      );
    });

    beforeEach(async () => {
      process.env = {
        ...originalEnv,
        NODE_ENV: 'test',
        QUEST_MEDIA_QA_ENABLED: 'true',
      };
      await connection.dropDatabase();
      await commandModel.createIndexes();
      await cleanupModel.createIndexes();
      media = {
        prepareCommandOwned: jest.fn(
          async (
            file: Express.Multer.File,
            _folder: string,
            requestKey: string,
            attemptToken: string,
          ): Promise<PreparedCommandOwnedUpload> => {
            const role = file.fieldname;
            const sha256 = createHash('sha256')
              .update(file.buffer)
              .digest('hex');
            const asset: CommandOwnedStoredMediaAsset = {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: requestKey,
              owner_attempt_token: attemptToken,
              url: `https://media.example/quests/${attemptToken}/${role}.png`,
              bucket: 'media',
              object_key: `quests/${attemptToken}/${role}.png`,
              sha256,
              original_name: `${role}.png`,
              content_type: 'image/png',
            };
            return { asset, file, access: 'public' };
          },
        ),
        putCommandOwned: jest.fn().mockResolvedValue(undefined),
        deleteCommandOwnedStrict: jest.fn().mockResolvedValue(undefined),
        verifyCommandOwnedAbsentStrict: jest.fn().mockResolvedValue(undefined),
      };
      cleanup = new QuestMediaCleanupService(
        new MongoQuestMediaCleanupAdapter(
          cleanupModel as unknown as Model<QuestMediaCleanupDocument>,
          commandModel as unknown as Model<QuestMediaWriteCommandDocument>,
          questModel,
        ),
        media as never,
      );
      writer = new QuestMediaWriteService(
        media as never,
        cleanup,
        new MongoQuestMediaWriteAdapter(
          commandModel as unknown as Model<QuestMediaWriteCommandDocument>,
          questModel,
        ),
      );
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    afterAll(async () => {
      await connection.dropDatabase();
      await connection.close();
    });

    function uploads(roles: readonly (typeof ROLES)[number][] = ROLES) {
      return roles.map((role) => ({
        role,
        file: {
          fieldname: role,
          originalname: `${role}.png`,
          mimetype: 'image/png',
          size: role.length,
          buffer: Buffer.from(`genuine-${role}`),
        } as Express.Multer.File,
      }));
    }

    async function input(
      requestKey: string,
      questId: Types.ObjectId,
      expectedRevision: number,
      selected = uploads(),
      extra: Partial<QuestMediaWriteInput> = {},
    ): Promise<QuestMediaWriteInput> {
      const questPatch = {
        start_date: new Date('2099-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T00:00:00.000Z'),
        status: 'scheduled',
        facebook_post: '',
        facebook_page: '',
        line: '',
      };
      return {
        requestKey,
        questId,
        expectedRevision,
        questPatch,
        uploads: selected,
        payloadHash: await questMediaPayloadHash({
          questId,
          expectedRevision,
          questPatch,
          uploads: selected,
        }),
        ...extra,
      };
    }

    function installTwoAttemptPreparationBarrier() {
      const basePrepare = media.prepareCommandOwned.getMockImplementation() as (
        file: Express.Multer.File,
        folder: string,
        requestKey: string,
        attemptToken: string,
      ) => Promise<PreparedCommandOwnedUpload>;
      const counts = new Map<string, number>();
      const readyAttempts = new Set<string>();
      let releaseBoth!: () => void;
      const bothReady = new Promise<void>((resolve) => {
        releaseBoth = resolve;
      });
      media.prepareCommandOwned.mockImplementation(
        async (file, folder, requestKey, attemptToken) => {
          const prepared = await basePrepare(
            file,
            folder,
            requestKey,
            attemptToken,
          );
          const count = (counts.get(attemptToken) ?? 0) + 1;
          counts.set(attemptToken, count);
          if (count === ROLES.length) {
            readyAttempts.add(attemptToken);
            if (readyAttempts.size === 2) releaseBoth();
            await bothReady;
          }
          return prepared;
        },
      );
    }

    it('persists one exact four-object intent, replays idempotently, and cleans a superseded object only after revision commit', async () => {
      const questId = new Types.ObjectId();
      const createInput = await input(
        'quest-media:mongo-create-command',
        questId,
        0,
      );

      const created = await writer.execute(createInput);

      expect(created.campaign_revision).toBe(1);
      expect(new Set(ROLES.map((role) => created[role])).size).toBe(4);
      expect(media.putCommandOwned).toHaveBeenCalledTimes(4);
      await expect(
        commandModel.countDocuments({
          request_key: createInput.requestKey,
          status: 'committed',
          'planned_assets.upload_state': 'confirmed',
        }),
      ).resolves.toBe(1);

      const replay = await writer.execute(createInput);
      expect(String((replay as Quest & { _id: Types.ObjectId })._id)).toBe(
        String((created as Quest & { _id: Types.ObjectId })._id),
      );
      expect(media.putCommandOwned).toHaveBeenCalledTimes(4);

      const oldBanner = created.banner_assets.banner_en;
      const replacementInput = await input(
        'quest-media:mongo-replace-command',
        questId,
        1,
        uploads(['banner_en']),
      );
      const replaced = await writer.execute(replacementInput);

      expect(replaced.campaign_revision).toBe(2);
      expect(replaced.banner_en).not.toBe(created.banner_en);
      expect(media.deleteCommandOwnedStrict).toHaveBeenCalledWith(
        expect.objectContaining({ object_key: oldBanner.object_key }),
        'quests',
        expect.any(Number),
      );
      const cleanupRow = await cleanupModel
        .findOne({
          reason: 'replaced-after-commit',
          'asset.object_key': oldBanner.object_key,
        })
        .lean();
      expect(cleanupRow).toMatchObject({ status: 'deleted' });
    });

    it('admits one concurrent identical command and makes the loser replay the committed quest', async () => {
      const questId = new Types.ObjectId();
      const createInput = await input(
        'quest-media:mongo-concurrent-identical',
        questId,
        0,
      );
      installTwoAttemptPreparationBarrier();

      const [first, second] = await Promise.all([
        writer.execute(createInput),
        writer.execute(createInput),
      ]);

      expect(String((first as Quest & { _id: Types.ObjectId })._id)).toBe(
        String((second as Quest & { _id: Types.ObjectId })._id),
      );
      await expect(
        commandModel.countDocuments({ request_key: createInput.requestKey }),
      ).resolves.toBe(1);
      await expect(questModel.countDocuments({ _id: questId })).resolves.toBe(
        1,
      );
      expect(media.putCommandOwned).toHaveBeenCalledTimes(4);
    });

    it('returns a controlled conflict for concurrent payload drift without duplicate objects or quests', async () => {
      const questId = new Types.ObjectId();
      const acceptedInput = await input(
        'quest-media:mongo-concurrent-drift',
        questId,
        0,
      );
      const driftedInput = {
        ...acceptedInput,
        payloadHash: 'f'.repeat(64),
      };
      installTwoAttemptPreparationBarrier();

      const settled = await Promise.allSettled([
        writer.execute(acceptedInput),
        writer.execute(driftedInput),
      ]);
      const fulfilled = settled.filter((item) => item.status === 'fulfilled');
      const rejected = settled.filter((item) => item.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
      await expect(
        commandModel.countDocuments({ request_key: acceptedInput.requestKey }),
      ).resolves.toBe(1);
      await expect(questModel.countDocuments({ _id: questId })).resolves.toBe(
        1,
      );
      expect(media.putCommandOwned).toHaveBeenCalledTimes(4);
    });

    it('retains ambiguous-Put tombstones through quiescence, delayed re-delete, and strict absence proof', async () => {
      const questId = new Types.ObjectId();
      const failedInput = await input(
        'quest-media:mongo-failed-command',
        questId,
        0,
      );
      media.putCommandOwned
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('ambiguous provider timeout'));

      await expect(writer.execute(failedInput)).rejects.toThrow(
        'ambiguous provider timeout',
      );

      await expect(questModel.countDocuments({ _id: questId })).resolves.toBe(
        0,
      );
      await expect(
        commandModel.countDocuments({
          request_key: failedInput.requestKey,
          status: 'failed',
        }),
      ).resolves.toBe(1);
      await expect(
        cleanupModel.countDocuments({
          cleanup_key: failedInput.requestKey,
          status: 'pending',
        }),
      ).resolves.toBe(4);
      expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(4);
      expect(media.verifyCommandOwnedAbsentStrict).not.toHaveBeenCalled();

      await cleanupModel.updateMany(
        { cleanup_key: failedInput.requestKey, status: 'pending' },
        { $set: { delete_confirm_after: new Date(Date.now() - 1) } },
      );
      await cleanup.retryPending();

      await expect(
        cleanupModel.countDocuments({
          cleanup_key: failedInput.requestKey,
          status: 'deleted',
        }),
      ).resolves.toBe(4);
      expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(8);
      expect(media.verifyCommandOwnedAbsentStrict).toHaveBeenCalledTimes(4);
    });

    it('removes only the nonce-scoped QA quest, all four objects, its intent, and its tombstones', async () => {
      const questId = new Types.ObjectId();
      const nonce = 'mongo-acceptance-cleanup-nonce-1234567890';
      const marker = 'quest-media-qa:mongo-acceptance-marker';
      const createInput = await input(
        'quest-media:qa:mongo-acceptance-command',
        questId,
        0,
        uploads(),
        {
          qaMarker: marker,
          qaCleanupNonceHash: createHash('sha256').update(nonce).digest('hex'),
        },
      );
      await writer.execute(createInput);
      const qa = new QuestMediaQaService(
        new MongoQuestMediaQaAdapter(
          commandModel as unknown as Model<QuestMediaWriteCommandDocument>,
          questModel,
          cleanupModel as unknown as Model<QuestMediaCleanupDocument>,
        ),
        cleanup,
      );

      await expect(
        qa.cleanupAcceptance({
          quest_id: String(questId),
          request_key: createInput.requestKey,
          qa_marker: marker,
          cleanup_nonce: nonce,
        }),
      ).resolves.toMatchObject({
        quest_deleted: true,
        objects_deleted: 4,
        intent_deleted: true,
        tombstones_deleted: 4,
      });

      await expect(questModel.countDocuments({ _id: questId })).resolves.toBe(
        0,
      );
      await expect(
        commandModel.countDocuments({ request_key: createInput.requestKey }),
      ).resolves.toBe(0);
      await expect(
        cleanupModel.countDocuments({ quest_id: questId }),
      ).resolves.toBe(0);
      expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(4);
    });

    it('resumes nonce-scoped QA cleanup after quest deletion and a transient object-delete failure', async () => {
      const questId = new Types.ObjectId();
      const nonce = 'mongo-acceptance-retry-nonce-1234567890';
      const marker = 'quest-media-qa:mongo-retry-marker';
      const createInput = await input(
        'quest-media:qa:mongo-retry-command',
        questId,
        0,
        uploads(),
        {
          qaMarker: marker,
          qaCleanupNonceHash: createHash('sha256').update(nonce).digest('hex'),
        },
      );
      await writer.execute(createInput);
      const qa = new QuestMediaQaService(
        new MongoQuestMediaQaAdapter(
          commandModel as unknown as Model<QuestMediaWriteCommandDocument>,
          questModel,
          cleanupModel as unknown as Model<QuestMediaCleanupDocument>,
        ),
        cleanup,
      );
      media.deleteCommandOwnedStrict.mockRejectedValueOnce(
        new Error('transient delete failure'),
      );

      await expect(
        qa.cleanupAcceptance({
          quest_id: String(questId),
          request_key: createInput.requestKey,
          qa_marker: marker,
          cleanup_nonce: nonce,
        }),
      ).rejects.toThrow('exact object cleanup is still pending');
      await expect(questModel.countDocuments({ _id: questId })).resolves.toBe(
        0,
      );
      await expect(
        commandModel.countDocuments({ request_key: createInput.requestKey }),
      ).resolves.toBe(1);
      await expect(
        cleanupModel.countDocuments({
          quest_id: questId,
          reason: 'qa-acceptance',
          status: 'pending',
        }),
      ).resolves.toBe(1);

      await expect(
        qa.cleanupAcceptance({
          quest_id: String(questId),
          request_key: createInput.requestKey,
          qa_marker: marker,
          cleanup_nonce: nonce,
        }),
      ).resolves.toMatchObject({
        quest_deleted: true,
        objects_deleted: 4,
        intent_deleted: true,
        tombstones_deleted: 4,
      });
      await expect(
        commandModel.countDocuments({ request_key: createInput.requestKey }),
      ).resolves.toBe(0);
      await expect(
        cleanupModel.countDocuments({ quest_id: questId }),
      ).resolves.toBe(0);
    });

    describe('a duplicate in the quest-edit transaction (#6563)', () => {
      // Before #6563 the swallowed duplicate let the driver commit an aborted
      // transaction, fail with NoSuchTransaction (TransientTransactionError)
      // and re-run the callback until its 120 s limit. The fence below stops
      // that loop after this budget, so a regression fails here with the
      // count instead of hanging the suite.
      const RERUN_BUDGET_MS = 2_000;
      const TEST_TIMEOUT_MS = 15_000;
      const START = new Date('2099-07-01T00:00:00.000Z');
      const END = new Date('2099-07-31T00:00:00.000Z');
      const STALE_EDIT =
        'This quest changed while you were editing. Reload and try again.';

      type Runs = { count: number; startedAt: number };

      /** PointService.taskV2EconomicCommitFence's transaction, on the real inspector. */
      function taskV2Fence(
        questId: Types.ObjectId,
        runs: Runs,
      ): QuestEconomicCommitFence {
        return (commit) =>
          inspector.withTaskConfigEditFence(
            String(questId),
            async (state, session) => {
              runs.count += 1;
              const elapsed = Date.now() - runs.startedAt;
              if (runs.count > 1 && elapsed > RERUN_BUDGET_MS) {
                throw new Error(
                  `the quest-edit transaction ran its callback ${runs.count} times in ${elapsed} ms`,
                );
              }
              return commit(state, session);
            },
            { start_at: START, end_at: END },
          );
      }

      async function seedQuest(
        questId: Types.ObjectId,
        rewardModel: 'task_v2' | 'legacy_v1',
      ) {
        await sourceConfigFenceModel.create({
          _id: QUEST_TASK_V2_CANONICAL_FENCE_ID,
          fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID,
          revision: 0,
        });
        await questModel.collection.insertOne({
          _id: questId,
          reward_model: rewardModel,
          campaign_revision: 0,
          config_revision: 0,
          start_date: START,
          end_date: END,
          status: 'scheduled',
        });
      }

      /** Another admin's save lands while this one uploads its banner. */
      function concurrentEditDuringUpload(questId: Types.ObjectId) {
        media.putCommandOwned.mockImplementationOnce(async () => {
          await questModel.collection.updateOne(
            { _id: questId },
            { $set: { campaign_revision: 1 } },
          );
        });
      }

      async function economicInput(
        requestKey: string,
        questId: Types.ObjectId,
        extra: Partial<QuestMediaWriteInput> = {},
      ) {
        return input(requestKey, questId, 0, uploads(['banner_en']), {
          expectedConfigRevision: 0,
          economicChange: true,
          taskV2EconomicChange: true,
          ...extra,
        });
      }

      async function expectNothingCommitted(
        questId: Types.ObjectId,
        requestKey: string,
      ) {
        const quest = await questModel.collection.findOne({ _id: questId });
        expect(quest).toMatchObject({
          campaign_revision: 1,
          config_revision: 0,
        });
        expect(quest).not.toHaveProperty('media_command_key');
        expect(quest).not.toHaveProperty('banner_en');
        await expect(questModel.countDocuments({ _id: questId })).resolves.toBe(
          1,
        );
        await expect(
          commandModel
            .findOne({ request_key: requestKey })
            .lean()
            .then((row) => row?.status),
        ).resolves.toBe('failed');
      }

      it(
        'task-v2 path > given a concurrent edit before the upsert > then the save answers 409 at once and commits nothing',
        async () => {
          const questId = new Types.ObjectId();
          await seedQuest(questId, 'task_v2');
          concurrentEditDuringUpload(questId);
          const runs: Runs = { count: 0, startedAt: Date.now() };
          const editInput = await economicInput(
            'quest-media:mongo-6563-task-v2',
            questId,
            { commitFence: taskV2Fence(questId, runs) },
          );

          const outcome = await writer.execute(editInput).then(
            () => 'saved',
            (error: unknown) => error,
          );
          const elapsed = Date.now() - runs.startedAt;

          expect({
            error: (outcome as Error).constructor.name,
            message: (outcome as Error).message,
            callbackRuns: runs.count,
          }).toEqual({
            error: 'ConflictException',
            message: STALE_EDIT,
            callbackRuns: 1,
          });
          expect(outcome).toBeInstanceOf(ConflictException);
          expect(elapsed).toBeLessThan(RERUN_BUDGET_MS);
          await expectNothingCommitted(questId, editInput.requestKey);
          // The fence row the transaction touched first rolled back too.
          await expect(
            sourceConfigFenceModel
              .findById(QUEST_TASK_V2_CANONICAL_FENCE_ID)
              .lean()
              .then((row) => row?.revision),
          ).resolves.toBe(0);
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'legacy path > given the same concurrent edit and no fence > then the session-less save still answers 409 and commits nothing',
        async () => {
          const questId = new Types.ObjectId();
          await seedQuest(questId, 'legacy_v1');
          concurrentEditDuringUpload(questId);
          const editInput = await economicInput(
            'quest-media:mongo-6563-legacy',
            questId,
            { taskV2EconomicChange: false },
          );
          const startedAt = Date.now();

          const outcome = await writer.execute(editInput).then(
            () => 'saved',
            (error: unknown) => error,
          );

          expect({
            error: (outcome as Error).constructor.name,
            message: (outcome as Error).message,
          }).toEqual({ error: 'ConflictException', message: STALE_EDIT });
          expect(outcome).toBeInstanceOf(ConflictException);
          expect(Date.now() - startedAt).toBeLessThan(RERUN_BUDGET_MS);
          await expectNothingCommitted(questId, editInput.requestKey);
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'task-v2 path > given no concurrent edit > then the fenced save commits once',
        async () => {
          const questId = new Types.ObjectId();
          await seedQuest(questId, 'task_v2');
          const runs: Runs = { count: 0, startedAt: Date.now() };
          const editInput = await economicInput(
            'quest-media:mongo-6563-task-v2-clean',
            questId,
            { commitFence: taskV2Fence(questId, runs) },
          );

          const saved = await writer.execute(editInput);

          expect(runs.count).toBe(1);
          expect(saved).toMatchObject({
            campaign_revision: 1,
            config_revision: 1,
            media_command_key: editInput.requestKey,
          });
          await expect(
            sourceConfigFenceModel
              .findById(QUEST_TASK_V2_CANONICAL_FENCE_ID)
              .lean()
              .then((row) => row?.revision),
          ).resolves.toBe(1);
        },
        TEST_TIMEOUT_MS,
      );
    });
  },
);
