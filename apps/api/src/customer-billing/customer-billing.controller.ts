import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { CustomerBillingService } from './customer-billing.service';
import { CreateBillingPortalDto } from './dto/create-billing-portal.dto';
import { CreateCheckoutSessionDto } from './dto/create-checkout-session.dto';
import { GoGoPassEnrollmentAttemptDto } from './dto/gogopass-enrollment-attempt.dto';
import { GoGoPassValuePreviewService } from './gogopass-value-preview.service';

@Controller('customer-billing')
@TermsAccess('current_required')
export class CustomerBillingController {
  constructor(
    private readonly customerBillingService: CustomerBillingService,
    private readonly customerEntitlements: CustomerEntitlementService,
    private readonly gogopassValuePreview: GoGoPassValuePreviewService,
  ) {}

  @Post('checkout')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  createCheckoutSession(
    @Req() req: Request,
    @Body() body: CreateCheckoutSessionDto,
  ) {
    return this.customerBillingService.createCheckoutSession(
      getAuthenticatedUserId(req),
      body,
    );
  }

  @Post('portal')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  createBillingPortalSession(
    @Req() req: Request,
    @Body() body: CreateBillingPortalDto,
  ) {
    return this.customerBillingService.createBillingPortalSession(
      getAuthenticatedUserId(req),
      body,
    );
  }

  @Get('subscription')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  getSubscriptionStatus(@Req() req: Request) {
    return this.customerBillingService.getSubscriptionStatus(
      getAuthenticatedUserId(req),
    );
  }

  @Get('gogopass')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    authenticatedPrincipal: { maxPerClient: 300 },
    key: 'gogopass-entitlement-status',
    max: 60,
    windowMs: 60_000,
  })
  getGoGoPassStatus(@Req() req: Request) {
    return this.customerEntitlements.getSubscriptionStatus(
      getAuthenticatedUserId(req),
    );
  }

  /**
   * What GoGoPass would have saved the caller over the trailing 90 days, from
   * their own history: integer satang and points, or `{ preview: null }`.
   * Read-only and cached per member for 24h, so the budget stays small.
   */
  @Get('gogopass/value-preview')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    authenticatedPrincipal: { maxPerClient: 100 },
    key: 'gogopass-value-preview',
    max: 10,
    windowMs: 60_000,
  })
  getGoGoPassValuePreview(@Req() req: Request) {
    return this.gogopassValuePreview.getValuePreview(
      getAuthenticatedUserId(req),
    );
  }

  @Post('gogopass/sync')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    authenticatedPrincipal: { maxPerClient: 100 },
    key: 'gogopass-entitlement-sync',
    max: 10,
    windowMs: 60_000,
  })
  syncGoGoPass(@Req() req: Request) {
    return this.customerEntitlements.sync(getAuthenticatedUserId(req));
  }

  @Post('gogopass/permit')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    authenticatedPrincipal: { maxPerClient: 100 },
    key: 'gogopass-enrollment-permit',
    max: 10,
    windowMs: 60_000,
  })
  reserveGoGoPassEnrollment(
    @Req() req: Request,
    @Body() body: GoGoPassEnrollmentAttemptDto,
  ) {
    return this.customerEntitlements.reserveEnrollment(
      getAuthenticatedUserId(req),
      body.attemptId,
    );
  }

  @Post('gogopass/permit/release')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    authenticatedPrincipal: { maxPerClient: 100 },
    key: 'gogopass-enrollment-permit-release',
    max: 10,
    windowMs: 60_000,
  })
  releaseGoGoPassEnrollment(
    @Req() req: Request,
    @Body() body: GoGoPassEnrollmentAttemptDto,
  ) {
    return this.customerEntitlements.releaseEnrollment(
      getAuthenticatedUserId(req),
      body.attemptId,
    );
  }

  @Post('gogopass/permit/start')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    authenticatedPrincipal: { maxPerClient: 100 },
    key: 'gogopass-enrollment-permit-start',
    max: 10,
    windowMs: 60_000,
  })
  startGoGoPassEnrollmentPurchase(
    @Req() req: Request,
    @Body() body: GoGoPassEnrollmentAttemptDto,
  ) {
    return this.customerEntitlements.startEnrollmentPurchase(
      getAuthenticatedUserId(req),
      body.attemptId,
    );
  }
}

function getAuthenticatedUserId(req: Request): string {
  const user = req.user as { sub?: string; userId?: string } | undefined;
  const userId = user?.sub ?? user?.userId;
  if (!userId) {
    throw new UnauthorizedException('Missing authenticated user');
  }

  return userId;
}
