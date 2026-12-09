import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { InvolveModule } from 'src/involve/involve.module';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { OPTIMISE_PORT_PROVIDER } from './optimise.mongo.adapter';
import { OptimiseService } from './optimise.service';
import { OptimiseController } from './optimise.controller';

@Module({
  imports: [
    DataAccessModule,
    InvolveModule,
    // #3112 S1: the catalogue sync's hide audit trail and its short-list
    // alert. Both are @Optional() in OptimiseService, so a dropped import
    // would fail silently; optimise.module.spec asserts them. The four
    // models are injected by the port adapter, not by the service.
    AdminActivityModule,
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      // #3112 S1: the short-list guard's baseline. Since #6398 Part 7a the
      // catalogue port's adapter injects it (with Offer).
      { name: PartnerFeedBaseline.name, schema: PartnerFeedBaselineSchema },
      // #6398 Part 7c: the catalogue port's adapter injects Brand too.
      // Nothing in Optimise reads it.
      { name: Brand.name, schema: BrandSchema },
      // #4969: Fee Structure's fee for the Manual fee flag.
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  controllers: [OptimiseController],
  providers: [
    OPTIMISE_PORT_PROVIDER,
    // #6398 Part 7a: the catalogue port (the short-list guard's baseline, the
    // hide sweep and the cap-currency guard). The Optimise adapter injects it
    // non-optionally, so a dropped provider fails Nest bootstrap;
    // optimise.catalogue-port.di.spec pins the wiring.
    AFFILIATE_CATALOGUE_PORT_PROVIDER,
    OptimiseService,
    RateLimitGuard,
  ],
  exports: [OptimiseService],
})
export class OptimiseModule {}
