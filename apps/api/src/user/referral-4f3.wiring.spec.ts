import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import {
  MongoReferralAdapter,
  REFERRAL_PORT_PROVIDER,
} from './referral.mongo.adapter';
import { ReferralPort } from './referral.port';
import { PostgresReferralAdapter } from './referral.postgres.adapter';
import { ReferralCodeEntry } from './schemas/referral-code-entry.schema';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { ReferralLinkOpen } from './schemas/referral-link-open.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { User } from './schemas/user.schema';

describe('ReferralPort 4F-3 store-switch wiring', () => {
  const prevStore = process.env.DATA_STORE;
  const prevUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevUrl;
  });

  const modelStubs = [
    { provide: getModelToken(ReferralVisit.name), useValue: { name: 'visit' } },
    {
      provide: getModelToken(ReferralProgramme.name),
      useValue: { name: 'programme' },
    },
    { provide: getModelToken(User.name), useValue: { name: 'user' } },
    {
      provide: getModelToken(ReferralFunnelDay.name),
      useValue: { name: 'funnelDay' },
    },
    {
      provide: getModelToken(ReferralLinkOpen.name),
      useValue: { name: 'linkOpen' },
    },
    {
      provide: getModelToken(ReferralCodeEntry.name),
      useValue: { name: 'codeEntry' },
    },
  ];

  it('provides MongoReferralAdapter when DATA_STORE is mongo', async () => {
    process.env.DATA_STORE = 'mongo';
    delete process.env.POSTGRES_URL;

    const moduleRef = await Test.createTestingModule({
      providers: [REFERRAL_PORT_PROVIDER, ...modelStubs],
    }).compile();

    expect(moduleRef.get(ReferralPort)).toBeInstanceOf(MongoReferralAdapter);
  });

  it('provides PostgresReferralAdapter when DATA_STORE is postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const fakePool = { query: jest.fn() } as unknown as Pool;

    const moduleRef = await Test.createTestingModule({
      providers: [
        REFERRAL_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    expect(moduleRef.get(ReferralPort)).toBeInstanceOf(PostgresReferralAdapter);
  });

  it('fails closed when DATA_STORE is postgres without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

    await expect(
      Test.createTestingModule({
        providers: [REFERRAL_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
