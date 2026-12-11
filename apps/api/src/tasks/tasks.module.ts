import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TasksService } from './tasks.service';
import { TasksController } from './tasks.controller';
import { InvolveModule } from 'src/involve/involve.module';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { CacheModule } from '@nestjs/cache-manager';
import { MongooseModule } from '@nestjs/mongoose';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/entities/offer.entity';
import { OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from 'src/point/schemas/social-reward.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import { GoogleDriveService } from 'src/google-drive/google-drive.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { WITHDRAW_CRONJOB_PORT_PROVIDER } from 'src/withdraw/cronjob/withdraw-cronjob.mongo.adapter';
import { CountriesModule } from 'src/countries/countries.module';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { WITHDRAW_READ_PORT_PROVIDER } from 'src/withdraw/withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from 'src/withdraw/withdraw-store.mongo.adapter';
import { Withdraw } from 'src/withdraw/entities/withdraw.entity';
import { WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import {
  RewardList,
  RewardListSchema,
} from 'src/withdraw/schemas/rewardList.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { PointModule } from 'src/point/point.module';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { NotificationModule } from 'src/notification/notification.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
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
  LegacyRewardManifestRecord,
  LegacyRewardManifestSchema,
} from './schemas/legacy-reward-manifest.schema';
import {
  LegacyRewardResolutionCommand,
  LegacyRewardResolutionCommandSchema,
} from './schemas/legacy-reward-resolution-command.schema';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER } from 'src/withdraw/account-closure-payout.mongo.adapter';
import { TASKS_PORT_PROVIDER } from './tasks.mongo.adapter';

@Module({
  imports: [
    DataAccessModule,
    CacheModule.register(),
    RevenueCatConfigurationModule,
    // TasksService asserts durableJournalRequired() before sweeping statuses.
    QuestTaskEngineModule,
    PointModule,
    // InvolveModule stays: JobService (a provider here) uses InvolveService for
    // conversion pulls. AffiliateModule adds the seam the update-offers route
    // dispatches through.
    InvolveModule,
    AffiliateModule,
    // WithdrawService (provided below) audits via AdminActivityService — same
    // seam as WithdrawModule. Without this import Nest fails Railway health
    // checks with UnknownDependenciesException on boot.
    AdminActivityModule,
    // Same reason as AdminActivityModule: WithdrawService (and TasksService's
    // cashback reconciliation) dispatch member notifications, so the provider
    // must be resolvable here too or boot fails.
    NotificationModule,
    OpsAlertModule,
    // Same reason again (#1953): WithdrawService reads the per-market launch
    // and brake state from `market_availability` now that it no longer comes
    // from environment variables. `api-route-inventory.spec.ts` boots the real
    // AppModule and caught this omission before a deploy could.
    MarketAvailabilityModule,
    // WithdrawService reads registry rails so Create country can open crypto
    // for a new ISO-2. Optional on the constructor for hand-built unit tests;
    // production must inject it or new-country payouts fail closed.
    CountriesModule,
    // TasksController is guarded by AuthAdminGuard, which injects JwtService.
    // Without this registration Nest cannot resolve the guard's dependency and
    // the whole app fails to boot (UnknownDependenciesException). Mirrors the
    // JwtModule registration in every other AuthAdminGuard-protected module.
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: User.name, schema: UserSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
      {
        name: QuestConversionTransition.name,
        schema: QuestConversionTransitionSchema,
      },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: Point.name, schema: PointSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: RewardList.name, schema: RewardListSchema },
      // Keep in lockstep with WithdrawModule — TasksModule re-provides
      // WithdrawService for cron/job wiring and must own the same models.
      { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
      {
        name: WithdrawFeeCouponRedemption.name,
        schema: WithdrawFeeCouponRedemptionSchema,
      },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      { name: Membership.name, schema: MembershipSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      // #5484: the reward key store every reward grant reads and writes.
      { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
      { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
      {
        name: LegacyRewardManifestRecord.name,
        schema: LegacyRewardManifestSchema,
      },
      {
        name: LegacyRewardResolutionCommand.name,
        schema: LegacyRewardResolutionCommandSchema,
      },
      // #6403: the daily points run's lease, which update-points takes too.
      {
        name: QuestProvisionalScoreLease.name,
        schema: QuestProvisionalScoreLeaseSchema,
      },
    ]),
  ],
  controllers: [TasksController],
  providers: [
    TasksService,
    // #6401 Parts 10a and 10b: TasksService reads and writes only through it.
    TASKS_PORT_PROVIDER,
    // #6403: the daily points lease, injected @Optional() into TasksService;
    // tasks.module.spec pins it.
    LEASE_PORT_PROVIDER,
    GoogleDriveService,
    JobService,
    // #6405 Part 18: JobService's Conversion reads (no MissionOrder here, so
    // the claim months come back empty, as before).
    WITHDRAW_CRONJOB_PORT_PROVIDER,
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    // #6405 Part 25a: WithdrawService's balance gate reads through it.
    WITHDRAW_READ_PORT_PROVIDER,
    // #8973: TasksModule re-provides WithdrawService; keep its optional
    // TransactionPort and AccountClosurePayoutPort in lockstep with
    // WithdrawModule so Postgres runs do not resolve them to undefined.
    ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
  ],
})
export class TasksModule {}
