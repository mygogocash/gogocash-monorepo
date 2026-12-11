import { Module } from '@nestjs/common';
import { InvolveService } from './involve.service';
import { INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER } from './involve-catalogue-sync.mongo.adapter';
import { INVOLVE_CLICK_WRITE_PORT_PROVIDER } from './involve-click-write.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { InvolveMintReservationPort } from './involve-mint-reservation.port';
import { PostgresInvolveMintReservationAdapter } from './involve-mint-reservation.postgres.adapter';
import { INVOLVE_READ_PORT_PROVIDER } from './involve-read.mongo.adapter';
import { INVOLVE_STORAGE_INDEX_PORT_PROVIDER } from './involve-storage-index.mongo.adapter';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { InvolveController } from './involve.controller';
import { InvolveTokenPrewarmCron } from './involve-token-prewarm.cron';
import { InvolveTrackingLivenessCron } from './involve-tracking-liveness.cron';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import { INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER } from './involve-tracking-liveness.mongo.adapter';
import { MintLedgerRetentionCron } from './mint-ledger-retention.cron';
import { MintLedgerRetentionService } from './mint-ledger-retention.service';
import {
  InvolveTrackingLivenessRun,
  InvolveTrackingLivenessRunSchema,
} from './schemas/involve-tracking-liveness-run.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { ProgrammeRulesModule } from 'src/programme-rules/programme-rules.module';
import { ConversionIngestService } from './conversion-ingest.service';
import { CONVERSION_INGEST_PORT_PROVIDER } from './conversion-ingest.mongo.adapter';
import { MongoInvolveMintQuotaAdapter } from './involve-mint-quota.mongo.adapter';
import { InvolveMintQuotaPort } from './involve-mint-quota.port';
import { PostgresInvolveMintQuotaAdapter } from './involve-mint-quota.postgres.adapter';
import { MongoMintLedgerRetentionAdapter } from './mint-ledger-retention.mongo.adapter';
import { MintLedgerRetentionPort } from './mint-ledger-retention.port';
import { PostgresMintLedgerRetentionAdapter } from './mint-ledger-retention.postgres.adapter';
import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';
import { RejectionReasonPort } from './rejection-reason.port';
import { PostgresRejectionReasonAdapter } from './rejection-reason.postgres.adapter';
import { PARTNER_REVERSAL_PORT_PROVIDER } from 'src/withdraw/partner-reversal.mongo.adapter';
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
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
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
import { UserDataModule } from 'src/user/user-data.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { RejectionReasonService } from './rejection-reason.service';
import { FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER } from './flagged-programme-hold.mongo.adapter';
import { FlaggedProgrammeHoldService } from './flagged-programme-hold.service';
import { OFFER_CASHBACK_ALLOWED_PORT_PROVIDER } from 'src/offer/offer-cashback-allowed.mongo.adapter';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
} from './schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
} from './schemas/unmapped-rejection-note.schema';

@Module({
  imports: [
    CacheModule.register(),
    CategoryIntegrityModule,
    // ConversionIngestService injects NotificationService @Optional() for the
    // cashback.tracked postback email. Optional means a missing import fails
    // SILENTLY (no emails, no error), so involve.module.spec asserts it is here.
    NotificationModule,
    // Same shape for #3133: ConversionIngestService injects
    // PartnerOrderNoticeService @Optional() to log every Involve, Optimise and
    // AccessTrade order notice and alert on a failed save (the Optimise and
    // AccessTrade controllers use this same instance), and the tracking-hop
    // hidden-shop alert needs OpsAlertService. A missing import fails silently
    // (notices nobody counts, losses nobody hears about), so
    // involve.module.spec asserts this too.
    OpsAlertModule,
    AdminActivityModule,
    AdminScopeModule,
    // #3825 — the unhide go-live gate injects ProgrammeRulesService REQUIRED.
    // Leaf-only imports (see programme-rules.module.ts), so no cycle.
    ProgrammeRulesModule,
    QuestTaskEngineModule,
    QuestProvisionalScoreModule,
    // #2464 — optional SponsorAttributionService observer. Leaf module only:
    // must NOT import SponsorModule here (that closes Involve→Sponsor→Affiliate→
    // Optimise→Involve into a TDZ cycle at load time).
    SponsorAttributionModule,
    // #2873 — tap record for the Involve front doors. Leaf module (Mongoose
    // only), so it cannot join the Sponsor/Affiliate cycle.
    TrackingTapModule,
    // #6465 Part 4: the member check of `getConversion` and
    // `getConversationAllPage` reads through UserReadPort. Leaf module
    // (Mongoose only), so it cannot join a cycle.
    UserDataModule,
    DataAccessModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: User.name, schema: UserSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: BrandTermsVersion.name, schema: BrandTermsVersionSchema },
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
      // #3131 — the team list of unsorted rejection notes and the team's
      // note-to-type mappings, both read by RejectionReasonService.
      {
        name: UnmappedRejectionNote.name,
        schema: UnmappedRejectionNoteSchema,
      },
      {
        name: RejectionReasonNoteMap.name,
        schema: RejectionReasonNoteMapSchema,
      },
      // #3112 S1 — the short-list guard's baseline. Since #6398 Part 7a the
      // catalogue port's adapter injects it (with Offer), so a dropped
      // registration fails boot; involve.module.spec asserts it is registered.
      {
        name: PartnerFeedBaseline.name,
        schema: PartnerFeedBaselineSchema,
      },
      // #6398 Part 7c: the catalogue port's adapter injects Brand too (the
      // backup partner's and the auto-live's brand reads), so a dropped
      // registration fails boot.
      { name: Brand.name, schema: BrandSchema },
      // #3114: ConversionIngestService reads a member's compensations to hold
      // a partner row for an order already compensated. @Optional(), so a
      // dropped registration would stop the hold without any boot error.
      {
        name: WalletAdjustment.name,
        schema: WalletAdjustmentSchema,
      },
    ]),
  ],
  controllers: [InvolveController],
  // AnalyticsService resolves via the @Global AnalyticsModule (app.module);
  // a local provider would spawn a second PostHog client. exports required —
  // admin/gototrack/offer/point/withdraw inject InvolveService.
  providers: [
    InvolveService,
    // #6465 Part 3: the index routines InvolveService runs at boot and before a
    // mint or a manual activation. A dropped provider fails Nest bootstrap
    // (UnknownDependenciesException) because InvolveService injects the port
    // non-optionally; involve-storage-index.module.spec pins the wiring.
    INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
    // #6465 Part 4: the reads that only look. InvolveService injects the port
    // non-optionally, so a dropped provider fails Nest bootstrap;
    // involve-read.module.spec pins the wiring.
    INVOLVE_READ_PORT_PROVIDER,
    // #6465 Part 6: the writes a click makes outside any transaction or lock.
    // InvolveService injects the port non-optionally, so a dropped provider
    // fails Nest bootstrap; involve-click-write.module.spec pins the wiring.
    INVOLVE_CLICK_WRITE_PORT_PROVIDER,
    // #6465 Part 7b: the distributed mint reservation lock. Nothing injects it
    // until Part 8 moves InvolveService onto it;
    // involve-mint-reservation.module.spec pins the wiring.
    ...createStorePortProvider(
      InvolveMintReservationPort,
      MongoInvolveMintReservationAdapter,
      (pool) => new PostgresInvolveMintReservationAdapter(pool),
    ),
    // #6465 Part 9: the catalogue sync's offer and Fee Structure calls. Nothing
    // injects it until Part 10 moves InvolveService onto it;
    // involve-catalogue-sync.module.spec pins the wiring.
    INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
    // #6398 Part 7a: the catalogue port (the short-list guard's baseline, the
    // hide sweep and the cap-currency guard). InvolveService and
    // FlaggedProgrammeHoldService inject it non-optionally, so a dropped
    // provider fails Nest bootstrap; involve.catalogue-port.di.spec and
    // flagged-programme-hold.catalogue-port.di.spec pin the wiring.
    AFFILIATE_CATALOGUE_PORT_PROVIDER,
    // #6398 Part 3: mint quota reads through its port.
    ...createStorePortProvider(
      InvolveMintQuotaPort,
      MongoInvolveMintQuotaAdapter,
      (pool) => new PostgresInvolveMintQuotaAdapter(pool),
    ),
    InvolveMintQuotaService,
    // #6398 Part 4 PR B: offer and run store for tracking liveness. A dropped
    // provider fails Nest bootstrap because the service injects the port
    // non-optionally; involve-tracking-liveness port specs pin the wiring.
    INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
    InvolveTrackingLivenessService,
    InvolveTrackingLivenessCron,
    InvolveTokenPrewarmCron,
    // #3109 (D28): the mint ledger keeps a row by its member's order status.
    // #6398 Part 3: retention reads User, Offer and Conversion in its adapter.
    ...createStorePortProvider(
      MintLedgerRetentionPort,
      MongoMintLedgerRetentionAdapter,
      (pool) => new PostgresMintLedgerRetentionAdapter(pool),
    ),
    MintLedgerRetentionService,
    MintLedgerRetentionCron,
    // #8973: ConversionIngestService injects TransactionPort @Optional() for
    // fenced cashback-lock transactions (lockCashbackUnderFence).
    TRANSACTION_PORT_PROVIDER,
    ConversionIngestService,
    // #6466 Parts 4 and 5: the catalogue, mint-evidence and stored-conversion
    // reads ConversionIngestService makes. A dropped provider fails Nest
    // bootstrap, because the service injects the port non-optionally;
    // conversion-ingest.module.spec pins the wiring.
    CONVERSION_INGEST_PORT_PROVIDER,
    // #6405 Part 34b: the partner reversal line helper's order, marker, fee,
    // offer, member and line calls (the helper runs inside
    // ConversionIngestService's reversal). Nothing injects it until PR C
    // moves the helper onto it; conversion-ingest.module.spec pins the wiring.
    PARTNER_REVERSAL_PORT_PROVIDER,
    // #3131 — injected @Optional() into ConversionIngestService, so
    // involve.module.spec asserts it stays registered here.
    // #6398 Part 3: rejection reason reads and writes through its port.
    ...createStorePortProvider(
      RejectionReasonPort,
      MongoRejectionReasonAdapter,
      (pool) => new PostgresRejectionReasonAdapter(pool),
    ),
    RejectionReasonService,
    // #3118 item 5: injected @Optional() into ConversionIngestService, so
    // involve.module.spec asserts it stays registered here.
    OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
    FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER,
    FlaggedProgrammeHoldService,
    JwtService,
    RateLimitGuard,
  ],
  exports: [
    InvolveService,
    InvolveMintQuotaService,
    InvolveTrackingLivenessService,
    ConversionIngestService,
    // #3131 — the admin rejection-reasons controller (AdminModule) reads it.
    RejectionReasonService,
  ],
})
export class InvolveModule {}
