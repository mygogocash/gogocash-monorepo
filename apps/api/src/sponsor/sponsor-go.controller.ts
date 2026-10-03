import {
  Controller,
  Get,
  Param,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AFFILIATE_TRACKING_RATE_LIMIT } from 'src/affiliate/affiliate.controller';
import { readTapClient } from 'src/tracking-tap/tap-client';

import { SponsorGoService } from './sponsor-go.service';

/**
 * Public short-link hop for sponsored missions (#2464).
 *
 * Guest HTML (browser nav): 302 → customer app `/go/{code}` (Week A pending
 * intent; no AttributionEvent). Guest JSON: 401 `{ login_required, code }`.
 * Authed JSON (Accept application/json): 200 `{ location, click_id }`.
 * Authed HTML: 302 merchant URL after click + mint.
 *
 * Callers: Nest via SponsorModule. API: GET /go/:code.
 */
@ApiTags('Sponsor Go')
@Controller('go')
export class SponsorGoController {
  constructor(private readonly go: SponsorGoService) {}

  @Get(':code')
  @UseGuards(OptionalFirebaseAuthGuard, RateLimitGuard)
  @RateLimit(AFFILIATE_TRACKING_RATE_LIMIT)
  @ApiOperation({
    summary:
      'Sponsored short link. Guest → app hop / 401. Authed → click + mint + 302 or JSON location.',
  })
  async redirect(
    @Param('code') code: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const user = req['user'] as { sub?: string; userId?: string } | undefined;
    const userId =
      (typeof user?.sub === 'string' && user.sub.trim()) ||
      (typeof user?.userId === 'string' && user.userId.trim()) ||
      '';

    if (!userId) {
      // Week A pending-intent: no click/mint on guest abort.
      if (wantsJson(req)) {
        throw new UnauthorizedException({
          login_required: true,
          code,
          reason: 'login_required',
        });
      }
      const appOrigin = customerAppOrigin();
      res.redirect(302, `${appOrigin}/go/${encodeURIComponent(code)}`);
      return;
    }

    const result = await this.go.redirectAuthenticated(
      code,
      userId,
      readTapClient(req),
    );
    if (wantsJson(req)) {
      res.status(200).json({
        location: result.location,
        click_id: result.click_id,
      });
      return;
    }
    res.redirect(302, result.location);
  }
}

function wantsJson(req: Request): boolean {
  const accept = String(req.headers.accept ?? '').toLowerCase();
  if (!accept) return false;
  if (accept.includes('text/html')) return false;
  return accept.includes('application/json');
}

function customerAppOrigin(): string {
  const raw =
    process.env.CUSTOMER_FRONTEND_URL?.trim() ||
    process.env.CUSTOMER_APP_URL?.trim() ||
    process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ||
    'https://app.gogocash.co';
  return raw.replace(/\/+$/, '');
}
