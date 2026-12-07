import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Pool } from 'pg';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestPrizeConfirmationService } from './quest-prize-confirmation.service';
import { MongoQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.mongo.adapter';
import { QuestProvisionalScoreBoardPort } from './quest-provisional-score.board.port';
import { PostgresQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.postgres.adapter';
import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import { PostgresQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.postgres.adapter';
import { QuestProvisionalScoreModule } from './quest-provisional-score.module';
import { MongoQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.mongo.adapter';
import { QuestProvisionalScoreOperatorPort } from './quest-provisional-score.operator.port';
import { PostgresQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.postgres.adapter';
import {
  operatorModule,
  QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS,
} from './quest-provisional-score.operator-runtime';
import { MongoQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.mongo.adapter';
import { QuestProvisionalScoreQueuePort } from './quest-provisional-score.queue.port';
import { PostgresQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.postgres.adapter';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import { QuestConversionScoreEvent } from './schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';
import {
  namedModel,
  SCORE_MODEL_NAMES,
  type NamedModel,
} from './testing/named-model-stubs';

/**
 * #6403 Part 5: every context that builds the read service, the prize
 * check, the coordinator or the worker gives each the module's own port:
 * `QuestProvisionalScoreModule` (the app and the worker process) and the
 * operator runtime's module (the coordinator). Each model token has its own
 * named stand-in, so the ports are checked to hold the models of their
 * tokens.
 */
const MODULE_MODEL_NAMES = [
  ...SCORE_MODEL_NAMES,
  Point.name,
  Offer.name,
  QuestConversionScoreEvent.name,
];

async function build(
  imports: Parameters<typeof Test.createTestingModule>[0]['imports'],
  names: readonly string[],
  poolOverride?: { value: Pool | null },
): Promise<{ moduleRef: TestingModule; stubs: Record<string, NamedModel> }> {
  const stubs: Record<string, NamedModel> = {};
  let builder = Test.createTestingModule({ imports })
    .overrideProvider(getConnectionToken())
    .useValue({ close: async () => undefined });
  if (poolOverride) {
    builder = builder
      .overrideProvider(POSTGRES_POOL)
      .useValue(poolOverride.value);
  }
  for (const name of names) {
    stubs[name] = namedModel(name);
    builder = builder
      .overrideProvider(getModelToken(name))
      .useValue(stubs[name]);
  }
  return { moduleRef: await builder.compile(), stubs };
}

function expectQueueModels(
  queue: unknown,
  stubs: Record<string, NamedModel>,
): void {
  expect(queue).toBeInstanceOf(MongoQuestProvisionalScoreQueueAdapter);
  const adapter = queue as MongoQuestProvisionalScoreQueueAdapter;
  expect(adapter.conversionModel).toBe(stubs[Conversion.name]);
  expect(adapter.questModel).toBe(stubs[Quest.name]);
  expect(adapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
  expect(adapter.leaseModel).toBe(stubs[QuestProvisionalScoreLease.name]);
  expect(adapter.stateModel).toBe(stubs[QuestConversionScoreState.name]);
}

describe('the provisional-score ports in every context that builds their consumers (#6403 Part 5)', () => {
  it('QuestProvisionalScoreModule gives the read service the board port, and the prize check, the coordinator and the worker the one queue port', async () => {
    const { moduleRef, stubs } = await build(
      [
        MongooseModule.forRoot('mongodb://127.0.0.1:27017/unused', {
          autoCreate: false,
          autoIndex: false,
        }),
        QuestProvisionalScoreModule,
      ],
      MODULE_MODEL_NAMES,
    );
    try {
      const board = moduleRef.get(QuestProvisionalScoreBoardPort);
      const queue = moduleRef.get(QuestProvisionalScoreQueuePort);
      const fields = <T>(cls: new (...args: never[]) => T) =>
        moduleRef.get(cls) as unknown as Record<string, unknown>;
      expect(fields(QuestProvisionalScoreReadService).board).toBe(board);
      expect(fields(QuestPrizeConfirmationService).queue).toBe(queue);
      expect(fields(QuestProvisionalScoreCoordinator).queue).toBe(queue);
      expect(fields(QuestProvisionalScoreWorker).jobs).toBe(queue);
      expect(fields(QuestProvisionalScoreWorker).transactions).toBe(
        moduleRef.get(TransactionPort),
      );
      expect(board).toBeInstanceOf(MongoQuestProvisionalScoreBoardAdapter);
      const boardAdapter = board as MongoQuestProvisionalScoreBoardAdapter;
      expect(boardAdapter.questModel).toBe(stubs[Quest.name]);
      expect(boardAdapter.projectionModel).toBe(
        stubs[QuestUserScoreProjection.name],
      );
      expect(boardAdapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
      expect(boardAdapter.leaseModel).toBe(
        stubs[QuestProvisionalScoreLease.name],
      );
      expectQueueModels(queue, stubs);
    } finally {
      await moduleRef.close();
    }
  });

  /**
   * The four consumers are on the data-access layer's lint list, so a model
   * or connection injected into any of them again fails `lint:ci`; the
   * worker's one session hand-over is the named exception. Read as the
   * stage-1 audit reads the list.
   */
  it("lists the read service, the prize check, the coordinator and the worker on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    for (const file of [
      'quest-provisional-score.read.service.ts',
      'quest-prize-confirmation.service.ts',
      'quest-provisional-score.coordinator.ts',
      'quest-provisional-score.worker.ts',
    ]) {
      expect(entries).toContain(`quest-provisional-score/${file}`);
    }
    expect(lint).toContain(
      "file: 'quest-provisional-score/quest-provisional-score.worker.ts',\n    call: 'mongoSessionOf(tx)',",
    );
  });

  it("the operator runtime's module gives its coordinator the queue port on the operator's models", async () => {
    const { moduleRef, stubs } = await build(
      [operatorModule('mongodb://127.0.0.1:27017/unused')],
      QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS.map((model) => model.name),
    );
    try {
      const coordinator = moduleRef.get(
        QuestProvisionalScoreCoordinator,
      ) as unknown as {
        queue: unknown;
      };
      expect(coordinator.queue).toBe(
        moduleRef.get(QuestProvisionalScoreQueuePort),
      );
      expectQueueModels(coordinator.queue, stubs);
    } finally {
      await moduleRef.close();
    }
  });

  it('QuestProvisionalScoreModule resolves board and engine ports to Postgres adapters when DATA_STORE=postgres and fails closed without a pool', async () => {
    const previousDataStore = process.env.DATA_STORE;
    const previousPostgresUrl = process.env.POSTGRES_URL;
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const fakePool = { query: jest.fn(), end: jest.fn() } as unknown as Pool;
    let moduleRef: TestingModule | undefined;
    try {
      ({ moduleRef } = await build(
        [
          MongooseModule.forRoot('mongodb://127.0.0.1:27017/unused', {
            autoCreate: false,
            autoIndex: false,
          }),
          QuestProvisionalScoreModule,
        ],
        MODULE_MODEL_NAMES,
        { value: fakePool },
      ));
      expect(moduleRef.get(QuestProvisionalScoreBoardPort)).toBeInstanceOf(
        PostgresQuestProvisionalScoreBoardAdapter,
      );
      expect(moduleRef.get(QuestProvisionalScoreEnginePort)).toBeInstanceOf(
        PostgresQuestProvisionalScoreEngineAdapter,
      );
      expect(moduleRef.get(QuestProvisionalScoreQueuePort)).toBeInstanceOf(
        PostgresQuestProvisionalScoreQueueAdapter,
      );
      expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
        PostgresTransactionAdapter,
      );

      await expect(
        build(
          [
            MongooseModule.forRoot('mongodb://127.0.0.1:27017/unused', {
              autoCreate: false,
              autoIndex: false,
            }),
            QuestProvisionalScoreModule,
          ],
          MODULE_MODEL_NAMES,
          { value: null },
        ),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (moduleRef) await moduleRef.close();
      if (previousDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = previousDataStore;
      if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = previousPostgresUrl;
    }
  });

  it('operatorModule resolves QuestProvisionalScoreOperatorPort to Mongo by default, Postgres when DATA_STORE=postgres, and fails closed without a pool', async () => {
    const previousDataStore = process.env.DATA_STORE;
    const previousPostgresUrl = process.env.POSTGRES_URL;
    const fakePool = { query: jest.fn(), end: jest.fn() } as unknown as Pool;
    const modelNames = QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS.map(
      (model) => model.name,
    );
    let mongoRef: TestingModule | undefined;
    let pgRef: TestingModule | undefined;

    try {
      delete process.env.DATA_STORE;
      ({ moduleRef: mongoRef } = await build(
        [operatorModule('mongodb://127.0.0.1:27017/unused')],
        modelNames,
      ));
      expect(mongoRef.get(QuestProvisionalScoreOperatorPort)).toBeInstanceOf(
        MongoQuestProvisionalScoreOperatorAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
      ({ moduleRef: pgRef } = await build(
        [operatorModule('mongodb://127.0.0.1:27017/unused')],
        modelNames,
        { value: fakePool },
      ));
      expect(pgRef.get(QuestProvisionalScoreOperatorPort)).toBeInstanceOf(
        PostgresQuestProvisionalScoreOperatorAdapter,
      );

      await expect(
        build(
          [operatorModule('mongodb://127.0.0.1:27017/unused')],
          modelNames,
          { value: null },
        ),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (mongoRef) await mongoRef.close();
      if (pgRef) await pgRef.close();
      if (previousDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = previousDataStore;
      if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = previousPostgresUrl;
    }
  });
});
