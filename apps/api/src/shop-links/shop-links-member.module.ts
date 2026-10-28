import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  ShopLink,
  ShopLinkSchema,
} from 'src/admin/shop-links/schemas/shop-link.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

import { ShopLinksMemberController } from './shop-links-member.controller';
import { ShopLinksMemberService } from './shop-links-member.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ShopLink.name, schema: ShopLinkSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  controllers: [ShopLinksMemberController],
  providers: [ShopLinksMemberService],
})
export class ShopLinksMemberModule {}
