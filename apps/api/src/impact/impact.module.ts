import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { InvolveModule } from 'src/involve/involve.module';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { ImpactController } from './impact.controller';
import { IMPACT_PORT_PROVIDER } from './impact.mongo.adapter';
import { ImpactPort } from './impact.port';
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
 * #6398 Part 3: the three models are injected by the port adapter, not by the
 * provider. AffiliateModule declares its own ImpactAffiliateProvider, so the
 * module exports ImpactPort for it to resolve.
 *
 * Caller: apps/api/src/affiliate/affiliate.module.ts imports ImpactModule and
 * registers ImpactAffiliateProvider in the AFFILIATE_PROVIDERS factory.
 *
 * #3111 slice 2: also declares ImpactController, the order notice route (GET/POST /impact/postback).
 */
@Module({
  imports: [
    DataAccessModule,
    // #3111 slice 2: ConversionIngestService for the notice route, as
    // AccesstradeModule imports it. InvolveModule imports no affiliate module,
    // so this adds no cycle.
    InvolveModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      // #4969: Fee Structure's fee for the Manual fee flag, injected
      // @Optional() by the port adapter.
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  controllers: [ImpactController],
  providers: [
    IMPACT_PORT_PROVIDER,
    ImpactAffiliateProvider,
    ImpactService,
    RateLimitGuard,
  ],
  exports: [ImpactAffiliateProvider, ImpactService, ImpactPort],
})
export class ImpactModule {}
