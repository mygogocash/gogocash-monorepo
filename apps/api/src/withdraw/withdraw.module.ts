import { Module } from '@nestjs/common';
import { StablecoinWithdrawFeeSeed } from './stablecoin-withdraw-fee.seed';
import { STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER } from './stablecoin-withdraw-fee-seed.mongo.adapter';
import { WithdrawService } from './withdraw.service';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawController } from './withdraw.controller';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { CacheModule } from '@nestjs/cache-manager';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  UserIdentity,
  UserIdentitySchema,
} from 'src/user/schemas/user-identity.schema';
import { EmailModule } from 'src/email/email.module';
import { NotificationModule } from 'src/notification/notification.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { InvolveModule } from 'src/involve/involve.module';
import { OptimiseModule } from 'src/optimise/optimise.module';
import { AccesstradeModule } from 'src/accesstrade/accesstrade.module';
import { ImpactModule } from 'src/impact/impact.module';
import {
  UserContactOtp,
  UserContactOtpSchema,
} from './schemas/user-contact-otp.schema';
import { UserContactOtpService } from './user-contact-otp.service';
import { USER_CONTACT_OTP_PORT_PROVIDER } from './user-contact-otp.mongo.adapter';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import { ADMIN_MEMBER_ERASURE_PORT_PROVIDER } from './admin-member-erasure.mongo.adapter';
import { ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER } from './account-closure-payout.mongo.adapter';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { AccountClosurePayoutController } from './account-closure-payout.controller';
import { UserModule } from 'src/user/user.module';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import {
  ReauthProof,
  ReauthProofSchema,
} from 'src/auth/schemas/reauth-proof.schema';
import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from './schemas/withdrawMethod.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import {
  PartnerRereadHealthRecord,
  PartnerRereadHealthSchema,
} from './schemas/partner-reread-health.schema';
import { PartnerRereadHealthService } from './cronjob/partner-reread-health.service';
import { PartnerArchiveUploadService } from './cronjob/partner-archive-upload.service';
import { PARTNER_ARCHIVE_READ_PORT_PROVIDER } from './cronjob/partner-archive-read.mongo.adapter';
import { TasksService } from './tasksService';
import { JobService } from './cronjob/job.service';
import { WITHDRAW_CRONJOB_PORT_PROVIDER } from './cronjob/withdraw-cronjob.mongo.adapter';
import { PARTNER_REREAD_HEALTH_PORT_PROVIDER } from './cronjob/partner-reread-health.mongo.adapter';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from 'src/point/schemas/social-reward.schema';
import { RewardList, RewardListSchema } from './schemas/rewardList.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from './schemas/withdraw-fee-coupon-redemption.schema';
import { GoogleDriveService } from 'src/google-drive/google-drive.service';
import { AnalyticsModule } from 'src/analytics/analytics.module';
import { PointModule } from 'src/point/point.module';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from 'src/admin/rewards/schemas/reward-key.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { QuestProvisionalScoreReconciliationService } from './quest-provisional-score-reconciliation.service';
import { QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER } from './quest-provisional-score-reconciliation.mongo.adapter';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { CountriesModule } from 'src/countries/countries.module';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { PayoutShadowHistogramModule } from './payout-shadow-histogram.module';
import { PlayIntegrityModule } from 'src/play-integrity/play-integrity.module';
import { QuestProvisionalScoreModule } from 'src/quest-provisional-score/quest-provisional-score.module';

@Module({
  imports: [
    CacheModule.register(),
    RevenueCatConfigurationModule,
    AnalyticsModule,
    // The per-market launch and brake state the intake gate enforces. It moved
    // out of environment variables so operators can pull a market's brake from
    // the admin panel without a redeploy.
    MarketAvailabilityModule,
    CountriesModule,
    PointModule,
    InvolveModule,
    OptimiseModule,
    AccesstradeModule,
    // #3111: JobService's nightly re-read reads Impact orders.
    ImpactModule,
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    PayoutShadowHistogramModule,
    // PlayIntegrityGuard runs on the customer money routes; this is where its
    // challenge store, decoder and recorder resolve from (no cycle: that
    // module imports nothing from here).
    PlayIntegrityModule,
    EmailModule,
    NotificationModule,
    OpsAlertModule,
    // #3113 decision 17: AccountClosurePayoutService hands the closure payout
    // to UserService. No cycle: UserModule's imports never reach this module.
    UserModule,
    // The rank-prize payout checks that every order behind a provisional-score
    // rank is approved. No cycle: that module imports only Mongoose features.
    QuestProvisionalScoreModule,
    // #6405 Part 20b: the Postgres pool TRANSACTION_PORT_PROVIDER takes
    // (none while the store is MongoDB).
    DataAccessModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: User.name, schema: UserSchema },
      { name: UserContactOtp.name, schema: UserContactOtpSchema },
      { name: UserIdentity.name, schema: UserIdentitySchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
      // #3110: open missing-order claim months for the status-based re-read,
      // and the per-partner re-read health counters.
      { name: MissionOrder.name, schema: MissionOrderSchema },
      {
        name: PartnerRereadHealthRecord.name,
        schema: PartnerRereadHealthSchema,
      },
      { name: Quest.name, schema: QuestSchema },
      { name: Point.name, schema: PointSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: RewardList.name, schema: RewardListSchema },
      { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
      {
        name: WithdrawFeeCouponRedemption.name,
        schema: WithdrawFeeCouponRedemptionSchema,
      },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      // #5484: the reward key store every reward grant reads and writes.
      { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
      { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
      {
        name: QuestProvisionalScoreLease.name,
        schema: QuestProvisionalScoreLeaseSchema,
      },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      { name: Membership.name, schema: MembershipSchema },
      // #4661: the manual MiniPay route spends a `payout_wallet` proof (#4417).
      { name: ReauthProof.name, schema: ReauthProofSchema },
    ]),
  ],
  controllers: [WithdrawController, AccountClosurePayoutController],
  providers: [
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    // #6405 Part 25a: WithdrawService's balance gate reads through it.
    WITHDRAW_READ_PORT_PROVIDER,
    StablecoinWithdrawFeeSeed,
    STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
    UserContactOtpService,
    USER_CONTACT_OTP_PORT_PROVIDER,
    AdminMemberErasureService,
    ADMIN_MEMBER_ERASURE_PORT_PROVIDER,
    // #6405 Part 20a: the closure plan's reads (AccountClosurePayoutPort).
    // Part 20b: and the cancel's reads and writes, which WithdrawService runs
    // in one TransactionPort run.
    ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AccountClosurePayoutService,
    JwtService,
    TasksService,
    JobService,
    // #6405 Part 18: JobService's Conversion and MissionOrder reads.
    WITHDRAW_CRONJOB_PORT_PROVIDER,
    PartnerRereadHealthService,
    // #6405 Part 18: PartnerRereadHealthService's health rows.
    PARTNER_REREAD_HEALTH_PORT_PROVIDER,
    PartnerArchiveUploadService,
    PARTNER_ARCHIVE_READ_PORT_PROVIDER,
    GoogleDriveService,
    QuestProvisionalScoreReconciliationService,
    // #6405 Part 19a: the quest score re-pull's lease.
    QUEST_PROVISIONAL_SCORE_RECONCILIATION_PORT_PROVIDER,
    ReauthProofService,
  ],
  exports: [WithdrawService],
})
export class WithdrawModule {}
