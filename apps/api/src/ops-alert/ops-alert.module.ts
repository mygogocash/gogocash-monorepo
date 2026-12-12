import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { POSTHOG_PERSON_DELETION_PORT_PROVIDER } from 'src/analytics/posthog-person-deletion.mongo.adapter';
import {
  PosthogPersonDeletion,
  PosthogPersonDeletionSchema,
} from 'src/analytics/schemas/posthog-person-deletion.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { EmailModule } from 'src/email/email.module';
import { NotificationSkipCounterModule } from 'src/notification/notification-skip-counter.module';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { OfferPendingReviewAlertService } from './offer-pending-review-alert.service';
import { WithdrawSlaReminderCron } from './withdraw-sla-reminder.cron';
import { WithdrawSlaReminderService } from './withdraw-sla-reminder.service';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { OnHoldConversionDigestCron } from './on-hold-conversion-digest.cron';
import { OnHoldConversionDigestService } from './on-hold-conversion-digest.service';
import { ReferralBonusPendingDigestCron } from './referral-bonus-pending-digest.cron';
import { ReferralBonusPendingDigestService } from './referral-bonus-pending-digest.service';
import {
  FAILED_TAPS_READER,
  TrackingTapsFailedTapsReader,
} from './failed-taps.reader';
import { OpsDailyReportCron } from './ops-daily-report.cron';
import { OpsDailyReportService } from './ops-daily-report.service';
import { ReferralDebtReportService } from './referral-debt-report.service';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';
import { OpsAlertService } from './ops-alert.service';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from './schemas/ops-alert-delivery.schema';
import {
  SchedulerHeartbeat,
  SchedulerHeartbeatSchema,
} from './schemas/scheduler-heartbeat.schema';
import { ALERT_DIGESTS_PORT_PROVIDER } from './alert-digests.mongo.adapter';
import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { AlertLedgerPort } from './alert-ledger.port';
import { PostgresAlertLedgerAdapter } from './alert-ledger.postgres.adapter';
import { ALERT_SWEEPS_PORT_PROVIDER } from './alert-sweeps.mongo.adapter';
import { DAILY_REPORT_PORT_PROVIDER } from './daily-report.mongo.adapter';
import { MongoPartnerOrderNoticeAdapter } from './partner-order-notice.mongo.adapter';
import { PartnerOrderNoticePort } from './partner-order-notice.port';
import { PostgresPartnerOrderNoticeAdapter } from './partner-order-notice.postgres.adapter';
import { REFERRAL_DIGESTS_PORT_PROVIDER } from './referral-digests.mongo.adapter';
import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import { SchedulerHealthPort } from './scheduler-health.port';
import { PostgresSchedulerHealthAdapter } from './scheduler-health.postgres.adapter';
import { MongoShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.mongo.adapter';
import { ShopOrdersWatchRunsPort } from './shop-orders-watch-runs.port';
import { PostgresShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.postgres.adapter';
import { TAP_REPORTS_PORT_PROVIDER } from './tap-reports.mongo.adapter';
import { MongoUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.mongo.adapter';
import { UntaggedOrderAlertSettingsPort } from './untagged-order-alert-settings.port';
import { PostgresUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.postgres.adapter';
import { ScheduledFlowHealthService } from './scheduled-flow-health.service';
import {
  ScheduledFlowHealth,
  ScheduledFlowHealthSchema,
} from './schemas/scheduled-flow-health.schema';
import { DatabaseStatusCron } from './database-status.cron';
import {
  DATABASE_STATUS_READER,
  PostgresDatabaseStatusReader,
} from './database-status.reader';
import { DatabaseStatusService } from './database-status.service';
import { ExternalHeartbeatService } from './external-heartbeat.service';
import { PostgresAlertDeliveryService } from './postgres-alert-delivery.service';
import { SchedulerHealthyDigestCron } from './scheduler-healthy-digest.cron';
import { SchedulerHealthyDigestService } from './scheduler-healthy-digest.service';
import { SchedulerHeartbeatWatchdogCron } from './scheduler-heartbeat-watchdog.cron';
import { SchedulerHeartbeatWatchdogService } from './scheduler-heartbeat-watchdog.service';
import { SchedulerHeartbeatWriter } from './scheduler-heartbeat.writer';
import {
  SchedulerLock,
  SchedulerLockSchema,
} from 'src/common/scheduler-lock/scheduler-lock.schema';
import { SCHEDULER_LOCK_PORT_PROVIDER } from 'src/common/scheduler-lock/scheduler-lock.mongo.adapter';
import { SchedulerLockService } from 'src/common/scheduler-lock/scheduler-lock.service';
import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';
import { StuckMintReservationCron } from './stuck-mint-reservation.cron';
import { InvolveNoticeSilenceCron } from './involve-notice-silence.cron';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';
import { OverdueConfirmationCron } from './overdue-confirmation.cron';
import { OverdueConfirmationService } from './overdue-confirmation.service';
import { PartnerOrderNoticeService } from './partner-order-notice.service';
import { UntaggedOrdersWeeklyCron } from './untagged-orders-weekly.cron';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';
import { UntaggedOrderAlertSettingsService } from './untagged-order-alert-settings.service';
import {
  UntaggedOrderAlertSettings,
  UntaggedOrderAlertSettingsSchema,
} from './schemas/untagged-order-alert-settings.schema';
import { TapsVsConversionsWeeklyCron } from './taps-vs-conversions-weekly.cron';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';
import { ShopOrdersWatchCron } from './shop-orders-watch.cron';
import { ShopOrdersWatchService } from './shop-orders-watch.service';
import { ShopOrdersWatchRunsService } from './shop-orders-watch-runs.service';
import {
  PartnerOrderNotice,
  PartnerOrderNoticeSchema,
} from './schemas/partner-order-notice.schema';
import {
  ShopOrdersWatchRun,
  ShopOrdersWatchRunSchema,
} from './schemas/shop-orders-watch-run.schema';

/**
 * Internal operations alerts (email to the ops mailbox).
 *
 * Note what this module does NOT import: no `User` model and no
 * `NotificationPreference` model. An ops alert therefore cannot look up a member
 * or consult anyone's opt-out row — the wiring itself makes misuse impossible
 * rather than relying on a code review to catch it.
 *
 * Reuses the single Resend transport via EmailModule; there is no second mailer
 * and no second API key.
 */
@Module({
  imports: [
    EmailModule,
    DataAccessModule,
    // #5813: counts the alerts `OpsAlertService` skips (no ops mailbox, a
    // repeat). `@Optional()` in the service, so this import is load-bearing
    // and its spec asserts it. It registers only the counter's own model, so
    // this module still resolves no member model.
    NotificationSkipCounterModule,
    // Required explicitly: `ConfigModule.forRoot` in app.module.ts is NOT
    // registered with `isGlobal: true`, and EmailModule imports ConfigModule
    // without re-exporting it. Omitting this resolves fine in unit tests that
    // stub ConfigService but fails Nest bootstrap with
    // UnknownDependenciesException on OpsAlertService — i.e. a failed Railway
    // health check, not a local error.
    ConfigModule,
    MongooseModule.forFeature([
      { name: OpsAlertDelivery.name, schema: OpsAlertDeliverySchema },
      // Legacy-cron owner liveness: the worker beats, every service watches.
      { name: SchedulerHeartbeat.name, schema: SchedulerHeartbeatSchema },
      // The job lock (#6357): inert unless SCHEDULER_LOCK_ENABLED=1.
      { name: SchedulerLock.name, schema: SchedulerLockSchema },
      // Per-flow outcomes: whether the WORK happened, which the heartbeat
      // above cannot answer.
      {
        name: ScheduledFlowHealth.name,
        schema: ScheduledFlowHealthSchema,
      },
      // Read-mostly: the sweep reads pending_review offers and stamps
      // ops_alerted_at. Re-registering a model name in a feature module is the
      // established pattern here (Withdraw is registered in both WithdrawModule
      // and TasksModule).
      { name: Offer.name, schema: OfferSchema },
      // Reservations have no registered Mongoose model of their own — the sweep
      // reaches the native collection via `deeplinkModel.db.collection(...)`,
      // the same route `InvolveService.mintReservationCollection()` uses.
      { name: Deeplink.name, schema: DeeplinkSchema },
      // Read-only: who holds which admin role, resolved live per alert.
      { name: UserAdmin.name, schema: UserAdminSchema },
      // Read-only for the daily on-hold digest and the untagged-order counts
      // (#3130): they list or count conversions and never write one.
      // Registering the schema here rather than importing WithdrawModule
      // keeps this module's surface to schemas.
      { name: Conversion.name, schema: ConversionSchema },
      // The fee singleton: the referral money line values a friend's cashback
      // with the payment engine's own formula, which needs the fee and cap.
      { name: FeeRate.name, schema: FeeRateSchema },
      // Read-only for the bank-transfer SLA reminder. Companions stay on the
      // same collection; the sweep never writes a withdraw row.
      { name: Withdraw.name, schema: WithdrawSchema },
      // #3133 C1 — the append-only partner order-notice log. Its indexes are
      // migration-owned (`migrate:partner-order-notice-indexes`).
      { name: PartnerOrderNotice.name, schema: PartnerOrderNoticeSchema },
      // #3133 F2: one saved record per shop orders watch day. Its only index
      // is `_id` (`autoIndex` is off), so there is no migration.
      { name: ShopOrdersWatchRun.name, schema: ShopOrdersWatchRunSchema },
      // #6645: the privacy-deletion queue, read in counts for the daily
      // report. Registered here, with its port below, rather than importing
      // AnalyticsModule: that brings PdpaModule and its member models in, and
      // this module must not be able to resolve a User.
      {
        name: PosthogPersonDeletion.name,
        schema: PosthogPersonDeletionSchema,
      },
      // #4955 — admin-editable untagged alert level / on-off (env fallback).
      {
        name: UntaggedOrderAlertSettings.name,
        schema: UntaggedOrderAlertSettingsSchema,
      },
    ]),
  ],
  providers: [
    OpsAlertService,
    OpsAlertRecipientsService,
    // #6431: subscribes to the Postgres monitor (exported by DataAccessModule) and
    // sends each state change through OpsAlertService.
    PostgresAlertDeliveryService,
    // #6431 part B: feeds the storage and scheduler-lock alerts to that monitor
    // every five minutes. The reader is null while the store is Mongo (no pool),
    // so a Mongo boot reads nothing.
    {
      provide: DATABASE_STATUS_READER,
      inject: [{ token: POSTGRES_POOL, optional: true }],
      useFactory: (pool: Pool | null | undefined) =>
        pool ? new PostgresDatabaseStatusReader(pool) : null,
    },
    DatabaseStatusService,
    DatabaseStatusCron,
    OfferPendingReviewAlertService,
    StuckMintReservationAlertService,
    StuckMintReservationCron,
    OnHoldConversionDigestService,
    ReferralDebtReportService,
    OnHoldConversionDigestCron,
    // #3484 S2b: the daily digest of referral bonuses waiting more than 45 days.
    ReferralBonusPendingDigestService,
    ReferralBonusPendingDigestCron,
    // #2878 daily 06:00 report. Read-only: claims and tap records are reached
    // through the Offer model's connection by collection name (the claims
    // through `DAILY_REPORT_PORT_PROVIDER` below), so no new model is
    // registered here and TrackingTapModule is not imported.
    { provide: FAILED_TAPS_READER, useClass: TrackingTapsFailedTapsReader },
    // #6645: read only. The adapter is stateless, so a second registration of
    // it here beside AnalyticsModule's own is harmless. This module binds the
    // MongoDB adapter itself: when the port gets a Postgres adapter, switch
    // this provider and the model above together with the analytics module.
    POSTHOG_PERSON_DELETION_PORT_PROVIDER,
    OpsDailyReportService,
    OpsDailyReportCron,
    WithdrawSlaReminderService,
    WithdrawSlaReminderCron,
    ...createStorePortProvider(
      SchedulerHealthPort,
      MongoSchedulerHealthAdapter,
      (pool) => new PostgresSchedulerHealthAdapter(pool),
    ),
    ...createStorePortProvider(
      AlertLedgerPort,
      MongoAlertLedgerAdapter,
      (pool) => new PostgresAlertLedgerAdapter(pool),
    ),
    ...createStorePortProvider(
      PartnerOrderNoticePort,
      MongoPartnerOrderNoticeAdapter,
      (pool) => new PostgresPartnerOrderNoticeAdapter(pool),
    ),
    ...createStorePortProvider(
      UntaggedOrderAlertSettingsPort,
      MongoUntaggedOrderAlertSettingsAdapter,
      (pool) => new PostgresUntaggedOrderAlertSettingsAdapter(pool),
    ),
    ...createStorePortProvider(
      ShopOrdersWatchRunsPort,
      MongoShopOrdersWatchRunsAdapter,
      (pool) => new PostgresShopOrdersWatchRunsAdapter(pool),
    ),
    // #6401 Part 6: the tracking-tap reads of the daily report, the weekly
    // report and the shop-orders watch. The adapter takes the Offer and
    // Conversion models registered above.
    TAP_REPORTS_PORT_PROVIDER,
    // #6401 Part 7: the pending-offer and stuck-reservation sweeps and the
    // untagged-order report. The adapter takes the Offer, Deeplink and
    // Conversion models registered above.
    ALERT_SWEEPS_PORT_PROVIDER,
    // #6401 Part 8: the claim, offer and conversion reads of the daily report.
    // The adapter takes the Offer model registered above and reaches the
    // claims and the conversions by collection name through its connection.
    DAILY_REPORT_PORT_PROVIDER,
    // #6401 Part 9: the digest reads (on-hold, overdue confirmation, payment
    // overdue, the withdrawal SLA reminder) and the admins an ops alert is
    // addressed to. The adapter takes the Conversion, Offer, Withdraw and
    // UserAdmin models registered above.
    ALERT_DIGESTS_PORT_PROVIDER,
    // #6401 Part 11: the referral bonus pending digest's stale bonuses and
    // friend orders, and the referral debt report's marked purchases, fee
    // singleton and offer caps. The adapter takes the Conversion, FeeRate and
    // Offer models registered above.
    REFERRAL_DIGESTS_PORT_PROVIDER,
    SchedulerHeartbeatWriter,
    // Registered ONLY here: this module is not global, so its shutdown hook
    // runs and releases the lock before the global Mongoose module closes.
    SCHEDULER_LOCK_PORT_PROVIDER,
    SchedulerLockService,
    SchedulerHeartbeatWatchdogService,
    SchedulerHeartbeatWatchdogCron,
    SchedulerHealthyDigestService,
    SchedulerHealthyDigestCron,
    ExternalHeartbeatService,
    ScheduledFlowHealthService,
    // #3133 — notice log and save-failure alert, the 24-hour Involve silence
    // check, and the daily list of orders past their confirmation time.
    PartnerOrderNoticeService,
    InvolveNoticeSilenceService,
    InvolveNoticeSilenceCron,
    OverdueConfirmationService,
    OverdueConfirmationCron,
    // #3130 slice C: untagged orders per shop per Bangkok ISO week. The
    // service also backs the admin page, so it is exported below.
    UntaggedOrderAlertSettingsService,
    UntaggedOrdersWeeklyService,
    UntaggedOrdersWeeklyCron,
    // #3096: last week's recorded taps vs tracked conversions. Taps are read
    // by collection name through the Offer model's connection, like the
    // daily report, so TrackingTapModule is not imported.
    TapsVsConversionsWeeklyService,
    TapsVsConversionsWeeklyCron,
    // #3133 F2: the daily shop orders watch. Read-only; taps are read by
    // collection name like the reports above.
    ShopOrdersWatchService,
    ShopOrdersWatchCron,
    // #3133 F2: saves each run and reads the saved runs for the admin page.
    ShopOrdersWatchRunsService,
  ],
  exports: [
    OpsAlertService,
    OfferPendingReviewAlertService,
    StuckMintReservationAlertService,
    // Exported so the scheduled jobs that live in other modules can record
    // their own outcomes.
    ScheduledFlowHealthService,
    // #3133 — the Involve postback (InvolveModule) records every notice.
    PartnerOrderNoticeService,
    // #3130 / #4955: Untagged orders weekly + alert settings for admin.
    UntaggedOrdersWeeklyService,
    UntaggedOrderAlertSettingsService,
    // #3133 F2: Conversion management → Shop orders watch reads the saved runs.
    ShopOrdersWatchRunsService,
  ],
})
export class OpsAlertModule {}
