import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';

import { CompareService } from './compare.service';

@ApiTags('compare')
@Controller('compare')
@TermsAccess('current_required')
export class CompareController {
  constructor(private readonly compare: CompareService) {}

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('quotes')
  quotes(@Query('q') q?: string, @Query('amount_minor') amountMinor?: string) {
    const n = Number(amountMinor);
    return this.compare.quotes(
      q ?? '',
      Number.isFinite(n) && n > 0 ? Math.round(n) : undefined,
    );
  }
}
