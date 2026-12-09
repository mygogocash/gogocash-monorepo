import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  ShopLink,
  ShopLinkSchema,
} from 'src/admin/shop-links/schemas/shop-link.schema';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

import { ShopLinksMemberController } from './shop-links-member.controller';
import { SHOP_LINKS_MEMBER_PORT_PROVIDER } from './shop-links-member.mongo.adapter';
import { ShopLinksMemberService } from './shop-links-member.service';

@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: ShopLink.name, schema: ShopLinkSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  controllers: [ShopLinksMemberController],
  providers: [SHOP_LINKS_MEMBER_PORT_PROVIDER, ShopLinksMemberService],
})
export class ShopLinksMemberModule {}
