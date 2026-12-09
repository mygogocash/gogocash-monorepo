import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Quest } from 'src/point/schemas/quest.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import {
  MongoQuestProvisionalScoreQueueAdapter,
  QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
} from './quest-provisional-score.queue.mongo.adapter';
import { QuestProvisionalScoreQueuePort } from './quest-provisional-score.queue.port';
import { QuestProvisionalScoreService } from './quest-provisional-score.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import {
  namedModels,
  SCORE_MODEL_NAMES,
  type NamedModel,
} from './testing/named-model-stubs';

/**
 * #6403 Part 5: the worker claims and settles jobs only through the queue
 * port Nest injects, and opens its transaction on TransactionPort. Each
 * model token has its own named stand-in, so crossed `@InjectModel` tokens
 * in the adapter answer another model's name here.
 */
const modelProviders = (stubs: Record<string, NamedModel>) =>
  SCORE_MODEL_NAMES.map((name) => ({
    provide: getModelToken(name),
    useValue: stubs[name],
  }));

const transactions = {
  run: async () => undefined,
} as unknown as TransactionPort;
const collaborators = [
  { provide: QuestProvisionalScoreService, useValue: {} },
  { provide: QuestProvisionalScoreCoordinator, useValue: {} },
];

describe('QuestProvisionalScoreWorker wiring (#6403 Part 5)', () => {
  it('takes the queue port and the transaction port from Nest; the adapter holds each model by its own token and reads and writes the jobs through it', async () => {
    const stubs = namedModels();
    const moduleRef = await Test.createTestingModule({
      providers: [
        QuestProvisionalScoreWorker,
        QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
        { provide: TransactionPort, useValue: transactions },
        ...collaborators,
        ...modelProviders(stubs),
      ],
    }).compile();
    const worker = moduleRef.get(QuestProvisionalScoreWorker) as unknown as {
      jobs: unknown;
      transactions: unknown;
    };
    expect(worker.transactions).toBe(transactions);
    expect(worker.jobs).toBe(moduleRef.get(QuestProvisionalScoreQueuePort));
    const adapter = worker.jobs as MongoQuestProvisionalScoreQueueAdapter;
    expect(adapter).toBeInstanceOf(MongoQuestProvisionalScoreQueueAdapter);
    expect(adapter.conversionModel).toBe(stubs[Conversion.name]);
    expect(adapter.questModel).toBe(stubs[Quest.name]);
    expect(adapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
    expect(adapter.leaseModel).toBe(stubs[QuestProvisionalScoreLease.name]);
    expect(adapter.stateModel).toBe(stubs[QuestConversionScoreState.name]);
    expect(
      await adapter.claimNextJob({
        now: new Date(0),
        leaseToken: 't',
        leaseExpiresAt: new Date(0),
      }),
    ).toEqual({ model: QuestProvisionalScoreJob.name });
    const writes = jest.spyOn(
      stubs[QuestProvisionalScoreJob.name],
      'updateOne',
    );
    await expect(adapter.completeJob('id', 't', new Date(0))).resolves.toBe(
      true,
    );
    await adapter.markJobSuperseded('id', 't', new Date(0));
    await adapter.quarantineJob('id', 't', 'code', new Date(0));
    await adapter.retryJob('id', 't', new Date(0));
    expect(writes).toHaveBeenCalledTimes(4);
  });

  it.each([
    [
      'the queue port',
      /QuestProvisionalScoreQueuePort/,
      [{ provide: TransactionPort, useValue: transactions }],
    ],
    [
      'the transaction port',
      /TransactionPort/,
      [QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER],
    ],
  ])('refuses to boot without %s', async (_name, message, ports) => {
    await expect(
      Test.createTestingModule({
        providers: [
          QuestProvisionalScoreWorker,
          ...ports,
          ...collaborators,
          ...modelProviders(namedModels()),
        ],
      }).compile(),
    ).rejects.toThrow(message);
  });

  it('passes a non-Mongo TransactionToken straight to applyPreparedInSession without mongoSessionOf (#6403)', async () => {
    const prevMode = process.env.QUEST_PROVISIONAL_SCORE_MODE;
    const prevConsumer = process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED;
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'live';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    try {
      const pgToken = { kind: 'transaction-token' as const };
      const prepared = { outcome: 'apply' as const, quest_id: 'q1' };
      const jobs = {
        claimNextJob: jest.fn().mockResolvedValue({ _id: 'job-1' }),
        findOwnedJob: jest.fn().mockResolvedValue({ _id: 'job-1' }),
        completeJobInTransaction: jest.fn().mockResolvedValue(true),
      };
      const scoreService = {
        prepare: jest.fn().mockResolvedValue(prepared),
        applyPreparedInSession: jest.fn().mockResolvedValue({}),
      };
      const worker = new QuestProvisionalScoreWorker(
        jobs as never,
        {
          run: async (fn: (tx: typeof pgToken) => Promise<unknown>) =>
            fn(pgToken),
        } as unknown as TransactionPort,
        scoreService as never,
        {} as never,
      );
      await expect(worker.drainOne(new Date(0))).resolves.toBe(true);
      expect(scoreService.applyPreparedInSession).toHaveBeenCalledWith(
        prepared,
        pgToken,
      );
    } finally {
      if (prevMode === undefined) {
        delete process.env.QUEST_PROVISIONAL_SCORE_MODE;
      } else {
        process.env.QUEST_PROVISIONAL_SCORE_MODE = prevMode;
      }
      if (prevConsumer === undefined) {
        delete process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED;
      } else {
        process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = prevConsumer;
      }
    }
  });
});
