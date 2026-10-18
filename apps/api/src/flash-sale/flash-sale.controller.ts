import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FlashSaleCurrentResponse } from '@gogocash/contracts';

import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { FlashSaleService } from './flash-sale.service';
import { FlashSaleCurrentQueryDto } from './dto/flash-sale-current-query.dto';

/**
 * PUBLIC Flash Sale read. Deliberately unguarded: the v2 Home bar and the
 * `/flash-sale` page render for guests too. What it exposes is admin-curated
 * marketing plus the live catalogue values of the picked coupons and brands;
 * it never carries a tracking link, destination or voucher code, and nothing
 * is readable earlier than 12 hours before a campaign starts.
 */
@ApiTags('Flash Sale')
@Controller('flash-sale')
export class FlashSaleController {
  constructor(private readonly service: FlashSaleService) {}

  @Get('current')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  // `serverNow` anchors the app's countdown; a cached copy would skew it.
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'The Flash Sale for a market: none, upcoming (within 12 h, no items) or live (re-checked items).',
  })
  @ApiOkResponse({
    schema: {
      example: {
        status: 'live',
        serverNow: '2026-10-01T12:00:00.000Z',
        campaign: {
          id: '65a000000000000000000001',
          title: '11.11 Flash Sale',
          subtitle: 'Top deals, 3 hours only',
          startsAt: '2026-10-01T11:00:00.000Z',
          endsAt: '2026-10-01T14:00:00.000Z',
          items: [
            {
              kind: 'coupon',
              id: '64c000000000000000000001',
              brandId: '64b000000000000000000001',
              brandName: 'Shopee',
              logoUrl: 'https://media.gogocash.co/offers/shopee.webp',
              imageUrl: null,
              title: '฿50 off orders over ฿500',
              value: { type: 'cash', amountMinor: 5000, currency: 'THB' },
            },
          ],
        },
      },
    },
  })
  current(
    @Query() query: FlashSaleCurrentQueryDto,
  ): Promise<FlashSaleCurrentResponse> {
    return this.service.getCurrent(query.country);
  }
}
