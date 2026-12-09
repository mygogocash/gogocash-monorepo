import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Quest } from 'src/point/schemas/quest.schema';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import { User } from 'src/user/schemas/user.schema';

import {
  MongoQuestReferralEarningsAdapter,
  QUEST_REFERRAL_EARNINGS_PORT_PROVIDER,
} from './quest-referral-earnings.mongo.adapter';
import { QuestReferralEarningsPort } from './quest-referral-earnings.port';
import { PostgresQuestReferralEarningsAdapter } from './quest-referral-earnings.postgres.adapter';
import {
  MongoQuestReferralProgrammeAdapter,
  QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER,
} from './quest-referral-programme.mongo.adapter';
import { QuestReferralProgrammePort } from './quest-referral-programme.port';
import { PostgresQuestReferralProgrammeAdapter } from './quest-referral-programme.postgres.adapter';
import { QuestTaskProgress } from './schemas/quest-task-progress.schema';

describe('Quest referral 4F-3 store-switch wiring', () => {
  const prevStore = process.env.DATA_STORE;
  const prevUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevUrl;
  });

  it('provides Mongo adapters when DATA_STORE is mongo', async () => {
    process.env.DATA_STORE = 'mongo';
    delete process.env.POSTGRES_URL;

    const moduleRef = await Test.createTestingModule({
      providers: [
        QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER,
        QUEST_REFERRAL_EARNINGS_PORT_PROVIDER,
        { provide: getModelToken(ReferralProgramme.name), useValue: {} },
        { provide: getModelToken(Quest.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(QuestTaskProgress.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(QuestReferralProgrammePort)).toBeInstanceOf(
      MongoQuestReferralProgrammeAdapter,
    );
    expect(moduleRef.get(QuestReferralEarningsPort)).toBeInstanceOf(
      MongoQuestReferralEarningsAdapter,
    );
  });

  it('provides Postgres adapters when DATA_STORE is postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const fakePool = { query: jest.fn() } as unknown as Pool;

    const moduleRef = await Test.createTestingModule({
      providers: [
        QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER,
        QUEST_REFERRAL_EARNINGS_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    expect(moduleRef.get(QuestReferralProgrammePort)).toBeInstanceOf(
      PostgresQuestReferralProgrammeAdapter,
    );
    expect(moduleRef.get(QuestReferralEarningsPort)).toBeInstanceOf(
      PostgresQuestReferralEarningsAdapter,
    );
  });

  it('fails closed when DATA_STORE is postgres without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

    await expect(
      Test.createTestingModule({
        providers: [QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);

    await expect(
      Test.createTestingModule({
        providers: [QUEST_REFERRAL_EARNINGS_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
