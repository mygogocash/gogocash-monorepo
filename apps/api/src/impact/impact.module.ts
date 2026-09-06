import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { ImpactAffiliateProvider } from './impact.provider';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  providers: [ImpactAffiliateProvider],
  exports: [ImpactAffiliateProvider],
})
export class ImpactModule {}
