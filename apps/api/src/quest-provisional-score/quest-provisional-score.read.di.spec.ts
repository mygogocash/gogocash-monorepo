import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Quest } from 'src/point/schemas/quest.schema';

import {
  MongoQuestProvisionalScoreBoardAdapter,
  QUEST_PROVISIONAL_SCORE_BOARD_PROVIDER,
} from './quest-provisional-score.board.mongo.adapter';
import { QuestProvisionalScoreBoardPort } from './quest-provisional-score.board.port';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';
import { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';
import {
  namedModels,
  SCORE_MODEL_NAMES,
  type NamedModel,
} from './testing/named-model-stubs';

/**
 * #6403 Part 5: the read service reaches the store only through the board
 * port Nest injects. Each model token has its own named stand-in, so crossed
 * `@InjectModel` tokens in the adapter answer another model's name here.
 */
const QUEST_HEX = '6403d5000000000000000001';

const modelProviders = (stubs: Record<string, NamedModel>) =>
  SCORE_MODEL_NAMES.map((name) => ({
    provide: getModelToken(name),
    useValue: stubs[name],
  }));

const boardOf = (service: QuestProvisionalScoreReadService) =>
  (service as unknown as { board: unknown }).board;

describe('QuestProvisionalScoreReadService wiring (#6403 Part 5)', () => {
  it('takes the board port from Nest; its adapter holds each model by its own token and reads through it', async () => {
    const stubs = namedModels();
    const moduleRef = await Test.createTestingModule({
      providers: [
        QuestProvisionalScoreReadService,
        QUEST_PROVISIONAL_SCORE_BOARD_PROVIDER,
        ...modelProviders(stubs),
      ],
    }).compile();
    const board = boardOf(moduleRef.get(QuestProvisionalScoreReadService));
    expect(board).toBe(moduleRef.get(QuestProvisionalScoreBoardPort));
    expect(board).toBeInstanceOf(MongoQuestProvisionalScoreBoardAdapter);
    const adapter = board as MongoQuestProvisionalScoreBoardAdapter;
    expect(adapter.questModel).toBe(stubs[Quest.name]);
    expect(adapter.projectionModel).toBe(stubs[QuestUserScoreProjection.name]);
    expect(adapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
    expect(adapter.leaseModel).toBe(stubs[QuestProvisionalScoreLease.name]);
    expect(await adapter.findQuestById(QUEST_HEX)).toEqual({
      model: Quest.name,
    });
    expect(
      await adapter.boardRows({ questId: QUEST_HEX, projectionVersion: 1 }),
    ).toEqual([{ model: QuestUserScoreProjection.name }]);
    expect(await adapter.countJobsByStatus(QUEST_HEX)).toEqual([
      { model: QuestProvisionalScoreJob.name },
    ]);
    expect(await adapter.findOldestQueuedJob(QUEST_HEX)).toEqual({
      model: QuestProvisionalScoreJob.name,
    });
    expect(await adapter.findLastCompletedJob(QUEST_HEX)).toEqual({
      model: QuestProvisionalScoreJob.name,
    });
    expect(await adapter.adminProjectionRows(QUEST_HEX, 1)).toEqual([
      { model: QuestUserScoreProjection.name },
    ]);
    for (const status of [
      await adapter.findGapScanLeaseStatus(),
      await adapter.findPointGapScanLeaseStatus(),
      await adapter.findReconciliationLeaseStatus(),
    ]) {
      expect(status).toEqual({ model: QuestProvisionalScoreLease.name });
    }
  });

  it('refuses to boot without the board port', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          QuestProvisionalScoreReadService,
          ...modelProviders(namedModels()),
        ],
      }).compile(),
    ).rejects.toThrow(/QuestProvisionalScoreBoardPort/);
  });

  it('hand-built with its four models (the founder-locked leaderboard spec), wraps them in the MongoDB adapter', () => {
    const stubs = namedModels();
    const service = new QuestProvisionalScoreReadService(
      stubs[Quest.name] as never,
      stubs[QuestUserScoreProjection.name] as never,
      stubs[QuestProvisionalScoreJob.name] as never,
      stubs[QuestProvisionalScoreLease.name] as never,
    );
    const adapter = boardOf(service) as MongoQuestProvisionalScoreBoardAdapter;
    expect(adapter).toBeInstanceOf(MongoQuestProvisionalScoreBoardAdapter);
    expect(adapter.questModel).toBe(stubs[Quest.name]);
    expect(adapter.projectionModel).toBe(stubs[QuestUserScoreProjection.name]);
    expect(adapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
    expect(adapter.leaseModel).toBe(stubs[QuestProvisionalScoreLease.name]);
  });

  it('hand-built without one of its models, refuses to build', () => {
    const stubs = namedModels();
    expect(
      () =>
        new QuestProvisionalScoreReadService(
          stubs[Quest.name] as never,
          stubs[QuestUserScoreProjection.name] as never,
          stubs[QuestProvisionalScoreJob.name] as never,
        ),
    ).toThrow('The provisional-score board has no lease model.');
  });
});
