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

import { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { isProductOnInCountry } from 'src/product-access/country-switch';
import { ProductAccessService } from 'src/product-access/product-access.service';

import { isCompareEnabled } from './compare-enabled';
import { CompareService } from './compare.service';
import { CompareRankDto } from './dto/compare-rank.dto';

@ApiTags('compare')
@Controller('compare')
export class CompareController {
  constructor(
    private readonly compareService: CompareService,
    private readonly productAccess: ProductAccessService,
    private readonly appChrome: AppChromeService,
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
      throw compareNotFound();
    }
    const userId = req.user?.sub ?? req.user?.userId;
    const allowed = await this.productAccess.canUse(
      'compare',
      typeof userId === 'string' ? userId : null,
      { allowGuestWhenEveryone: true },
    );
    if (!allowed) {
      throw compareNotFound();
    }
    // #4921: the per-country switch must be on too. A signed-in member is
    // judged by their stored country; a visitor (let in only under Everyone)
    // by the country on the request. Thailand when none.
    const memberId =
      typeof userId === 'string' && userId.trim() ? userId : null;
    const country = memberId
      ? await this.productAccess.memberCountry(memberId)
      : body.country;
    if (!(await isProductOnInCountry(this.appChrome, 'compare', country))) {
      throw compareNotFound();
    }
    return this.compareService.rank({
      items: body.items,
      country: body.country,
      authenticated: typeof userId === 'string' && userId.length > 0,
    });
  }
}

/** One answer for every refusal, so a caller cannot tell why it was refused. */
function compareNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'COMPARE_DISABLED',
    message: 'Not found',
  });
}
