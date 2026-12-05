import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from '../withdraw/schemas/feeRate.schema';
import { BRAND_READ_PORT_PROVIDER } from './brand-read.mongo.adapter';
import { BrandReadPort } from './brand-read.port';
import { Brand, BrandSchema } from './schemas/brand.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Brand.name, schema: BrandSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  providers: [BRAND_READ_PORT_PROVIDER],
  exports: [BrandReadPort],
})
export class BrandReadModule {}
