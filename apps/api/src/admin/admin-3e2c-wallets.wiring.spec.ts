import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { QuestTaskProgress } from 'src/quest-task-engine/schemas/quest-task-progress.schema';
import { ReferralClaim } from 'src/user/schemas/referral-claim.schema';
import { ReferralFunnelDay } from 'src/user/schemas/referral-funnel-day.schema';
import { ReferralLinkOpen } from 'src/user/schemas/referral-link-open.schema';
import { ReferralVisit } from 'src/user/schemas/referral-visit.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminModule } from './admin.module';
import {
  PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
  MongoPayoutDetailsExpiryAdapter,
} from './payout-details-expiry/payout-details-expiry.mongo.adapter';
import { PayoutDetailsExpiryPort } from './payout-details-expiry/payout-details-expiry.port';
import { PostgresPayoutDetailsExpiryAdapter } from './payout-details-expiry/payout-details-expiry.postgres.adapter';
import { PayoutDetailsExpiryService } from './payout-details-expiry/payout-details-expiry.service';
import {
  ADMIN_REFERRALS_PORT_PROVIDER,
  MongoAdminReferralsAdapter,
} from './referrals/admin-referrals.mongo.adapter';
import { AdminReferralsPort } from './referrals/admin-referrals.port';
import { PostgresAdminReferralsAdapter } from './referrals/admin-referrals.postgres.adapter';
import {
  MongoReferralAttributionRepairAdapter,
  REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER,
} from './referrals/referral-attribution-repair.mongo.adapter';
import { ReferralAttributionRepairPort } from './referrals/referral-attribution-repair.port';
import { PostgresReferralAttributionRepairAdapter } from './referrals/referral-attribution-repair.postgres.adapter';
import { ReferralAttributionRepairService } from './referrals/referral-attribution-repair.service';
import { ReferralsService } from './referrals/referrals.service';
import { ReferralAttributionRepair } from './referrals/schemas/referral-attribution-repair.schema';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from './rewards/schemas/reward-key.schema';
import { WalletAdjustment } from './wallets/schemas/wallet-adjustment.schema';
import {
  MongoWalletsAdapter,
  WALLETS_PORT_PROVIDER,
} from './wallets/wallets.mongo.adapter';
import { WalletsPort } from './wallets/wallets.port';
import { PostgresWalletsAdapter } from './wallets/wallets.postgres.adapter';
import { WalletsService } from './wallets/wallets.service';

function injectedTokensOf(cls: unknown): unknown[] {
  const paramTypes = (Reflect.getMetadata('design:paramtypes', cls as object) ??
    []) as unknown[];
  const declared = (Reflect.getMetadata(
    SELF_DECLARED_DEPS_METADATA,
    cls as object,
  ) ?? []) as Array<{ index: number; param: unknown }>;
  return [...paramTypes, ...declared.map((entry) => entry.param)];
}

describe('Wave 3E-2c admin wallets, expiry, and referrals wiring', () => {
  it('registers DataAccessModule and switching FactoryProviders on AdminModule', () => {
    const adminImports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AdminModule,
    ) ?? []) as unknown[];
    const adminProviders = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) ?? []) as unknown[];

    expect(adminImports).toContain(DataAccessModule);
    expect(adminProviders).toEqual(
      expect.arrayContaining([
        PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
        ADMIN_REFERRALS_PORT_PROVIDER,
        REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER,
        WALLETS_PORT_PROVIDER,
      ]),
    );

    expect(injectedTokensOf(PayoutDetailsExpiryService)).toContain(
      PayoutDetailsExpiryPort,
    );
    expect(injectedTokensOf(ReferralsService)).toContain(AdminReferralsPort);
    expect(injectedTokensOf(ReferralAttributionRepairService)).toContain(
      ReferralAttributionRepairPort,
    );
    expect(injectedTokensOf(WalletsService)).toContain(WalletsPort);
  });

  it('switches all 4 ports on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const modelTokens = [
      Withdraw.name,
      GoGoPassBenefitRedemption.name,
      WithdrawFeeCouponRedemption.name,
      WithdrawFeeCoupon.name,
      User.name,
      ReferralPayout.name,
      ReferralFunnelDay.name,
      ReferralVisit.name,
      ReferralLinkOpen.name,
      ReferralClaim.name,
      Conversion.name,
      FeeRate.name,
      QuestOutbox.name,
      Offer.name,
      ReferralAttributionRepair.name,
      QuestTaskProgress.name,
      WalletAdjustment.name,
      MissionOrder.name,
      RewardKeyRefusal.name,
      RewardKeyRelease.name,
    ].map((name) => ({
      provide: getModelToken(name),
      useValue: { name },
    }));

    const baseMongoDeps = [
      ...modelTokens,
      { provide: getConnectionToken(), useValue: { startSession: jest.fn() } },
      {
        provide: AdminActivityService,
        useValue: { appendRequired: jest.fn() },
      },
    ];

    try {
      delete process.env.DATA_STORE;
      delete process.env.POSTGRES_URL;

      const mongoRef = await Test.createTestingModule({
        providers: [
          ...baseMongoDeps,
          PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
          ADMIN_REFERRALS_PORT_PROVIDER,
          REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER,
          WALLETS_PORT_PROVIDER,
        ],
      }).compile();

      expect(mongoRef.get(PayoutDetailsExpiryPort)).toBeInstanceOf(
        MongoPayoutDetailsExpiryAdapter,
      );
      expect(mongoRef.get(AdminReferralsPort)).toBeInstanceOf(
        MongoAdminReferralsAdapter,
      );
      expect(mongoRef.get(ReferralAttributionRepairPort)).toBeInstanceOf(
        MongoReferralAttributionRepairAdapter,
      );
      expect(mongoRef.get(WalletsPort)).toBeInstanceOf(MongoWalletsAdapter);

      for (const provider of [
        PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
        ADMIN_REFERRALS_PORT_PROVIDER,
        REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER,
        WALLETS_PORT_PROVIDER,
      ]) {
        await expect(
          Test.createTestingModule({ providers: [provider] }).compile(),
        ).rejects.toThrow(/required when DATA_STORE is mongo/i);
      }

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
          ADMIN_REFERRALS_PORT_PROVIDER,
          REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER,
          WALLETS_PORT_PROVIDER,
        ],
      }).compile();

      expect(pgRef.get(PayoutDetailsExpiryPort)).toBeInstanceOf(
        PostgresPayoutDetailsExpiryAdapter,
      );
      expect(pgRef.get(AdminReferralsPort)).toBeInstanceOf(
        PostgresAdminReferralsAdapter,
      );
      expect(pgRef.get(ReferralAttributionRepairPort)).toBeInstanceOf(
        PostgresReferralAttributionRepairAdapter,
      );
      expect(pgRef.get(WalletsPort)).toBeInstanceOf(PostgresWalletsAdapter);

      for (const provider of [
        PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
        ADMIN_REFERRALS_PORT_PROVIDER,
        REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER,
        WALLETS_PORT_PROVIDER,
      ]) {
        await expect(
          Test.createTestingModule({
            providers: [{ provide: POSTGRES_POOL, useValue: null }, provider],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      }
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });
});
