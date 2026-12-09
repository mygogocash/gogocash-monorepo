import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { QuestConversionTransition } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { TasksModule } from './tasks.module';
import { MongoTasksAdapter, TASKS_PORT_PROVIDER } from './tasks.mongo.adapter';
import { PostgresTasksAdapter } from './tasks.postgres.adapter';
import { TasksPort } from './tasks.port';

describe('Wave 3E-2b TasksModule Postgres wiring (#6401 Part 10)', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, TasksModule) as unknown[] | undefined) ?? [];

  it('registers DataAccessModule and TASKS_PORT_PROVIDER in TasksModule', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(TASKS_PORT_PROVIDER);
  });

  it('provides PostgresTasksAdapter when DATA_STORE=postgres even with Mongoose models absent', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        TASKS_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    const port = moduleRef.get(TasksPort);
    expect(port).toBeInstanceOf(PostgresTasksAdapter);
  });

  it('fails closed with POSTGRES_POOL_MISSING_MESSAGE when DATA_STORE=postgres without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    await expect(
      Test.createTestingModule({
        providers: [TASKS_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('provides MongoTasksAdapter in default mongo mode with Mongoose models present', async () => {
    delete process.env.DATA_STORE;
    const stub = { find: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        TASKS_PORT_PROVIDER,
        { provide: getModelToken(Conversion.name), useValue: stub },
        {
          provide: getModelToken(QuestConversionTransition.name),
          useValue: stub,
        },
        { provide: getModelToken(Offer.name), useValue: stub },
        { provide: getModelToken(Quest.name), useValue: stub },
        { provide: getModelToken(User.name), useValue: stub },
        { provide: getModelToken(FeeRate.name), useValue: stub },
        { provide: getModelToken(ReferralPayout.name), useValue: stub },
      ],
    }).compile();

    const port = moduleRef.get(TasksPort);
    expect(port).toBeInstanceOf(MongoTasksAdapter);
  });
});
