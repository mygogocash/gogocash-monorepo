import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminModule } from 'src/admin/admin.module';
import { TasksModule } from 'src/tasks/tasks.module';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { InvolveModule } from 'src/involve/involve.module';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { UserIdentity } from 'src/user/schemas/user-identity.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';

import {
  ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
  MongoAccountClosurePayoutAdapter,
} from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutPort } from './account-closure-payout.port';
import { PostgresAccountClosurePayoutAdapter } from './account-closure-payout.postgres.adapter';
import { ConversionTermsStorePort } from './conversion-terms-store.port';
import { PostgresConversionTermsStoreAdapter } from './conversion-terms-store.postgres.adapter';
import {
  MongoPartnerRereadHealthAdapter,
  PARTNER_REREAD_HEALTH_PORT_PROVIDER,
} from './cronjob/partner-reread-health.mongo.adapter';
import { PartnerRereadHealthPort } from './cronjob/partner-reread-health.port';
import { PostgresPartnerRereadHealthAdapter } from './cronjob/partner-reread-health.postgres.adapter';
import {
  MongoWithdrawCronjobAdapter,
  WITHDRAW_CRONJOB_PORT_PROVIDER,
} from './cronjob/withdraw-cronjob.mongo.adapter';
import { WithdrawCronjobPort } from './cronjob/withdraw-cronjob.port';
import { PostgresWithdrawCronjobAdapter } from './cronjob/withdraw-cronjob.postgres.adapter';
import {
  MongoPartnerReversalAdapter,
  PARTNER_REVERSAL_PORT_PROVIDER,
} from './partner-reversal.mongo.adapter';
import { PartnerReversalPort } from './partner-reversal.port';
import { PostgresPartnerReversalAdapter } from './partner-reversal.postgres.adapter';
import {
  MongoPayoutShadowHistogramAdapter,
  PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
} from './payout-shadow-histogram.mongo.adapter';
import { PayoutShadowHistogramModule } from './payout-shadow-histogram.module';
import { PayoutShadowHistogramStorePort } from './payout-shadow-histogram.port';
import { PostgresPayoutShadowHistogramAdapter } from './payout-shadow-histogram.postgres.adapter';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { PartnerRereadHealthRecord } from './schemas/partner-reread-health.schema';
import { UserContactOtp } from './schemas/user-contact-otp.schema';
import { Withdraw } from './schemas/withdraw.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import {
  MongoUserContactOtpAdapter,
  USER_CONTACT_OTP_PORT_PROVIDER,
} from './user-contact-otp.mongo.adapter';
import { UserContactOtpPort } from './user-contact-otp.port';
import { PostgresUserContactOtpAdapter } from './user-contact-otp.postgres.adapter';
import {
  MongoWithdrawReadAdapter,
  WITHDRAW_READ_PORT_PROVIDER,
} from './withdraw-read.mongo.adapter';
import { WithdrawReadPort } from './withdraw-read.port';
import { PostgresWithdrawReadAdapter } from './withdraw-read.postgres.adapter';
import {
  MongoWithdrawStoreAdapter,
  WITHDRAW_STORE_PORT_PROVIDER,
} from './withdraw-store.mongo.adapter';
import { WithdrawStorePort } from './withdraw-store.port';
import { PostgresWithdrawStoreAdapter } from './withdraw-store.postgres.adapter';
import { GoGoPassBenefitRedemption } from './schemas/gogopass-benefit-redemption.schema';
import { RewardList } from './schemas/rewardList.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawFeeCoupon } from './schemas/withdraw-fee-coupon.schema';
import { WithdrawModule } from './withdraw.module';

const importsOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

const providersOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

const noopPool = () => ({ query: jest.fn() });

describe('withdraw final Postgres ports wiring (Wave 4F-2)', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it.each([
    ['PayoutShadowHistogramModule', PayoutShadowHistogramModule],
    ['WithdrawModule', WithdrawModule],
    ['TasksModule', TasksModule],
    ['AdminModule', AdminModule],
    ['InvolveModule', InvolveModule],
  ])('%s imports DataAccessModule so POSTGRES_POOL is visible', (_n, mod) => {
    expect(importsOf(mod)).toContain(DataAccessModule);
  });

  it.each([
    [
      'PayoutShadowHistogramModule',
      PayoutShadowHistogramModule,
      [PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER],
    ],
    [
      'WithdrawModule',
      WithdrawModule,
      [
        WITHDRAW_STORE_PORT_PROVIDER,
        WITHDRAW_READ_PORT_PROVIDER,
        USER_CONTACT_OTP_PORT_PROVIDER,
        ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
        WITHDRAW_CRONJOB_PORT_PROVIDER,
        PARTNER_REREAD_HEALTH_PORT_PROVIDER,
      ],
    ],
    [
      'TasksModule',
      TasksModule,
      [
        WITHDRAW_CRONJOB_PORT_PROVIDER,
        WITHDRAW_STORE_PORT_PROVIDER,
        WITHDRAW_READ_PORT_PROVIDER,
      ],
    ],
    [
      'AdminModule',
      AdminModule,
      [
        WITHDRAW_CRONJOB_PORT_PROVIDER,
        WITHDRAW_STORE_PORT_PROVIDER,
        WITHDRAW_READ_PORT_PROVIDER,
      ],
    ],
    ['InvolveModule', InvolveModule, [PARTNER_REVERSAL_PORT_PROVIDER]],
  ])(
    '%s wires expected *_PORT_PROVIDER entries in MODULE_METADATA.PROVIDERS',
    (_n, mod, expectedProviders) => {
      const providers = providersOf(mod);
      for (const expected of expectedProviders) {
        expect(providers).toContain(expected);
      }
    },
  );

  it('constructs PostgresConversionTermsStoreAdapter over a pg connection', () => {
    const adapter = new PostgresConversionTermsStoreAdapter(noopPool(), true);
    expect(adapter).toBeInstanceOf(ConversionTermsStorePort);
    expect(adapter).toBeInstanceOf(PostgresConversionTermsStoreAdapter);
  });

  describe.each([
    {
      name: 'PayoutShadowHistogramStorePort',
      provider: PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
      token: PayoutShadowHistogramStorePort,
      mongoClass: MongoPayoutShadowHistogramAdapter,
      postgresClass: PostgresPayoutShadowHistogramAdapter,
      modelTokens: [getConnectionToken()],
    },
    {
      name: 'PartnerRereadHealthPort',
      provider: PARTNER_REREAD_HEALTH_PORT_PROVIDER,
      token: PartnerRereadHealthPort,
      mongoClass: MongoPartnerRereadHealthAdapter,
      postgresClass: PostgresPartnerRereadHealthAdapter,
      modelTokens: [getModelToken(PartnerRereadHealthRecord.name)],
    },
    {
      name: 'UserContactOtpPort',
      provider: USER_CONTACT_OTP_PORT_PROVIDER,
      token: UserContactOtpPort,
      mongoClass: MongoUserContactOtpAdapter,
      postgresClass: PostgresUserContactOtpAdapter,
      modelTokens: [
        getModelToken(User.name),
        getModelToken(UserContactOtp.name),
        getModelToken(UserIdentity.name),
      ],
    },
    {
      name: 'AccountClosurePayoutPort',
      provider: ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
      token: AccountClosurePayoutPort,
      mongoClass: MongoAccountClosurePayoutAdapter,
      postgresClass: PostgresAccountClosurePayoutAdapter,
      modelTokens: [
        getModelToken(User.name),
        getModelToken(WithdrawMethod.name),
        getModelToken(Withdraw.name),
      ],
    },
    {
      name: 'WithdrawCronjobPort',
      provider: WITHDRAW_CRONJOB_PORT_PROVIDER,
      token: WithdrawCronjobPort,
      mongoClass: MongoWithdrawCronjobAdapter,
      postgresClass: PostgresWithdrawCronjobAdapter,
      modelTokens: [
        getModelToken(Conversion.name),
        getModelToken(MissionOrder.name),
      ],
    },
    {
      name: 'PartnerReversalPort',
      provider: PARTNER_REVERSAL_PORT_PROVIDER,
      token: PartnerReversalPort,
      mongoClass: MongoPartnerReversalAdapter,
      postgresClass: PostgresPartnerReversalAdapter,
      modelTokens: [
        getModelToken(Conversion.name),
        getModelToken(Offer.name),
        getModelToken(WalletAdjustment.name),
        getModelToken(FeeRate.name),
        getModelToken(User.name),
      ],
    },
    {
      name: 'WithdrawReadPort',
      provider: WITHDRAW_READ_PORT_PROVIDER,
      token: WithdrawReadPort,
      mongoClass: MongoWithdrawReadAdapter,
      postgresClass: PostgresWithdrawReadAdapter,
      modelTokens: [
        getModelToken(User.name),
        getModelToken(FeeRate.name),
        getModelToken(Conversion.name),
        getModelToken(Withdraw.name),
        getModelToken(WalletAdjustment.name),
        getModelToken(UserMyCashback.name),
      ],
    },
    {
      name: 'WithdrawStorePort',
      provider: WITHDRAW_STORE_PORT_PROVIDER,
      token: WithdrawStorePort,
      mongoClass: MongoWithdrawStoreAdapter,
      postgresClass: PostgresWithdrawStoreAdapter,
      modelTokens: [
        getModelToken(User.name),
        getModelToken(Withdraw.name),
        getModelToken(FeeRate.name),
        getModelToken(Offer.name),
        getModelToken(Conversion.name),
        getModelToken(RewardList.name),
        getModelToken(Quest.name),
        getModelToken(WithdrawMethod.name),
        getModelToken(UserMyCashback.name),
        getModelToken(WithdrawFeeCoupon.name),
        getModelToken(WithdrawFeeCouponRedemption.name),
        getModelToken(GoGoPassBenefitRedemption.name),
        getModelToken(Membership.name),
        getModelToken(WalletAdjustment.name),
        getConnectionToken(),
        AdminActivityService,
        getModelToken(RewardKeyRefusal.name),
        getModelToken(RewardKeyRelease.name),
      ],
    },
  ])(
    '$name provider switching',
    ({ provider, token, mongoClass, postgresClass, modelTokens }) => {
      it('resolves Mongo adapter when DATA_STORE is mongo', async () => {
        process.env.DATA_STORE = 'mongo';
        const mod = await Test.createTestingModule({
          providers: [
            provider,
            ...modelTokens.map((m) => ({ provide: m, useValue: {} })),
          ],
        }).compile();
        expect(mod.get(token)).toBeInstanceOf(mongoClass);
      });

      it('fails closed when DATA_STORE is mongo and a required Mongoose model is omitted', async () => {
        process.env.DATA_STORE = 'mongo';
        await expect(
          Test.createTestingModule({
            providers: [
              provider,
              ...modelTokens
                .slice(1)
                .map((m) => ({ provide: m, useValue: {} })),
            ],
          }).compile(),
        ).rejects.toThrow();
      });

      it('resolves Postgres adapter when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgres://user:pass@localhost:5432/test?sslmode=require';
        const mod = await Test.createTestingModule({
          providers: [
            provider,
            { provide: POSTGRES_POOL, useValue: noopPool() },
          ],
        }).compile();
        expect(mod.get(token)).toBeInstanceOf(postgresClass);
      });

      it('fails closed with POSTGRES_POOL_MISSING_MESSAGE when DATA_STORE=postgres and POSTGRES_POOL is absent', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgres://user:pass@localhost:5432/test?sslmode=require';
        await expect(
          Test.createTestingModule({
            providers: [provider],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      });
    },
  );
});
