import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { ProductAccessService } from './product-access.service';

@ApiTags('product-access')
@Controller('product-access')
export class ProductAccessMeController {
  constructor(private readonly productAccess: ProductAccessService) {}

  /**
   * Who-can-use overlay for Spend/Compare. Public + optional JWT so guests
   * learn whether Compare everyone-mode is on without listing grants.
   * GET /app-chrome stays unguarded for the bottom bar and does not carry this.
   */
  @Get('me')
  @UseGuards(OptionalFirebaseAuthGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  me(@Req() req: { user?: { sub?: string; userId?: string } }) {
    const userId = req.user?.sub ?? req.user?.userId ?? null;
    return this.productAccess.me(userId);
  }
}
