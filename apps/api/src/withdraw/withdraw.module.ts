import { Module } from '@nestjs/common';
import { StablecoinWithdrawFeeSeed } from './stablecoin-withdraw-fee.seed';
import { WithdrawService } from './withdraw.service';
import { WithdrawMethodService } from './withdraw-method.service';
import { WithdrawTelemetryService } from './withdraw-telemetry.service';
import { WithdrawController } from './withdraw.controller';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { CacheModule } from '@nestjs/cache-manager';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { EmailModule } from 'src/email/email.module';
import { NotificationModule } from 'src/notification/notification.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { InvolveModule } from 'src/involve/involve.module';
import { OptimiseModule } from 'src/optimise/optimise.module';
import { AccesstradeModule } from 'src/accesstrade/accesstrade.module';
import {
  UserContactOtp,
  UserContactOtpSchema,
} from './schemas/user-contact-otp.schema';
import { UserContactOtpService } from './user-contact-otp.service';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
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
import { TasksService } from './tasksService';
import { JobService } from './cronjob/job.service';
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
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { QuestProvisionalScoreReconciliationService } from './quest-provisional-score-reconciliation.service';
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
import {
  SolanaAllowlistEntry,
  SolanaAllowlistEntrySchema,
} from './solana/schemas/solana-allowlist.schema';
import {
  SolanaAtaSponsorship,
  SolanaAtaSponsorshipSchema,
} from './solana/schemas/solana-ata-sponsorship.schema';
import {
  SolanaWalletBinding,
  SolanaWalletBindingSchema,
} from './solana/schemas/solana-wallet-binding.schema';
import {
  SolanaWithdrawChallenge,
  SolanaWithdrawChallengeSchema,
} from './solana/schemas/solana-withdraw-challenge.schema';
import { SolanaRailModule } from './solana/solana-rail.module';
import { SolanaAdminController } from './solana/solana-admin.controller';
import {
  SOLANA_ADMIN_RAIL_CONTEXT,
  readSolanaAdminRailContext,
} from './solana/solana-admin-rail-context';
import { SolanaAllowlistService } from './solana/solana-allowlist.service';
import { SolanaWithdrawController } from './solana/solana-withdraw.controller';
import {
  SOLANA_SENDER_KICK,
  SOLANA_WITHDRAW_RUNTIME,
  SolanaWithdrawService,
  type SolanaSenderKick,
  type SolanaWithdrawRuntime,
} from './solana/solana-withdraw.service';
import {
  SolanaRailState,
  SolanaRailStateSchema,
} from './solana/schemas/solana-rail-state.schema';
import { SolanaLedgerTransitions } from './solana/solana-ledger-transitions';
import {
  SOLANA_SEND_RPC_FACTORY,
  SolanaLoopGate,
} from './solana/solana-loop-gate';
import { SolanaRailAlerts } from './solana/solana-rail-alerts';
import { SolanaRailCron } from './solana/solana-rail.cron';
import { SOLANA_RAIL_ENV } from './solana/solana-rail-status.service';
import { SolanaReconcilerService } from './solana/solana-reconciler.service';
import {
  SOLANA_SEND_MEMBER_CHECKS,
  SolanaSendMemberChecksService,
} from './solana/solana-send-member-checks';
import { createSolanaSendRpcClient } from './solana/solana-send-rpc.client';
import { SolanaSenderService } from './solana/solana-sender.service';
import {
  SOLANA_SIGNER_SOURCE,
  solanaSignerFromEnv,
} from './solana/solana-signer';
import {
  SOLANA_WATCHER_SIGNALS,
  SolanaWatcherSignalsReader,
} from './solana/solana-watcher-signals';

/** Until the sender (#2989) provides the in-process kick, it is a no-op. */
const NO_SENDER_KICK: SolanaSenderKick = { kick: () => undefined };
const SOLANA_WITHDRAW_RUNTIME_DEFAULT: SolanaWithdrawRuntime = {
  now: () => Date.now(),
  fxFetch: (url, init) => globalThis.fetch(url, init),
};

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
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    PayoutShadowHistogramModule,
    // PlayIntegrityGuard runs on the customer money routes; this is where its
    // challenge store, decoder and recorder resolve from (no cycle: that
    // module imports nothing from here).
    PlayIntegrityModule,
    // Solana USDC rail config, brakes and halt latch (#2985). Off by default:
    // with no SOLANA_* env it only logs its boot line, in web and worker.
    SolanaRailModule,
    EmailModule,
    NotificationModule,
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: User.name, schema: UserSchema },
      { name: UserContactOtp.name, schema: UserContactOtpSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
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
      {
        name: QuestProvisionalScoreLease.name,
        schema: QuestProvisionalScoreLeaseSchema,
      },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      { name: Membership.name, schema: MembershipSchema },
      // #2986 — the Solana rail's collections. Registered so autoIndex builds
      // their unique indexes before any rail code exists; nothing reads or
      // writes them while the rail is off.
      {
        name: SolanaWithdrawChallenge.name,
        schema: SolanaWithdrawChallengeSchema,
      },
      { name: SolanaWalletBinding.name, schema: SolanaWalletBindingSchema },
      { name: SolanaAtaSponsorship.name, schema: SolanaAtaSponsorshipSchema },
      { name: SolanaAllowlistEntry.name, schema: SolanaAllowlistEntrySchema },
      // #2989 — read-only here: the sender holds until the watcher's baseline
      // (`_id: 'watcher'`) exists. SolanaRailModule owns the latch writes.
      { name: SolanaRailState.name, schema: SolanaRailStateSchema },
    ]),
  ],
  // #3123 — the Solana admin controller: the audited superadmin allowlist
  // routes (contract v0 §7.3), reachable while the rail is off. #2988 — the
  // member routes (§7.1), which answer "disabled" while the rail is off.
  controllers: [
    WithdrawController,
    SolanaAdminController,
    SolanaWithdrawController,
  ],
  providers: [
    WithdrawService,
    WithdrawTelemetryService,
    WithdrawMethodService,
    StablecoinWithdrawFeeSeed,
    UserContactOtpService,
    JwtService,
    TasksService,
    JobService,
    GoogleDriveService,
    QuestProvisionalScoreReconciliationService,
    SolanaAllowlistService,
    SolanaWithdrawService,
    {
      provide: SOLANA_WITHDRAW_RUNTIME,
      useValue: SOLANA_WITHDRAW_RUNTIME_DEFAULT,
    },
    { provide: SOLANA_SENDER_KICK, useValue: NO_SENDER_KICK },
    // Read per call: the cluster decides the allowlist mode (§7.6).
    {
      provide: SOLANA_ADMIN_RAIL_CONTEXT,
      useValue: readSolanaAdminRailContext,
    },
    // #2989 — the Solana sender and finalized-receipt reconciler (contract v0
    // §9.1, §9.2). Off by default: with no SOLANA_* env each tick returns
    // before any read or network call, and both run only on the cron owner.
    SolanaLedgerTransitions,
    SolanaLoopGate,
    SolanaRailAlerts,
    SolanaSenderService,
    SolanaReconcilerService,
    SolanaRailCron,
    SolanaWatcherSignalsReader,
    {
      provide: SOLANA_WATCHER_SIGNALS,
      useExisting: SolanaWatcherSignalsReader,
    },
    SolanaSendMemberChecksService,
    {
      provide: SOLANA_SEND_MEMBER_CHECKS,
      useExisting: SolanaSendMemberChecksService,
    },
    { provide: SOLANA_SEND_RPC_FACTORY, useValue: createSolanaSendRpcClient },
    {
      provide: SOLANA_SIGNER_SOURCE,
      useFactory: solanaSignerFromEnv,
      inject: [SOLANA_RAIL_ENV],
    },
  ],
  exports: [WithdrawService],
})
export class WithdrawModule {}
