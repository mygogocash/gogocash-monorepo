import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity } from '@nestjs/swagger';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { CreditScoresService } from './credit-scores.service';

/**
 * Customer My Rating Score (#959 Option A — loyalty rating).
 * Lazy recompute + persist on read; no separate cron.
 */
@Controller('user')
export class UserRatingController {
  constructor(private readonly creditScoresService: CreditScoresService) {}

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('rating')
  getRating(@Req() req: Request) {
    const user = req['user'] as { sub?: string };
    return this.creditScoresService.getOrRefreshCustomerRating(user?.sub ?? '');
  }
}
