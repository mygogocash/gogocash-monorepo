import { Module, forwardRef } from '@nestjs/common';
import { InvolveModule } from 'src/involve/involve.module';
import { OptimiseModule } from 'src/optimise/optimise.module';
import { OptimiseAffiliateProvider } from 'src/optimise/optimise.provider';
import { AccesstradeModule } from 'src/accesstrade/accesstrade.module';
import { AccesstradeAffiliateProvider } from 'src/accesstrade/accesstrade.provider';
import { ImpactModule } from 'src/impact/impact.module';
import { ImpactAffiliateProvider } from 'src/impact/impact.provider';
import { AFFILIATE_PROVIDERS } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { InvolveAffiliateProvider } from './involve.provider';
import { MongooseModule } from '@nestjs/mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { JwtService } from '@nestjs/jwt';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AffiliateController } from './affiliate.controller';
import { AffiliateTrackingService } from './affiliate-tracking.service';
import { TrackingTapModule } from 'src/tracking-tap/tracking-tap.module';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { BackupPartnerResolver } from './backup-partner';
import { MultiLinkRateRefreshCron } from './multi-link-rate-refresh.cron';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';
import { ProgrammeRulesModule } from 'src/programme-rules/programme-rules.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { CatalogueAutoReturnService } from './catalogue-auto-return.service';
import { CatalogueDailyRunCron } from './catalogue-daily-run.cron';
import { ProgrammeAutoLiveService } from './programme-auto-live.service';
import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import { AffiliateCataloguePort } from './affiliate-catalogue.port';
import { PostgresAffiliateCatalogueAdapter } from './affiliate-catalogue.postgres.adapter';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from './schemas/partner-feed-baseline.schema';

/**
 * The affiliate provider seam.
 *
 * Imports InvolveModule via forwardRef (SponsorModule → Affiliate → Involve →
 * Sponsor cycle for #2464 attribution observer). Exports the registry and
 * AffiliateTrackingService (sponsor /go mint). Catalogue sync still depends
 * on the registry only — never a concrete network adapter.
 *
 * Impact remains a gated skeleton: mint/postback closed until ≥1 Active
 * Impact contract (see ImpactAffiliateProvider / knowledge note).
 */
@Module({
  imports: [
    // forwardRef: SponsorModule → AffiliateModule → InvolveModule → SponsorModule
    // when Involve optionally imports SponsorAttributionService (#2464).
    DataAccessModule,
    forwardRef(() => InvolveModule),
    OptimiseModule,
    AccesstradeModule,
    ImpactModule,
    TrackingTapModule,
    // #3130 slice D: the Involve sync records programme terms changes.
    ProgrammeRulesModule,
    // #3112 S2/S3: the auto-return's audit trail and "returned" email, and the
    // daily run's "awaiting review" alert. Leaf modules, no import cycle.
    AdminActivityModule,
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      // #3111: the Impact mint receipt. Since #6398 Part 3 it is written by
      // ImpactModule's adapter, and nothing in this module injects Deeplink;
      // the registration stays so that Part changes no wiring.
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: User.name, schema: UserSchema },
      // #2880: the backup partner reads the brand's main links.
      { name: Brand.name, schema: BrandSchema },
      // #4969: Fee Structure's fee for the Manual fee flag, read @Optional()
      // by the multi-link rate refresh. The Impact provider reads it through
      // ImpactModule's adapter since #6398 Part 3.
      { name: FeeRate.name, schema: FeeRateSchema },
      // #6398 Part 7b: the catalogue port's adapter injects it beside Offer.
      { name: PartnerFeedBaseline.name, schema: PartnerFeedBaselineSchema },
    ]),
  ],
  controllers: [AffiliateController],
  providers: [
    InvolveAffiliateProvider,
    OptimiseAffiliateProvider,
    AccesstradeAffiliateProvider,
    ImpactAffiliateProvider,
    {
      provide: AFFILIATE_PROVIDERS,
      useFactory: (
        involve: InvolveAffiliateProvider,
        optimise: OptimiseAffiliateProvider,
        accesstrade: AccesstradeAffiliateProvider,
        impact: ImpactAffiliateProvider,
      ) => [involve, optimise, accesstrade, impact],
      inject: [
        InvolveAffiliateProvider,
        OptimiseAffiliateProvider,
        AccesstradeAffiliateProvider,
        ImpactAffiliateProvider,
      ],
    },
    AffiliateProviderRegistry,
    // #6398 Part 7b: the mint target read and the catalogue auto-return.
    ...createStorePortProvider(
      AffiliateCataloguePort,
      MongoAffiliateCatalogueAdapter,
      (pool) => new PostgresAffiliateCatalogueAdapter(pool),
    ),
    AffiliateTrackingService,
    BackupPartnerResolver,
    MultiLinkRateRefreshService,
    MultiLinkRateRefreshCron,
    // #3112 S2 auto-return and S3 daily 05:00 catalogue run.
    CatalogueAutoReturnService,
    CatalogueDailyRunCron,
    // #3884 slice 2: the auto-live step (dry-run or apply behind the switch).
    ProgrammeAutoLiveService,
    JwtService,
    RateLimitGuard,
  ],

  exports: [AffiliateProviderRegistry, AffiliateTrackingService],
})
export class AffiliateModule {}
