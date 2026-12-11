import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Brand } from 'src/brand/schemas/brand.schema';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  ADMIN_OFFER_REVIEW_PORT_PROVIDER,
  MongoAdminOfferReviewAdapter,
} from './admin-offer-review.mongo.adapter';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import { PostgresAdminOfferReviewAdapter } from './admin-offer-review.postgres.adapter';
import {
  ADMIN_OFFER_SAVE_PORT_PROVIDER,
  MongoAdminOfferSaveAdapter,
} from './admin-offer-save.mongo.adapter';
import { AdminOfferSavePort } from './admin-offer-save.port';
import { PostgresAdminOfferSaveAdapter } from './admin-offer-save.postgres.adapter';
import {
  FIND_CAMPAIGN_PORT_PROVIDER,
  MongoFindCampaignAdapter,
} from './find-campaign/find-campaign.mongo.adapter';
import { FindCampaignPort } from './find-campaign/find-campaign.port';
import { PostgresFindCampaignAdapter } from './find-campaign/find-campaign.postgres.adapter';

const DUMMY_POOL = {
  query: async () => ({ rows: [], rowCount: 0 }),
  connect: async () => {
    throw new Error('not expected to connect during DI resolution');
  },
} as unknown as PgPoolConnection;

describe('Wave 3C-8a admin-b4a port providers (DATA_STORE switch)', () => {
  const savedStore = process.env.DATA_STORE;
  const savedPgUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
    if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedPgUrl;
  });

  const cases = [
    {
      name: 'FindCampaignPort',
      token: FindCampaignPort,
      provider: FIND_CAMPAIGN_PORT_PROVIDER,
      pgAdapter: PostgresFindCampaignAdapter,
      mongoAdapter: MongoFindCampaignAdapter,
      modelTokens: [Offer.name, Brand.name],
    },
    {
      name: 'AdminOfferReviewPort',
      token: AdminOfferReviewPort,
      provider: ADMIN_OFFER_REVIEW_PORT_PROVIDER,
      pgAdapter: PostgresAdminOfferReviewAdapter,
      mongoAdapter: MongoAdminOfferReviewAdapter,
      modelTokens: [Offer.name, FeeRate.name],
    },
    {
      name: 'AdminOfferSavePort',
      token: AdminOfferSavePort,
      provider: ADMIN_OFFER_SAVE_PORT_PROVIDER,
      pgAdapter: PostgresAdminOfferSaveAdapter,
      mongoAdapter: MongoAdminOfferSaveAdapter,
      modelTokens: [Offer.name],
    },
  ] as const;

  describe.each(cases)(
    '$name',
    ({ token, provider, pgAdapter, mongoAdapter, modelTokens }) => {
      it('resolves the MongoDB adapter by default without requiring POSTGRES_POOL', async () => {
        delete process.env.DATA_STORE;
        const moduleRef = await Test.createTestingModule({
          providers: [
            provider,
            ...modelTokens.map((m) => ({
              provide: getModelToken(m),
              useValue: {},
            })),
          ],
        }).compile();

        expect(moduleRef.get(token)).toBeInstanceOf(mongoAdapter);
      });

      it('resolves the PostgreSQL adapter when DATA_STORE=postgres and POSTGRES_POOL is present', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgresql://postgres:postgres@127.0.0.1:5432/gogocash_test?sslmode=verify-full';
        const moduleRef = await Test.createTestingModule({
          providers: [
            provider,
            { provide: POSTGRES_POOL, useValue: DUMMY_POOL },
          ],
        }).compile();

        expect(moduleRef.get(token)).toBeInstanceOf(pgAdapter);
      });

      it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgresql://postgres:postgres@127.0.0.1:5432/gogocash_test?sslmode=verify-full';
        await expect(
          Test.createTestingModule({
            providers: [provider],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      });
    },
  );
});
