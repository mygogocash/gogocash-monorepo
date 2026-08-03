import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';

import { AffiliateTrackingService } from './affiliate-tracking.service';
import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';

export const AFFILIATE_TRACKING_RATE_LIMIT = {
  key: 'affiliate:tracking-link',
  windowMs: 60_000,
  max: 20,
  authenticatedPrincipal: { maxPerClient: 100 },
} as const;

@ApiTags('Affiliate')
@Controller('affiliate')
@TermsAccess('current_required')
export class AffiliateController {
  constructor(private readonly tracking: AffiliateTrackingService) {}

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(AFFILIATE_TRACKING_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('tracking-link')
  mintTrackingLink(
    @Body() dto: CreateTrackingLinkDto,
    @Req() req: Request,
  ): Promise<{ deeplink: string }> {
    const user = req['user'] as { sub?: string } | undefined;
    return this.tracking.mintForUser(dto, user?.sub as string);
  }
}
