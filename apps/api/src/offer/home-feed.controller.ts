import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { HomeFeedResponse } from '@gogocash/contracts';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { HomeFeedQueryDto } from './dto/home-feed-query.dto';
import { HomeFeedService } from './home-feed.service';

/**
 * "More from GoGoCash" (plan D9): `GET /offer/home-feed?country=&cursor=&limit=`.
 *
 * Public on purpose, like the other v2 Home reads beside it (`top-brands`,
 * `landing-rails`, `public-coupons`): guests see Home too, and the body is
 * display data only. It is rate-limited per client and its query is the
 * `HomeFeedQueryDto` allowlist. With `HOME_FEED_ENABLED` unset it answers
 * `{ items: [], nextCursor: null, snapshotAt: null }`.
 *
 * ROUTE ORDER: `OfferController` shares the `offer` prefix and declares
 * `@Get(':id')`, which would swallow `/offer/home-feed`. Nest registers routes
 * in module `controllers` order, so `OfferModule` must list this controller
 * before `OfferController` (pinned by `home-feed.controller.spec.ts`).
 */
@ApiTags('Home feed')
@Controller('offer')
export class HomeFeedController {
  constructor(private readonly homeFeed: HomeFeedService) {}

  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiOperation({ summary: 'v2 Home "More from GoGoCash" feed page' })
  @Get('home-feed')
  getHomeFeed(@Query() query: HomeFeedQueryDto): Promise<HomeFeedResponse> {
    return this.homeFeed.getPage(query);
  }
}
