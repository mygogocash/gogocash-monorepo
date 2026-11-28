import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Quest } from 'src/point/schemas/quest.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestPrizeConfirmationService } from './quest-prize-confirmation.service';
import { QUEST_PROVISIONAL_SCORE_BOARD_PROVIDER } from './quest-provisional-score.board.mongo.adapter';
import {
  MongoQuestProvisionalScoreQueueAdapter,
  QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
} from './quest-provisional-score.queue.mongo.adapter';
import { QuestProvisionalScoreQueuePort } from './quest-provisional-score.queue.port';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import {
  namedModels,
  SCORE_MODEL_NAMES,
  type NamedModel,
} from './testing/named-model-stubs';

/**
 * #6403 Part 5: the prize check reads the holder's states and orders only
 * through the queue port Nest injects; the board comes from the read
 * service. Each model token has its own named stand-in, so crossed
 * `@InjectModel` tokens in the adapter answer another model's name here.
 */
const modelProviders = (stubs: Record<string, NamedModel>) =>
  SCORE_MODEL_NAMES.map((name) => ({
    provide: getModelToken(name),
    useValue: stubs[name],
  }));

describe('QuestPrizeConfirmationService wiring (#6403 Part 5)', () => {
  it('takes the queue port from Nest; its adapter holds each model by its own token and reads through it', async () => {
    const stubs = namedModels();
    const moduleRef = await Test.createTestingModule({
      providers: [
        QuestPrizeConfirmationService,
        QuestProvisionalScoreReadService,
        QUEST_PROVISIONAL_SCORE_BOARD_PROVIDER,
        QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
        ...modelProviders(stubs),
      ],
    }).compile();
    const service = moduleRef.get(QuestPrizeConfirmationService) as unknown as {
      queue: unknown;
      read: unknown;
    };
    expect(service.read).toBe(moduleRef.get(QuestProvisionalScoreReadService));
    expect(service.queue).toBe(moduleRef.get(QuestProvisionalScoreQueuePort));
    expect(service.queue).toBeInstanceOf(
      MongoQuestProvisionalScoreQueueAdapter,
    );
    const adapter = service.queue as MongoQuestProvisionalScoreQueueAdapter;
    expect(adapter.conversionModel).toBe(stubs[Conversion.name]);
    expect(adapter.questModel).toBe(stubs[Quest.name]);
    expect(adapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
    expect(adapter.leaseModel).toBe(stubs[QuestProvisionalScoreLease.name]);
    expect(adapter.stateModel).toBe(stubs[QuestConversionScoreState.name]);
    expect(
      await adapter.findActiveScoreStates({
        questId: '6403d5000000000000000001',
        projectionVersion: 1,
        userIds: ['6403d5000000000000000002'],
      }),
    ).toEqual([{ model: QuestConversionScoreState.name }]);
    expect(await adapter.findConversionStatuses([])).toEqual([
      { model: Conversion.name },
    ]);
  });

  it('refuses to boot without the queue port', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          QuestPrizeConfirmationService,
          QuestProvisionalScoreReadService,
          QUEST_PROVISIONAL_SCORE_BOARD_PROVIDER,
          ...modelProviders(namedModels()),
        ],
      }).compile(),
    ).rejects.toThrow(/QuestProvisionalScoreQueuePort/);
  });
});
