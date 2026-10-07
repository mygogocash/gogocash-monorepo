import {
  Body,
  Controller,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';

import {
  AffiliateTrackingService,
  MintAttemptOutcome,
} from './affiliate-tracking.service';
import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';
import { readTapClient } from 'src/tracking-tap/tap-client';
import { MaintenanceClickout } from '../common/maintenance.decorators';

export const AFFILIATE_TRACKING_RATE_LIMIT = {
  key: 'affiliate:tracking-link',
  windowMs: 60_000,
  max: 20,
  authenticatedPrincipal: { maxPerClient: 100 },
} as const;

/**
 * #1331 — the poll gets its OWN budget, deliberately not the mint's.
 *
 * One click-out can fire tens of status reads, which would exhaust the 20/min
 * mint bucket (shared by key with the involve controller) and 429 the member
 * mid-redirect. The read is cache-only — no provider call, no write — so a much
 * wider ceiling is safe. Same split rationale as XTRA_CLICK vs CREATE_AFFILIATE.
 */
export const AFFILIATE_TRACKING_STATUS_RATE_LIMIT = {
  key: 'affiliate:tracking-link-status',
  windowMs: 60_000,
  max: 120,
  authenticatedPrincipal: { maxPerClient: 600 },
} as const;

/**
 * How long the mint request itself may block before answering 202 "pending".
 *
 * Comfortably under the client's own request cap (2500ms) so the answer always
 * arrives as a response rather than as a client-side abort, while still letting
 * the common fast paths — a destination-cache hit, or a warm-token mint — return
 * the link on the very first call with no poll at all.
 */
export const MINT_RESPONSE_BUDGET_MS = 1_500;

@ApiTags('Affiliate')
@Controller('affiliate')
@TermsAccess('current_required')
export class AffiliateController {
  constructor(private readonly tracking: AffiliateTrackingService) {}

  /**
   * Mint this member's tracking link, answering within
   * {@link MINT_RESPONSE_BUDGET_MS}.
   *
   * A fast mint (cache hit / warm token) still returns `{ deeplink }` exactly as
   * before. A slow provider now yields `202 { pending: true }` while the mint
   * runs on server-side, and the client polls `tracking-link/status` — instead of
   * the redirect hanging until the client gave up at 2.5s and showed the
   * "Cashback tracking did not activate in time" wall (#1331).
   *
   * `pending` is signalled in the BODY, not just the status code: the app's
   * shared HTTP client discards the status on any 2xx, so a 202 alone would be
   * read as a successful mint with a missing link.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(AFFILIATE_TRACKING_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @MaintenanceClickout()
  @Post('tracking-link')
  async mintTrackingLink(
    @Body() dto: CreateTrackingLinkDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ deeplink: string } | { pending: true }> {
    const user = req['user'] as { sub?: string } | undefined;
    const outcome = await this.tracking.mintForUserWithinBudget(
      dto,
      user?.sub as string,
      MINT_RESPONSE_BUDGET_MS,
      // #3096 — the app build, recorded on the tap row only.
      readTapClient(req),
    );
    return this.respondWithOutcome(res, outcome);
  }

  /**
   * Cache-only read of an in-flight mint: `{ deeplink }` once ready, else
   * `202 { pending: true }`. Observes only — no provider call, no reservation
   * transition, no click record — so it is safe to poll.
   *
   * POST, not GET, because the request carries the same body as the mint (the
   * target URL can be up to 2048 chars, and a destination does not belong in a
   * query string). Identity comes from the verified bearer token, never the
   * body, so a member can only ever read their own link.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(AFFILIATE_TRACKING_STATUS_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @MaintenanceClickout()
  @Post('tracking-link/status')
  async trackingLinkStatus(
    @Body() dto: CreateTrackingLinkDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ deeplink: string } | { pending: true }> {
    const user = req['user'] as { sub?: string } | undefined;
    const outcome = await this.tracking.readMintStatus(
      dto,
      user?.sub as string,
      readTapClient(req),
    );
    return this.respondWithOutcome(res, outcome);
  }

  /**
   * One place that maps an outcome onto the wire. The ready body stays exactly
   * `{ deeplink }` on the route's default status, so existing clients are
   * unaffected; only the pending branch overrides the status to 202.
   */
  private respondWithOutcome(
    res: Response,
    outcome: MintAttemptOutcome,
  ): { deeplink: string } | { pending: true } {
    if (outcome.status === 'pending') {
      res.status(HttpStatus.ACCEPTED);
      return { pending: true };
    }
    return { deeplink: outcome.deeplink };
  }
}
