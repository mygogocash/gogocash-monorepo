import {
  Body,
  Controller,
  NotFoundException,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';

import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { ProductAccessGate } from 'src/product-access/product-access-gate';

import { isCompareEnabled } from './compare-enabled';
import { CompareService } from './compare.service';
import { CompareRankDto } from './dto/compare-rank.dto';

@ApiTags('compare')
@Controller('compare')
export class CompareController {
  constructor(
    private readonly compareService: CompareService,
    private readonly productAccess: ProductAccessGate,
  ) {}

  @Post('rank')
  @UseGuards(OptionalFirebaseAuthGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiBody({ type: CompareRankDto })
  async rank(
    @Body() body: CompareRankDto,
    @Req() req: { user?: { sub?: string; userId?: string } },
  ) {
    if (!isCompareEnabled()) {
      throw new NotFoundException({
        code: 'COMPARE_DISABLED',
        message: 'Not found',
      });
    }
    const userId = req.user?.sub ?? req.user?.userId;
    // #4921: who (product access) and where (the country's switch). A
    // signed-in member is judged by their stored market; `country` here
    // counts only for a visitor who is not signed in.
    const admitted = await this.productAccess.admit(
      'compare',
      typeof userId === 'string' ? userId : null,
      { allowGuestWhenEveryone: true, guestCountry: body.country },
    );
    if (!admitted) {
      throw new NotFoundException({
        code: 'COMPARE_DISABLED',
        message: 'Not found',
      });
    }
    return this.compareService.rank({
      items: body.items,
      // #4921 review L2: a member is ranked for the market they were let in
      // for, never for a country the request names (the retired /compare
      // page sent the browse region). A visitor keeps the request country.
      country: admitted.signedIn ? admitted.market : body.country,
      authenticated: typeof userId === 'string' && userId.length > 0,
    });
  }
}
