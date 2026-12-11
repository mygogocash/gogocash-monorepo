import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Type } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminModule } from 'src/admin/admin.module';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  CONVERSION_INGEST_PORT_PROVIDER,
  MongoConversionIngestAdapter,
} from 'src/involve/conversion-ingest.mongo.adapter';
import { ConversionIngestPort } from 'src/involve/conversion-ingest.port';
import { PostgresConversionIngestAdapter } from 'src/involve/conversion-ingest.postgres.adapter';
import { InvolveModule } from 'src/involve/involve.module';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  MongoQuestTaskAwardsAdapter,
  QUEST_TASK_AWARDS_PORT_PROVIDER,
} from 'src/quest-task-engine/quest-task-awards.mongo.adapter';
import { QuestTaskAwardsPort } from 'src/quest-task-engine/quest-task-awards.port';
import { PostgresQuestTaskAwardsAdapter } from 'src/quest-task-engine/quest-task-awards.postgres.adapter';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import { QuestContribution } from 'src/quest-task-engine/schemas/quest-contribution.schema';
import { QuestConversionState } from 'src/quest-task-engine/schemas/quest-conversion-state.schema';
import { QuestEventIngestion } from 'src/quest-task-engine/schemas/quest-event-ingestion.schema';
import { QuestTaskProgress } from 'src/quest-task-engine/schemas/quest-task-progress.schema';
import { ReferralClaim } from 'src/user/schemas/referral-claim.schema';
import { User } from 'src/user/schemas/user.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import {
  BRAND_MATCH_PORT_PROVIDER,
  MongoBrandMatchAdapter,
} from './brand-match/brand-match.mongo.adapter';
import { BrandMatchPort } from './brand-match/brand-match.port';
import { PostgresBrandMatchAdapter } from './brand-match/brand-match.postgres.adapter';
import {
  BRAND_PAGES_PORT_PROVIDER,
  MongoBrandPagesAdapter,
} from './brand-pages/brand-pages.mongo.adapter';
import { BrandPagesPort } from './brand-pages/brand-pages.port';
import { PostgresBrandPagesAdapter } from './brand-pages/brand-pages.postgres.adapter';
import {
  MongoWithdrawFeeCouponsAdapter,
  WITHDRAW_FEE_COUPONS_PORT_PROVIDER,
} from './withdraw-fee-coupons/withdraw-fee-coupons.mongo.adapter';
import { WithdrawFeeCouponsPort } from './withdraw-fee-coupons/withdraw-fee-coupons.port';
import { PostgresWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons/withdraw-fee-coupons.postgres.adapter';

const DUMMY_POSTGRES_URL =
  'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';

const DUMMY_MODEL = {
  findOne: jest.fn(),
  find: jest.fn(),
  findById: jest.fn(),
  countDocuments: jest.fn(),
};

function moduleImports(mod: Type<unknown>): unknown[] {
  return (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
}

function moduleProviders(mod: Type<unknown>): unknown[] {
  return (
    (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? []
  );
}

describe('Wave 3E-1b port wiring across AdminModule, InvolveModule, and QuestTaskEngineModule', () => {
  const prevStore = process.env.DATA_STORE;
  const prevUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevUrl;
  });

  it('imports DataAccessModule and lists the 5 FactoryProvider bindings on their modules', () => {
    expect(moduleImports(AdminModule)).toContain(DataAccessModule);
    expect(moduleImports(InvolveModule)).toContain(DataAccessModule);
    expect(moduleImports(QuestTaskEngineModule)).toContain(DataAccessModule);

    const adminProviders = moduleProviders(AdminModule);
    expect(adminProviders).toContain(WITHDRAW_FEE_COUPONS_PORT_PROVIDER);
    expect(adminProviders).toContain(BRAND_MATCH_PORT_PROVIDER);
    expect(adminProviders).toContain(BRAND_PAGES_PORT_PROVIDER);

    expect(moduleProviders(InvolveModule)).toContain(
      CONVERSION_INGEST_PORT_PROVIDER,
    );
    expect(moduleProviders(QuestTaskEngineModule)).toContain(
      QUEST_TASK_AWARDS_PORT_PROVIDER,
    );
  });

  const cases = [
    {
      label: 'WithdrawFeeCouponsPort',
      token: WithdrawFeeCouponsPort,
      provider: WITHDRAW_FEE_COUPONS_PORT_PROVIDER,
      mongoCtor: MongoWithdrawFeeCouponsAdapter,
      pgCtor: PostgresWithdrawFeeCouponsAdapter,
      models: [
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponRedemption.name,
        Withdraw.name,
      ],
    },
    {
      label: 'BrandMatchPort',
      token: BrandMatchPort,
      provider: BRAND_MATCH_PORT_PROVIDER,
      mongoCtor: MongoBrandMatchAdapter,
      pgCtor: PostgresBrandMatchAdapter,
      models: [Offer.name, Brand.name],
    },
    {
      label: 'BrandPagesPort',
      token: BrandPagesPort,
      provider: BRAND_PAGES_PORT_PROVIDER,
      mongoCtor: MongoBrandPagesAdapter,
      pgCtor: PostgresBrandPagesAdapter,
      models: [Offer.name, Brand.name, Coupon.name, FeeRate.name],
    },
    {
      label: 'QuestTaskAwardsPort',
      token: QuestTaskAwardsPort,
      provider: QUEST_TASK_AWARDS_PORT_PROVIDER,
      mongoCtor: MongoQuestTaskAwardsAdapter,
      pgCtor: PostgresQuestTaskAwardsAdapter,
      models: [
        Quest.name,
        User.name,
        Membership.name,
        Point.name,
        QuestEventIngestion.name,
        QuestTaskProgress.name,
        QuestContribution.name,
        QuestConversionState.name,
        ReferralClaim.name,
        Brand.name,
      ],
    },
    {
      label: 'ConversionIngestPort',
      token: ConversionIngestPort,
      provider: CONVERSION_INGEST_PORT_PROVIDER,
      mongoCtor: MongoConversionIngestAdapter,
      pgCtor: PostgresConversionIngestAdapter,
      models: [
        Offer.name,
        Deeplink.name,
        Conversion.name,
        GototrackActivationEvent.name,
        WalletAdjustment.name,
        User.name,
        FeeRate.name,
        BrandTermsVersion.name,
      ],
    },
  ] as const;

  describe.each(cases)(
    '$label FactoryProvider',
    ({ token, provider, mongoCtor, pgCtor, models }) => {
      it('defaults to the Mongo adapter when DATA_STORE is unset', async () => {
        delete process.env.DATA_STORE;
        const ref = await Test.createTestingModule({
          providers: [
            provider,
            ...models.map((name) => ({
              provide: getModelToken(name),
              useValue: DUMMY_MODEL,
            })),
          ],
        }).compile();
        expect(ref.get(token)).toBeInstanceOf(mongoCtor);
      });

      it('resolves the Postgres adapter when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL = DUMMY_POSTGRES_URL;
        const ref = await Test.createTestingModule({
          providers: [
            provider,
            { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
          ],
        }).compile();
        expect(ref.get(token)).toBeInstanceOf(pgCtor);
      });

      it('fails closed with POSTGRES_POOL_MISSING_MESSAGE when DATA_STORE=postgres without POSTGRES_POOL', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL = DUMMY_POSTGRES_URL;
        await expect(
          Test.createTestingModule({
            providers: [provider],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      });

      it('fails closed when DATA_STORE=mongo omits a required Mongoose model', async () => {
        process.env.DATA_STORE = 'mongo';
        await expect(
          Test.createTestingModule({
            providers: [provider],
          }).compile(),
        ).rejects.toThrow(/missing/i);
      });
    },
  );
});
