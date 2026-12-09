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
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { ACCESSTRADE_PORT_PROVIDER } from './accesstrade.mongo.adapter';
import { AccesstradeService } from './accesstrade.service';
import { AccesstradeController } from './accesstrade.controller';

@Module({
  imports: [
    DataAccessModule,
    InvolveModule,
    // #4969: the Manual fee flag's activity log. @Optional() in
    // AccesstradeService, so accesstrade.module.spec asserts it. The three
    // models are injected by the port adapter, not by the service.
    AdminActivityModule,
    // #5438: the held-currency alert. @Optional() in AccesstradeService, so
    // accesstrade.module.spec asserts it.
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      // #4969: Fee Structure's fee for the Manual fee flag, injected
      // @Optional() by the port adapter.
      { name: FeeRate.name, schema: FeeRateSchema },
      // #6398 Part 7a: the catalogue port's adapter injects it with Offer.
      // AccessTrade has no short-list guard, so nothing here reads it.
      { name: PartnerFeedBaseline.name, schema: PartnerFeedBaselineSchema },
      // #6398 Part 7c: the catalogue port's adapter injects Brand too.
      // Nothing in AccessTrade reads it.
      { name: Brand.name, schema: BrandSchema },
    ]),
  ],
  controllers: [AccesstradeController],
  providers: [
    ACCESSTRADE_PORT_PROVIDER,
    // #6398 Part 7a: the catalogue port (the hide sweep and the cap-currency
    // guard). The AccessTrade adapter injects it non-optionally, so a dropped
    // provider fails Nest bootstrap; accesstrade.catalogue-port.di.spec pins
    // the wiring.
    AFFILIATE_CATALOGUE_PORT_PROVIDER,
    AccesstradeService,
    RateLimitGuard,
  ],
  exports: [AccesstradeService],
})
export class AccesstradeModule {}
