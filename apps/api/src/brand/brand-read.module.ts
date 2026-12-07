import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from '../withdraw/schemas/feeRate.schema';
import { BRAND_READ_PORT_PROVIDER } from './brand-read.mongo.adapter';
import { BrandReadPort } from './brand-read.port';
import { BrandRoute, BrandRouteSchema } from './schemas/brand-route.schema';
import { Brand, BrandSchema } from './schemas/brand.schema';

@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: Brand.name, schema: BrandSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      // #6464 Part 7: the brand detail and the resolver read the routes.
      { name: BrandRoute.name, schema: BrandRouteSchema },
    ]),
  ],
  providers: [BRAND_READ_PORT_PROVIDER],
  exports: [BrandReadPort],
})
export class BrandReadModule {}
