import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { AnalyticsModule } from 'src/analytics/analytics.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { NotificationModule } from 'src/notification/notification.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { QUEST_TASK_STATE_INSPECTOR } from 'src/point/quest-task.contract';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import { resolveInviterRewardSettings } from 'src/point/referral-reward-settings';
import { readStoredDate } from 'src/point/referral-bonus-launch';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from 'src/user/schemas/referral-claim.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAccountRegistrationAdapter } from './account-registration.mongo.adapter';
import { AccountRegistrationPort } from './account-registration.port';
import { PostgresAccountRegistrationAdapter } from './account-registration.postgres.adapter';
import {
  AccountRegistrationService,
  REFERRAL_BONUS_SWITCH_PROVIDER,
  REFERRAL_FRIEND_JOINED_NOTIFY,
  REFERRAL_WINDOW_DAYS_PROVIDER,
  REFERRAL_SIGNUP_ATTACHED_ANALYTICS,
} from './account-registration.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { buildReferralSignupAttachedHook } from 'src/analytics/referral-analytics.hooks';
import { NotificationService } from 'src/notification/notification.service';
import { buildReferralFriendJoinedNotifyHook } from 'src/notification/reward-notify.hooks';
import { CONVERSION_LIFECYCLE_PORT_PROVIDER } from './conversion-lifecycle.mongo.adapter';
import { QuestConversionLifecycleService } from './conversion-lifecycle.service';
import {
  DefaultQuestFxRateProvider,
  QUEST_FX_RATE_PROVIDER,
} from './quest-fx-rate.provider';
import { QuestEngineFailureInjectionHook } from './quest-engine-failure-injection.hook';
import { QuestOutboxConsumerService } from './quest-outbox-consumer.service';
import {
  MongoQuestOutboxDrainAdapter,
  QUEST_OUTBOX_DRAIN_TRANSACTION_PORT_PROVIDER,
} from './quest-outbox-drain.mongo.adapter';
import { QuestOutboxDrainPort } from './quest-outbox-drain.port';
import { PostgresQuestOutboxDrainAdapter } from './quest-outbox-drain.postgres.adapter';
import { QUEST_RECONCILIATION_PORT_PROVIDER } from './quest-reconciliation.mongo.adapter';
import { QuestReconciliationService } from './quest-reconciliation.service';
import {
  MongoQuestConfigFenceAdapter,
  QUEST_CONFIG_TRANSACTION_PORT_PROVIDER,
} from './quest-config-fence.mongo.adapter';
import { QuestConfigFencePort } from './quest-config-fence.port';
import { PostgresQuestConfigFenceAdapter } from './quest-config-fence.postgres.adapter';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QuestTaskProgressController } from './quest-task-progress.controller';
import { QUEST_TASK_AWARDS_PORT_PROVIDER } from './quest-task-awards.mongo.adapter';
import { QuestTaskProgressService } from './quest-task-progress.service';
import { QUEST_REFERRAL_EARNINGS_PORT_PROVIDER } from './quest-referral-earnings.mongo.adapter';
import { QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER } from './quest-referral-programme.mongo.adapter';
import { QuestReferralProgrammePort } from './quest-referral-programme.port';
import { QuestReferralEarningsService } from './quest-referral-earnings.service';
import { QuestTaskStateInspectorService } from './quest-task-state-inspector.service';
import { MongoQuestTaskTransactionAdapter } from './quest-task-transaction.mongo.adapter';
import { QuestTaskTransactionPort } from './quest-task-transaction.port';
import { PostgresQuestTaskTransactionAdapter } from './quest-task-transaction.postgres.adapter';
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import { REFERRAL_V2_START_LINE_PROVIDER } from './referral-v2';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestContribution,
  QuestContributionSchema,
} from './schemas/quest-contribution.schema';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionState,
  QuestConversionStateSchema,
} from './schemas/quest-conversion-state.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import {
  QuestEventIngestion,
  QuestEventIngestionSchema,
} from './schemas/quest-event-ingestion.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';
import {
  QuestSourceConfigFence,
  QuestSourceConfigFenceSchema,
} from './schemas/quest-source-config-fence.schema';
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from 'src/legal-documents/schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from 'src/legal-documents/schemas/terms-decision.schema';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';

import { QuestOutboxDataModule } from './quest-outbox-data.module';

@Module({
  imports: [
    // QuestOutboxConsumerService injects NotificationService @Optional() for the
    // quest.points_earned email. Optional means a missing import fails SILENTLY
    // (no emails, no error), so notification.module.spec asserts it is here.
    NotificationModule,
    DataAccessModule,
    RevenueCatConfigurationModule,
    AnalyticsModule,
    // #3093: QuestConversionLifecycleService injects OpsAlertService
    // @Optional() to alert when the merchant-order fence parks an approval.
    // Optional means a missing import fails SILENTLY, so
    // quest-task-engine.module.spec asserts it is here.
    OpsAlertModule,
    // #1953: AccountRegistrationService holds a declared market to the markets
    // operators have actually opened, and that allowlist is recorded state now
    // rather than the LAUNCHED_MARKETS environment variable. Required, not
    // @Optional() — a placement made without it would be silently wrong and
    // permanent.
    MarketAvailabilityModule,
    QuestOutboxDataModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: TermsAcceptance.name, schema: TermsAcceptanceSchema },
      { name: TermsDecision.name, schema: TermsDecisionSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: Point.name, schema: PointSchema },
      // Read-only here, for the referral window stamp (#2598), injected only
      // by MongoQuestReferralProgrammeAdapter (#6403 Part 9d). Registered off
      // the raw model rather than by importing PointModule, which already
      // imports THIS module — the dependency would be a cycle.
      { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
      { name: Quest.name, schema: QuestSchema },
      // Read-only here (#2839, #2872): the customer progress read names a task's
      // shop after its linked Brand. QuestTaskProgressService injects it
      // @Optional(); quest-task-engine.brand-model.module.spec asserts it.
      { name: Brand.name, schema: BrandSchema },
      // Read-only here (#2819 C2): QuestTaskProgressService asks it how a
      // friend's inviter was established before paying their referral. It is
      // @Optional() there, so a missing entry would silently pay inviter-word
      // credits again; quest-task-engine.referral-claim.module.spec asserts
      // it is here.
      { name: ReferralClaim.name, schema: ReferralClaimSchema },
      { name: Conversion.name, schema: ConversionSchema },
      // Read-only here (#3106): QuestReconciliationService reads the live
      // global Max cap when it locks an order whose saved cap is Off.
      { name: FeeRate.name, schema: FeeRateSchema },
      {
        name: QuestAccountTransition.name,
        schema: QuestAccountTransitionSchema,
      },
      {
        name: QuestConversionTransition.name,
        schema: QuestConversionTransitionSchema,
      },
      {
        name: QuestConversionQuarantine.name,
        schema: QuestConversionQuarantineSchema,
      },
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
      { name: QuestEventIngestion.name, schema: QuestEventIngestionSchema },
      { name: QuestTaskProgress.name, schema: QuestTaskProgressSchema },
      { name: QuestContribution.name, schema: QuestContributionSchema },
      { name: QuestConversionState.name, schema: QuestConversionStateSchema },
      {
        name: QuestSourceConfigFence.name,
        schema: QuestSourceConfigFenceSchema,
      },
    ]),
  ],
  controllers: [QuestTaskProgressController],
  providers: [
    ...createStorePortProvider(
      QuestTaskTransactionPort,
      MongoQuestTaskTransactionAdapter,
      (pool) => new PostgresQuestTaskTransactionAdapter(pool),
    ),
    QuestTaskTransactionService,
    FirebaseAuthGuard,
    ...createStorePortProvider(
      QuestConfigFencePort,
      MongoQuestConfigFenceAdapter,
      (pool) => new PostgresQuestConfigFenceAdapter(pool),
    ),
    QUEST_CONFIG_TRANSACTION_PORT_PROVIDER,
    QuestRevisionFenceService,
    ...createStorePortProvider(
      AccountRegistrationPort,
      MongoAccountRegistrationAdapter,
      (pool) => new PostgresAccountRegistrationAdapter(pool),
    ),
    // #8973: AccountRegistrationService and QuestConversionLifecycleService
    // inject TransactionPort @Optional() for source-fact transactions (both
    // Mongo and Postgres). Without this provider, Nest injects undefined and
    // every conversion ingest and registration fails with 503.
    TRANSACTION_PORT_PROVIDER,
    AccountRegistrationService,
    CONVERSION_LIFECYCLE_PORT_PROVIDER,
    QuestConversionLifecycleService,
    QuestEngineFailureInjectionHook,
    DefaultQuestFxRateProvider,
    {
      provide: QUEST_FX_RATE_PROVIDER,
      useExisting: DefaultQuestFxRateProvider,
    },
    QUEST_TASK_AWARDS_PORT_PROVIDER,
    QuestTaskProgressService,
    QUEST_REFERRAL_EARNINGS_PORT_PROVIDER,
    QuestReferralEarningsService,
    QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER,
    ...createStorePortProvider(
      QuestOutboxDrainPort,
      MongoQuestOutboxDrainAdapter,
      (pool) => new PostgresQuestOutboxDrainAdapter(pool),
    ),
    QUEST_OUTBOX_DRAIN_TRANSACTION_PORT_PROVIDER,
    QuestOutboxConsumerService,
    QUEST_RECONCILIATION_PORT_PROVIDER,
    QuestReconciliationService,
    QuestTaskStateInspectorService,
    {
      provide: QUEST_TASK_STATE_INSPECTOR,
      useExisting: QuestTaskStateInspectorService,
    },
    {
      // Tell the referrer their friend signed up. Composed here rather than
      // imported inside AccountRegistrationService, so that service keeps no
      // dependency on the notification module — the same seam the referral
      // BONUS hook uses.
      //
      // #3101 — the message promises a cash share only for a friend stamped
      // eligible while payouts are not on hold. The hold is read from the
      // programme singleton through the same fallback chain the payout engine
      // uses, so the message and the payout agree on it.
      provide: REFERRAL_FRIEND_JOINED_NOTIFY,
      useFactory: (
        notifications: NotificationService,
        programme: QuestReferralProgrammePort,
      ) =>
        buildReferralFriendJoinedNotifyHook(notifications, {
          bonusPaused: async () =>
            resolveInviterRewardSettings(
              (await programme.readProgramme()) as never,
            ).referral_bonus_paused,
        }),
      inject: [NotificationService, QuestReferralProgrammePort],
    },
    {
      // The window a newly referred friend is stamped with (#2598). Reads the
      // programme singleton (through QuestReferralProgrammePort, #6403 Part
      // 9d) and resolves through the shared fallback chain, so an absent or
      // half-filled record yields the shipped 90.
      provide: REFERRAL_WINDOW_DAYS_PROVIDER,
      useFactory: (programme: QuestReferralProgrammePort) => async () =>
        resolveInviterRewardSettings((await programme.readProgramme()) as never)
          .friend_purchase_window_days,
      inject: [QuestReferralProgrammePort],
    },
    {
      // #3101 — the admin Referral bonus switch, saved on every new account at
      // registration. Same singleton and fallback chain as the window above:
      // an absent record or field resolves to off.
      provide: REFERRAL_BONUS_SWITCH_PROVIDER,
      useFactory: (programme: QuestReferralProgrammePort) => async () =>
        resolveInviterRewardSettings((await programme.readProgramme()) as never)
          .referral_bonus_enabled,
      inject: [QuestReferralProgrammePort],
    },
    {
      // #2586 — when REFERRAL_V2_ENABLED was first seen on. Drawn by
      // ReferralProgrammeService at boot and nightly; read here so the award
      // path can keep friends who joined earlier on the old rules. A read
      // failure throws inside the outbox transaction, which retries the row.
      provide: REFERRAL_V2_START_LINE_PROVIDER,
      useFactory: (programme: QuestReferralProgrammePort) => async () =>
        readStoredDate(
          (
            (await programme.readProgramme()) as {
              referral_v2_started_at?: unknown;
            } | null
          )?.referral_v2_started_at,
        ),
      inject: [QuestReferralProgrammePort],
    },
    {
      provide: REFERRAL_SIGNUP_ATTACHED_ANALYTICS,
      useFactory: (analytics: AnalyticsService) =>
        buildReferralSignupAttachedHook(analytics),
      inject: [AnalyticsService],
    },
  ],
  exports: [
    QuestTaskTransactionService,
    QuestRevisionFenceService,
    AccountRegistrationService,
    QuestConversionLifecycleService,
    QuestTaskProgressService,
    QuestReferralEarningsService,
    QuestOutboxConsumerService,
    QuestReconciliationService,
    QuestTaskStateInspectorService,
    QUEST_TASK_STATE_INSPECTOR,
  ],
})
export class QuestTaskEngineModule {}
