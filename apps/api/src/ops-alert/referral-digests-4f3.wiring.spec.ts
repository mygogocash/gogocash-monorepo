import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  MongoReferralDigestsAdapter,
  REFERRAL_DIGESTS_PORT_PROVIDER,
} from './referral-digests.mongo.adapter';
import { ReferralDigestsPort } from './referral-digests.port';
import { PostgresReferralDigestsAdapter } from './referral-digests.postgres.adapter';

describe('ReferralDigestsPort 4F-3 store-switch wiring', () => {
  const prevStore = process.env.DATA_STORE;
  const prevUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevUrl;
  });

  it('provides MongoReferralDigestsAdapter when DATA_STORE is mongo', async () => {
    process.env.DATA_STORE = 'mongo';
    delete process.env.POSTGRES_URL;

    const moduleRef = await Test.createTestingModule({
      providers: [
        REFERRAL_DIGESTS_PORT_PROVIDER,
        { provide: getModelToken(Conversion.name), useValue: {} },
        { provide: getModelToken(FeeRate.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(ReferralDigestsPort)).toBeInstanceOf(
      MongoReferralDigestsAdapter,
    );
  });

  it('provides PostgresReferralDigestsAdapter when DATA_STORE is postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const fakePool = { query: jest.fn() } as unknown as Pool;

    const moduleRef = await Test.createTestingModule({
      providers: [
        REFERRAL_DIGESTS_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    expect(moduleRef.get(ReferralDigestsPort)).toBeInstanceOf(
      PostgresReferralDigestsAdapter,
    );
  });

  it('fails closed when DATA_STORE is postgres without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

    await expect(
      Test.createTestingModule({
        providers: [REFERRAL_DIGESTS_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
