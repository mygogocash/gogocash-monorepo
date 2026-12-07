import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Quest } from 'src/point/schemas/quest.schema';
import { QuestProvisionalScoreLease } from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { CURRENT_QUEST_SCORE_SCOPE } from 'src/tasks/quest-conversion-score-operator';

import { JobService } from './cronjob/job.service';
import {
  MongoQuestProvisionalScoreReconciliationAdapter,
  QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER,
} from './quest-provisional-score-reconciliation.mongo.adapter';
import {
  QuestProvisionalScoreReconciliationPort,
  type QuestProvisionalScoreReconciliationLease,
} from './quest-provisional-score-reconciliation.port';
import { PostgresQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.postgres.adapter';
import { QuestProvisionalScoreReconciliationService } from './quest-provisional-score-reconciliation.service';
import { Conversion } from './schemas/conversion.schema';
import { WithdrawModule } from './withdraw.module';

const MODEL_TOKENS = [Quest, Conversion, QuestProvisionalScoreLease].map(
  ({ name }) => getModelToken(name),
);

describe('WithdrawModule quest score re-pull lease wiring (#6405 Part 19a)', () => {
  const VALID_POSTGRES_URL =
    'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('provides the FactoryProvider lease adapter beside the service', () => {
    const imports: unknown[] = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      WithdrawModule,
    );
    expect(imports).toContain(DataAccessModule);
    const providers: unknown[] = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      WithdrawModule,
    );
    expect(providers).toContain(
      QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER,
    );
    expect(providers).toContain(QuestProvisionalScoreReconciliationService);
  });

  it('takes the port as a required argument, by its type', () => {
    const params: unknown[] = Reflect.getMetadata(
      'design:paramtypes',
      QuestProvisionalScoreReconciliationService,
    );
    const index = params.indexOf(QuestProvisionalScoreReconciliationPort);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        QuestProvisionalScoreReconciliationService,
      ) ?? [],
    ).not.toContain(index);
  });

  it('hands the service the adapter over the lease model', async () => {
    const [quest, conversion, lease] = MODEL_TOKENS.map((token) => ({
      token,
    }));
    const moduleRef = await Test.createTestingModule({
      providers: [
        QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER,
        QuestProvisionalScoreReconciliationService,
        { provide: MODEL_TOKENS[0], useValue: quest },
        { provide: MODEL_TOKENS[1], useValue: conversion },
        { provide: MODEL_TOKENS[2], useValue: lease },
        { provide: JobService, useValue: {} },
      ],
    }).compile();

    const port = moduleRef.get(QuestProvisionalScoreReconciliationPort);
    expect(port).toBeInstanceOf(
      MongoQuestProvisionalScoreReconciliationAdapter,
    );
    expect(port).toMatchObject({ leaseModel: lease });
    const service = moduleRef.get(
      QuestProvisionalScoreReconciliationService,
    ) as unknown as Record<string, unknown>;
    expect(service.leaseStore).toBe(port);
    await moduleRef.close();
  });

  it('does not build without the port', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          QuestProvisionalScoreReconciliationService,
          ...MODEL_TOKENS.map((token) => ({ provide: token, useValue: {} })),
          { provide: JobService, useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(/QuestProvisionalScoreReconciliationPort/);
  });

  it('switches QuestProvisionalScoreReconciliationPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: MODEL_TOKENS[2], useValue: {} },
        ],
      }).compile();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(QuestProvisionalScoreReconciliationPort)).toBeInstanceOf(
      PostgresQuestProvisionalScoreReconciliationAdapter,
    );
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});

const WINDOW_END = new Date(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at);
const RUN_AT = new Date(WINDOW_END.getTime() + 60_000);
const plus = (date: Date, ms: number) => new Date(date.getTime() + ms);
const HIGH_WATER = new Types.ObjectId('00000000000000000000000f');
const ROWS = [2, 3].map((n) => ({
  _id: new Types.ObjectId(`00000000000000000000000${n}`),
  conversion_id: 100 + n,
}));

/** A port stand-in that keeps every call it is asked, in order. */
class RecordingLeasePort extends QuestProvisionalScoreReconciliationPort {
  readonly calls: unknown[][] = [];

  constructor(
    private readonly taken: Partial<QuestProvisionalScoreReconciliationLease> = {},
  ) {
    super();
  }

  async takeLease(token: string, now: Date, expiresAt: Date, cutoff: Date) {
    this.calls.push(['takeLease', token, now, expiresAt, cutoff]);
    return { ...this.taken, owner_token: token };
  }
  async startCycle(token: string, highWater: Types.ObjectId, at: Date) {
    this.calls.push(['startCycle', token, highWater, at]);
    return true;
  }
  async renewLease(token: string, now: Date, expiresAt: Date) {
    this.calls.push(['renewLease', token, now, expiresAt]);
    return true;
  }
  async checkpoint(token: string, cursor: Types.ObjectId, at: Date) {
    this.calls.push(['checkpoint', token, cursor, at]);
    return true;
  }
  async completeCycle(token: string, now: Date) {
    this.calls.push(['completeCycle', token, now]);
  }
  async releaseLease(token: string, now: Date) {
    this.calls.push(['releaseLease', token, now]);
  }
  async markGraceClosedIncomplete(token: string, now: Date) {
    this.calls.push(['markGraceClosedIncomplete', token, now]);
  }
}

function query(value: unknown) {
  const chain = {
    sort: () => chain,
    limit: () => chain,
    select: () => chain,
    lean: async () => value,
  };
  return chain;
}

describe('QuestProvisionalScoreReconciliationService lease through QuestProvisionalScoreReconciliationPort (#6405 Part 19a)', () => {
  const KEYS = [
    'QUEST_PROVISIONAL_SCORE_MODE',
    'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
    'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
    'INVOLVE_RECONCILIATION_ENABLED',
    'SCHEDULER_LOCK_ENABLED',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const key of KEYS) saved[key] = process.env[key];
    delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    delete process.env.SCHEDULER_LOCK_ENABLED;
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS =
      CURRENT_QUEST_SCORE_SCOPE.quest_id;
  });
  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function serviceOver(port: RecordingLeasePort) {
    const unreached = {
      updateOne: () => {
        throw new Error('the lease model is not reached');
      },
    };
    return new QuestProvisionalScoreReconciliationService(
      { findOne: () => query({ _id: 1 }) } as never,
      {
        findOne: () => query({ _id: HIGH_WATER, conversion_id: 999 }),
        find: () => query(ROWS),
      } as never,
      unreached as never,
      {
        syncConversionByConversionId: jest.fn(async () => ({ fetched: 1 })),
      } as never,
      port,
    );
  }

  it('takes the lease for five minutes with the cycle cutoff fifteen minutes back, opens the cycle, renews and checkpoints each row and completes the cycle, all with its token', async () => {
    const port = new RecordingLeasePort();

    await expect(serviceOver(port).reconcileOnce(RUN_AT)).resolves.toBe(2);

    const token = port.calls[0][1];
    expect(typeof token).toBe('string');
    const until = plus(RUN_AT, 5 * 60_000);
    expect(port.calls).toEqual([
      ['takeLease', token, RUN_AT, until, plus(RUN_AT, -15 * 60_000)],
      ['startCycle', token, HIGH_WATER, until],
      ['renewLease', token, RUN_AT, until],
      ['checkpoint', token, ROWS[0]._id, until],
      ['renewLease', token, RUN_AT, until],
      ['checkpoint', token, ROWS[1]._id, until],
      ['completeCycle', token, RUN_AT],
    ]);
  });

  it('gives the lease back, keeping the cycle open, after a full batch of ten', async () => {
    const port = new RecordingLeasePort({
      reconciliation_high_water_id: HIGH_WATER,
    });
    const ten = Array.from({ length: 10 }, (_unused, n) => ({
      _id: new Types.ObjectId(String(n + 1).padStart(24, '0')),
      conversion_id: 200 + n,
    }));
    const service = serviceOver(port);
    (
      service as unknown as {
        conversionModel: { find: () => ReturnType<typeof query> };
      }
    ).conversionModel.find = () => query(ten);

    await expect(service.reconcileOnce(RUN_AT)).resolves.toBe(10);

    expect(port.calls[port.calls.length - 1]).toEqual([
      'releaseLease',
      port.calls[0][1],
      RUN_AT,
    ]);
    expect(port.calls.map(([name]) => name)).not.toContain('startCycle');
  });

  it('answers 0 and writes nothing more when the port takes no lease', async () => {
    const port = new RecordingLeasePort();
    port.takeLease = async (...args) => {
      port.calls.push(['takeLease', ...args]);
      return null;
    };

    await expect(serviceOver(port).reconcileOnce(RUN_AT)).resolves.toBe(0);

    expect(port.calls.map(([name]) => name)).toEqual(['takeLease']);
  });

  it('marks the cycle grace_closed_incomplete through the port once grace has closed mid-batch', async () => {
    const port = new RecordingLeasePort({
      reconciliation_high_water_id: HIGH_WATER,
    });
    const graceEnd = new Date(CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at);
    const service = serviceOver(port);
    const sync = (
      service as unknown as {
        jobService: { syncConversionByConversionId: jest.Mock };
      }
    ).jobService.syncConversionByConversionId;
    // The first pull ends as grace closes, so the second row is not pulled.
    sync.mockImplementationOnce(async () => {
      jest.setSystemTime(graceEnd);
      return { fetched: 1 };
    });
    jest.useFakeTimers({ now: RUN_AT });
    try {
      await expect(service.reconcileOnce()).resolves.toBe(1);
    } finally {
      jest.useRealTimers();
    }

    const token = port.calls[0][1];
    expect(port.calls.slice(-2)).toEqual([
      ['checkpoint', token, ROWS[0]._id, plus(graceEnd, 5 * 60_000)],
      ['markGraceClosedIncomplete', token, graceEnd],
    ]);
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
