import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';

import { EmailModule } from 'src/email/email.module';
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
import { ScheduledFlowHealthService } from './scheduled-flow-health.service';
import {
  ScheduledFlowHealth,
  ScheduledFlowHealthSchema,
} from './schemas/scheduled-flow-health.schema';
import { ExternalHeartbeatService } from './external-heartbeat.service';
import { SchedulerHealthyDigestCron } from './scheduler-healthy-digest.cron';
import { SchedulerHealthyDigestService } from './scheduler-healthy-digest.service';
import { SchedulerHeartbeatWatchdogCron } from './scheduler-heartbeat-watchdog.cron';
import { SchedulerHeartbeatWatchdogService } from './scheduler-heartbeat-watchdog.service';
import { SchedulerHeartbeatWriter } from './scheduler-heartbeat.writer';
import { SolanaFlowHeartbeatService } from './solana-flow-heartbeat.service';
import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';
import { StuckMintReservationCron } from './stuck-mint-reservation.cron';
import { UntaggedOrdersWeeklyCron } from './untagged-orders-weekly.cron';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';
import { TapsVsConversionsWeeklyCron } from './taps-vs-conversions-weekly.cron';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';
import { InvolveNoticeSilenceCron } from './involve-notice-silence.cron';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';
import { OverdueConfirmationCron } from './overdue-confirmation.cron';
import { OverdueConfirmationService } from './overdue-confirmation.service';
import { PartnerOrderNoticeService } from './partner-order-notice.service';
import { TestOrderLogService } from './test-order-log.service';
import {
  PartnerOrderNotice,
  PartnerOrderNoticeSchema,
} from './schemas/partner-order-notice.schema';
import {
  TestOrderLog,
  TestOrderLogSchema,
} from './schemas/test-order-log.schema';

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
      // #3133 C1 — append-only Involve (and later other partner) notice log.
      { name: PartnerOrderNotice.name, schema: PartnerOrderNoticeSchema },
      // #3133 B4 — test-order log hook (no admin screen in this slice).
      { name: TestOrderLog.name, schema: TestOrderLogSchema },
    ]),
  ],
  providers: [
    OpsAlertService,
    OpsAlertRecipientsService,
    OfferPendingReviewAlertService,
    StuckMintReservationAlertService,
    StuckMintReservationCron,
    OnHoldConversionDigestService,
    ReferralDebtReportService,
    OnHoldConversionDigestCron,
    // #3130 slice C: untagged orders per shop per Bangkok ISO week. The
    // service also backs the admin page, so it is exported below.
    UntaggedOrdersWeeklyService,
    UntaggedOrdersWeeklyCron,
    // #3096 slice C: last week's recorded taps vs tracked conversions. Same
    // read path as the failed-taps section (collection name, no schema import).
    TapsVsConversionsWeeklyService,
    TapsVsConversionsWeeklyCron,
    // #3133 C1/F3 — notice log, 24h silence, save-failure alert, overdue
    // confirmation digest, test-order log writer.
    PartnerOrderNoticeService,
    InvolveNoticeSilenceService,
    InvolveNoticeSilenceCron,
    OverdueConfirmationService,
    OverdueConfirmationCron,
    TestOrderLogService,
    // #2878 daily 06:00 report. Read-only: claims and tap records are reached
    // through the Offer model's connection by collection name, so no new
    // model is registered here and #2873's schema is not imported.
    { provide: FAILED_TAPS_READER, useClass: TrackingTapsFailedTapsReader },
    OpsDailyReportService,
    OpsDailyReportCron,
    WithdrawSlaReminderService,
    WithdrawSlaReminderCron,
    SchedulerHeartbeatWriter,
    SchedulerHeartbeatWatchdogService,
    SchedulerHeartbeatWatchdogCron,
    SchedulerHealthyDigestService,
    SchedulerHealthyDigestCron,
    ExternalHeartbeatService,
    ScheduledFlowHealthService,
    SolanaFlowHeartbeatService,
  ],
  exports: [
    OpsAlertService,
    OfferPendingReviewAlertService,
    StuckMintReservationAlertService,
    // Exported so the scheduled jobs that live in other modules can record
    // their own outcomes.
    ScheduledFlowHealthService,
    // Contract §9.6: the Solana loops write their heartbeat through it, and
    // the challenge gate and the sender read it.
    SolanaFlowHeartbeatService,
    // #3130: Conversion management → Untagged orders reads the same counts.
    UntaggedOrdersWeeklyService,
    // #3133: Involve postback ingest records every notice; later admin pages
    // and the Monday test-order runner reuse these writers.
    PartnerOrderNoticeService,
    TestOrderLogService,
  ],
})
export class OpsAlertModule {}
