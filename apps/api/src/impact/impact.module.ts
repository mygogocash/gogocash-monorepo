import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { InvolveModule } from 'src/involve/involve.module';
import { ImpactController } from './impact.controller';
import { ImpactAffiliateProvider } from './impact.provider';
import { ImpactService } from './impact.service';

/**
 * Impact.com affiliate network module.
 *
 * Exports {@link ImpactAffiliateProvider} adapter with Offer model injection for
 * tracking link minting and offer lookup.
 *
 * #3111: also exports ImpactService (the Partner API order read the nightly
 * re-read uses) and registers the Deeplink model for the mint receipt.
 *
 * Caller: apps/api/src/affiliate/affiliate.module.ts imports ImpactModule and
 * registers ImpactAffiliateProvider in the AFFILIATE_PROVIDERS factory.
 *
 * #3111 slice 2: also declares ImpactController, the order notice route (GET/POST /impact/postback).
 */
@Module({
  imports: [
    // #3111 slice 2: ConversionIngestService for the notice route, as
    // AccesstradeModule imports it. InvolveModule imports no affiliate module,
    // so this adds no cycle.
    InvolveModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
    ]),
  ],
  controllers: [ImpactController],
  providers: [ImpactAffiliateProvider, ImpactService, RateLimitGuard],
  exports: [ImpactAffiliateProvider, ImpactService],
})
export class ImpactModule {}
