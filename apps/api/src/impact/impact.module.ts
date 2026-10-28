import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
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
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
    ]),
  ],
  providers: [ImpactAffiliateProvider, ImpactService],
  exports: [ImpactAffiliateProvider, ImpactService],
})
export class ImpactModule {}
