import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { ImpactAffiliateProvider } from './impact.provider';

/**
 * Impact.com affiliate network module.
 *
 * Exports {@link ImpactAffiliateProvider} adapter with Offer model injection for
 * tracking link minting and offer lookup.
 *
 * Caller: apps/api/src/affiliate/affiliate.module.ts imports ImpactModule and
 * registers ImpactAffiliateProvider in the AFFILIATE_PROVIDERS factory.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Offer.name, schema: OfferSchema }]),
  ],
  providers: [ImpactAffiliateProvider],
  exports: [ImpactAffiliateProvider],
})
export class ImpactModule {}
