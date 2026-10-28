import { Controller, Get, ParseIntPipe, Query } from '@nestjs/common';

import {
  ShopLinksMemberService,
  type MemberShopLinksResponse,
} from './shop-links-member.service';

/**
 * #2835: a programme's live shop links for the app. Public, like
 * GET /explore/shops: the brand page is public and this returns no member
 * data. Opening a shop goes through POST /affiliate/tracking-link with the
 * returned `shop_url` as the deeplink, which needs sign-in. While
 * SHOP_LINKS_MEMBER_ENABLED is off it answers { shops: [] } and reads nothing.
 */
@Controller('shop-links')
export class ShopLinksMemberController {
  constructor(private readonly shopLinks: ShopLinksMemberService) {}

  @Get()
  list(
    @Query('source') source: string,
    @Query('offer_id', ParseIntPipe) offerId: number,
    @Query('merchant_id', ParseIntPipe) merchantId: number,
  ): Promise<MemberShopLinksResponse> {
    return this.shopLinks.liveShopsFor({
      source,
      offer_id: offerId,
      merchant_id: merchantId,
    });
  }
}
