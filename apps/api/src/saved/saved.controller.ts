import {
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import {
  SavedProductParamsDto,
  SavedProductsQueryDto,
  SavedShopParamsDto,
  SavedShopsQueryDto,
} from './dto/saved.dto';
import { SavedItemsService } from './saved-items.service';

type MemberRequest = { user?: { sub?: string } };

function requireUserId(req: MemberRequest): string {
  const userId = req.user?.sub?.trim();
  if (!userId) {
    throw new UnauthorizedException(
      'Your session has expired. Please sign in again.',
    );
  }
  return userId;
}

/**
 * One budget for every save and unsave, shared across both kinds, per member
 * (with a per-client ceiling for members behind one NAT).
 */
const WRITE_RATE_LIMIT = {
  windowMs: 60_000,
  max: 60,
  key: 'saved:write',
  authenticatedPrincipal: { maxPerClient: 240 },
} as const;

/**
 * Saved shops and saved products (heart on a shop or product card).
 *
 * The member is always `req.user.sub`, never the body or params. Guards run
 * FirebaseAuthGuard → TermsAcceptanceGuard → RateLimitGuard, as on
 * `rewarded-ads.controller.ts`, so the rate-limit budget is per member.
 * Terms access is `current_required`, like the brand favourites on
 * `offer.controller.ts`. PUT saves and DELETE unsaves; both are idempotent,
 * so a double tap cannot flip the heart back the way the brand toggle can.
 */
@ApiTags('saved')
@Controller('saved')
@TermsAccess('current_required')
export class SavedController {
  constructor(private readonly saved: SavedItemsService) {}

  @Get('shops')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    key: 'saved:shops-list',
    authenticatedPrincipal: { maxPerClient: 120 },
  })
  @Header('Cache-Control', 'private, no-store')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async listShops(
    @Req() req: MemberRequest,
    @Query() query: SavedShopsQueryDto,
  ) {
    return this.saved.listShops(requireUserId(req), query);
  }

  @Put('shops/:shopId')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(WRITE_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async saveShop(
    @Req() req: MemberRequest,
    @Param() params: SavedShopParamsDto,
  ) {
    return this.saved.saveShop(requireUserId(req), params.shopId);
  }

  @Delete('shops/:shopId')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(WRITE_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async unsaveShop(
    @Req() req: MemberRequest,
    @Param() params: SavedShopParamsDto,
  ) {
    return this.saved.unsaveShop(requireUserId(req), params.shopId);
  }

  @Get('products')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    key: 'saved:products-list',
    authenticatedPrincipal: { maxPerClient: 120 },
  })
  @Header('Cache-Control', 'private, no-store')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async listProducts(
    @Req() req: MemberRequest,
    @Query() query: SavedProductsQueryDto,
  ) {
    return this.saved.listProducts(requireUserId(req), query);
  }

  @Put('products/:ref')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(WRITE_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async saveProduct(
    @Req() req: MemberRequest,
    @Param() params: SavedProductParamsDto,
  ) {
    return this.saved.saveProduct(requireUserId(req), params.ref);
  }

  @Delete('products/:ref')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(WRITE_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async unsaveProduct(
    @Req() req: MemberRequest,
    @Param() params: SavedProductParamsDto,
  ) {
    return this.saved.unsaveProduct(requireUserId(req), params.ref);
  }
}
