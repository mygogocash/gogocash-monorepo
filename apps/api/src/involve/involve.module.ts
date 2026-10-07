import { Module } from '@nestjs/common';
import { InvolveService } from './involve.service';
import { InvolveReportingService } from './involve-reporting.service';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { InvolveController } from './involve.controller';
import { InvolveTokenPrewarmCron } from './involve-token-prewarm.cron';
import { InvolveTrackingLivenessCron } from './involve-tracking-liveness.cron';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import {
  InvolveTrackingLivenessRun,
  InvolveTrackingLivenessRunSchema,
} from './schemas/involve-tracking-liveness-run.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { ConversionIngestService } from './conversion-ingest.service';
import { CacheModule } from '@nestjs/cache-manager';
import { MongooseModule } from '@nestjs/mongoose';
import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { JwtService } from '@nestjs/jwt';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  AffiliateMintReservation,
  AffiliateMintReservationSchema,
} from './schemas/affiliate-mint-reservation.schema';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { NotificationModule } from 'src/notification/notification.module';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { QuestProvisionalScoreModule } from 'src/quest-provisional-score/quest-provisional-score.module';
import { SponsorAttributionModule } from 'src/sponsor/sponsor-attribution.module';
import { TrackingTapModule } from 'src/tracking-tap/tracking-tap.module';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { RejectionReasonService } from './rejection-reason.service';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
} from './schemas/unmapped-rejection-note.schema';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
} from './schemas/rejection-reason-note-map.schema';

@Module({
  imports: [
    CacheModule.register(),
    CategoryIntegrityModule,
    // ConversionIngestService injects NotificationService @Optional() for the
    // cashback.tracked postback email. Optional means a missing import fails
    // SILENTLY (no emails, no error), so involve.module.spec asserts it is here.
    NotificationModule,
    // Same shape for the #1874 monitoring signal: ConversionIngestService
    // injects OpsAlertService @Optional() to alert when an ATTRIBUTED
    // conversion is quarantined at ingest. A missing import fails silently
    // (stuck money nobody hears about — the exact months-long blind spot the
    // alert exists to end), so involve.module.spec asserts this too.
    OpsAlertModule,
    AdminActivityModule,
    QuestTaskEngineModule,
    QuestProvisionalScoreModule,
    // #2464 — optional SponsorAttributionService observer. Leaf module only:
    // must NOT import SponsorModule here (that closes Involve→Sponsor→Affiliate→
    // Optimise→Involve into a TDZ cycle at load time).
    SponsorAttributionModule,
    // #2873 — tap record for the Involve front doors. Leaf module (Mongoose
    // only), so it cannot join the Sponsor/Affiliate cycle.
    TrackingTapModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: User.name, schema: UserSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: InvolveShop.name, schema: InvolveShopSchema },
      {
        name: AffiliateMintReservation.name,
        schema: AffiliateMintReservationSchema,
      },
      {
        name: InvolveTrackingLivenessRun.name,
        schema: InvolveTrackingLivenessRunSchema,
      },
      // Phase D — conversion ingest resolves aff_sub2 back to the GoGoTrack
      // activation event that minted the click, so ConversionIngestService
      // needs the model available. Only imports the SCHEMA (no runtime deps
      // on GototrackModule), so this cannot introduce a module cycle.
      {
        name: GototrackActivationEvent.name,
        schema: GototrackActivationEventSchema,
      },
      // #3131 — unknown rejection notes + team overrides.
      {
        name: UnmappedRejectionNote.name,
        schema: UnmappedRejectionNoteSchema,
      },
      {
        name: RejectionReasonNoteMap.name,
        schema: RejectionReasonNoteMapSchema,
      },
    ]),
  ],
  controllers: [InvolveController],
  // AnalyticsService resolves via the @Global AnalyticsModule (app.module);
  // a local provider would spawn a second PostHog client. exports required —
  // admin/gototrack/offer/point/withdraw inject InvolveService.
  providers: [
    InvolveService,
    InvolveReportingService,
    InvolveMintQuotaService,
    InvolveTrackingLivenessService,
    InvolveTrackingLivenessCron,
    InvolveTokenPrewarmCron,
    ConversionIngestService,
    RejectionReasonService,
    JwtService,
    RateLimitGuard,
  ],
  exports: [
    InvolveService,
    InvolveMintQuotaService,
    InvolveTrackingLivenessService,
    ConversionIngestService,
    RejectionReasonService,
  ],
})
export class InvolveModule {}
