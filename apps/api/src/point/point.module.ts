import { Module } from '@nestjs/common';
import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { PointService } from './point.service';
import { PointController } from './point.controller';
import { TasksService } from './tasksService';
import { AdminPointGrantController } from './admin-point-grant.controller';
import { AdminPointGrantScheduleCron } from './admin-point-grant-schedule.cron';
import { QuestAutoCloseCron } from './quest-auto-close.cron';
import { MongoQuestAutoCloseAdapter } from './quest-auto-close.mongo.adapter';
import { QuestAutoClosePort } from './quest-auto-close.port';
import { QuestAutoClosePostgresAdapter } from './quest-auto-close.postgres.adapter';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Point, PointSchema } from './schemas/point.schema';
import { CacheModule } from '@nestjs/cache-manager';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { JwtService } from '@nestjs/jwt';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from './schemas/social-reward.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from './schemas/referral-programme.schema';
import { ReferralProgrammeService } from './referral-programme.service';
import { REFERRAL_PROGRAMME_PORT_PROVIDER } from './referral-programme.mongo.adapter';
import { MediaModule } from 'src/media/media.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { NotificationModule } from 'src/notification/notification.module';
import { AnalyticsModule } from 'src/analytics/analytics.module';
import {
  QuestMediaWriteCommand,
  QuestMediaWriteCommandSchema,
} from './schemas/quest-media-write-command.schema';
import {
  QuestMediaCleanup,
  QuestMediaCleanupSchema,
} from './schemas/quest-media-cleanup.schema';
import { QUEST_MEDIA_WRITE_PORT_PROVIDER } from './quest-media-write.mongo.adapter';
import { QuestMediaWriteService } from './quest-media-write.service';
import { QuestMediaCleanupService } from './quest-media-cleanup.service';
import { QUEST_MEDIA_CLEANUP_PORT_PROVIDER } from './quest-media-cleanup.mongo.adapter';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QUEST_MEDIA_QA_PORT_PROVIDER } from './quest-media-qa.mongo.adapter';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import {
  MembershipTier,
  MembershipTierSchema,
} from 'src/admin/membership/schemas/membership-tier.schema';
import { MongoQuestTaskCatalogAdapter } from './quest-task-catalog.mongo.adapter';
import { QuestTaskCatalogPort } from './quest-task-catalog.port';
import { QuestTaskCatalogPostgresAdapter } from './quest-task-catalog.postgres.adapter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import { QuestRevisionPort } from './quest-revision.port';
import { QuestRevisionPostgresAdapter } from './quest-revision.postgres.adapter';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from './schemas/quest-task-activity.schema';
import { MongoQuestTaskInsightsAdapter } from './quest-task-insights.mongo.adapter';
import { QuestTaskInsightsPort } from './quest-task-insights.port';
import { QuestTaskInsightsPostgresAdapter } from './quest-task-insights.postgres.adapter';
import { QuestTaskInsightsService } from './quest-task-insights.service';
import { MongoQuestBrandPopularityAdapter } from './quest-brand-popularity.mongo.adapter';
import { QuestBrandPopularityPort } from './quest-brand-popularity.port';
import { QuestBrandPopularityPostgresAdapter } from './quest-brand-popularity.postgres.adapter';
import { MongoQuestTaskActivityAdapter } from './quest-task-activity.mongo.adapter';
import { QuestTaskActivityPort } from './quest-task-activity.port';
import { QuestTaskActivityPostgresAdapter } from './quest-task-activity.postgres.adapter';
import { DAILY_POINTS_PORT_PROVIDER } from './daily-points.mongo.adapter';
import { POINT_LEDGER_READ_PORT_PROVIDER } from './point-ledger-read.mongo.adapter';
import { POINT_STORE_PORT_PROVIDER } from './point-store.mongo.adapter';
import { QuestTaskInsightsController } from './quest-task-insights.controller';
import { QuestProvisionalScoreModule } from 'src/quest-provisional-score/quest-provisional-score.module';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
// #1060 Phase 8 — the preflight service consults PartnerRegistryService to
// resolve settlement_hold_hours per (partner_key, action_key) so publish is
// blocked when the draft's reward_distribution_delay_days can't cover the
// partner's own clearing window plus a 7-day safety pad. Injection is strict
// (no @Optional()) so a future composition that drops this import trips DI
// at boot rather than silently downgrading the money-path partner guard.
import { PartnerModule } from 'src/partner/partner.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';

@Module({
  imports: [
    CacheModule.register(),
    DataAccessModule,
    // #1300 — mid-campaign quest task edits write a forensic record.
    AdminActivityModule,
    AnalyticsModule,
    MediaModule,
    QuestTaskEngineModule,
    QuestProvisionalScoreModule,
    PartnerModule,
    AdminScopeModule,
    // The point TasksService cron dispatches cashback/referral notifications;
    // without this import Nest fails bootstrap with UnknownDependenciesException
    // (i.e. a failed deploy health check, not a local error).
    NotificationModule,
    // The nightly points cron records whether it actually worked, for the
    // daily operations note. @Optional() injection means a missing import here
    // fails SILENTLY — the job runs, nothing is recorded, and the note reports
    // a flow that has "never run". `point.module.spec.ts` pins this.
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Point.name, schema: PointSchema },
      { name: Offer.name, schema: OfferSchema },
      // Read-only (#2839, #2872): the customer quest reads name a shop after its
      // linked Brand. Injected @Optional(), so point.module.spec pins it.
      { name: Brand.name, schema: BrandSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: QuestTaskActivity.name, schema: QuestTaskActivitySchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      // 18B (#4812): the nightly referral bonus clawback writes the inviters'
      // take-back lines. Injected @Optional(), so point.module.spec pins it.
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
      {
        name: QuestMediaWriteCommand.name,
        schema: QuestMediaWriteCommandSchema,
      },
      { name: QuestMediaCleanup.name, schema: QuestMediaCleanupSchema },
      // #6403: the daily points run's lease, on the shared lease collection.
      // TasksService injects the port @Optional(), so point.module.spec pins it.
      {
        name: QuestProvisionalScoreLease.name,
        schema: QuestProvisionalScoreLeaseSchema,
      },
    ]),
  ],
  controllers: [
    PointController,
    QuestTaskInsightsController,
    AdminPointGrantController,
  ],
  // InvolveService removed: the point cron's only reference to it was
  // fully commented-out dead code, so the provider (and its injection into
  // TasksService) was vestigial.
  providers: [
    PointService,
    // #6403 Part 11c-1: PointService's ledger reads.
    POINT_LEDGER_READ_PORT_PROVIDER,
    POINT_STORE_PORT_PROVIDER,
    TasksService,
    QuestAutoCloseCron,
    ...createStorePortProvider(
      QuestAutoClosePort,
      MongoQuestAutoCloseAdapter,
      (pool) => new QuestAutoClosePostgresAdapter(pool),
    ),
    AdminPointGrantScheduleCron,
    JwtService,
    QuestMediaWriteService,
    QUEST_MEDIA_WRITE_PORT_PROVIDER,
    QuestMediaCleanupService,
    // #6403 Part 12a: the media clean-up journal reads and writes only
    // through this port. The service requires it; the wiring spec pins it.
    QUEST_MEDIA_CLEANUP_PORT_PROVIDER,
    QuestMediaQaService,
    // #6403 Part 12c: the media QA status and clean-up read and write only
    // through this port. The service requires it; the wiring spec pins it.
    QUEST_MEDIA_QA_PORT_PROVIDER,
    QuestTaskCatalogService,
    ...createStorePortProvider(
      QuestTaskCatalogPort,
      MongoQuestTaskCatalogAdapter,
      (pool) => new QuestTaskCatalogPostgresAdapter(pool),
    ),
    QuestEconomicMutationPolicy,
    QuestRevisionPreflightService,
    // #6403 Part 13b-1: the publish preflight reads quests and offers only
    // through this port. The service requires it; the wiring spec pins it.
    ...createStorePortProvider(
      QuestRevisionPort,
      MongoQuestRevisionAdapter,
      (pool) => new QuestRevisionPostgresAdapter(pool),
    ),
    QuestRevisionService,
    QuestTaskInsightsService,
    ...createStorePortProvider(
      QuestTaskInsightsPort,
      MongoQuestTaskInsightsAdapter,
      (pool) => new QuestTaskInsightsPostgresAdapter(pool),
    ),
    // #6403 Part 2a: the catalogue's brand ranking and the insights roll-up
    // read through these ports. The ranking port is injected @Optional(), so
    // quest-task-aggregations.wiring.spec pins that it is listed here.
    ...createStorePortProvider(
      QuestBrandPopularityPort,
      MongoQuestBrandPopularityAdapter,
      (pool) => new QuestBrandPopularityPostgresAdapter(pool),
    ),
    ...createStorePortProvider(
      QuestTaskActivityPort,
      MongoQuestTaskActivityAdapter,
      (pool) => new QuestTaskActivityPostgresAdapter(pool),
    ),
    // #6403 Parts 2b-1 and 2b-2: the daily points run reads and writes only
    // through this port. TasksService requires it; point.module.spec pins it.
    DAILY_POINTS_PORT_PROVIDER,
    // #6403: one daily points run at a time (daily-points-run-fence.ts).
    // Injected @Optional() into TasksService; point.module.spec pins it.
    LEASE_PORT_PROVIDER,
    // The referral card's words, editable by a superadmin. Registered here
    // rather than in AdminModule because it reads the same referral rules the
    // payout engine does, and those live in this module.
    ReferralProgrammeService,
    REFERRAL_PROGRAMME_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    RateLimitGuard,
    // FirebaseAuthGuard is required so OptionalFirebaseAuthGuard can compose it;
    // User + JwtService deps are already registered above.
    FirebaseAuthGuard,
    OptionalFirebaseAuthGuard,
    AuthAdminGuard,
  ],
  /*
   * ReferralProgrammeService is exported, not just provided: the admin
   * Referrals table and the TasksModule payout path both live outside this
   * module and both need the inviter reward settings. Without the export
   * Nest cannot resolve it there, and an @Optional() injection point turns
   * that into a silent undefined — the settings would simply stop applying
   * on those paths, paying the old rate with nothing on screen to say so.
   */
  exports: [PointService, ReferralProgrammeService],
})
export class PointModule {}
