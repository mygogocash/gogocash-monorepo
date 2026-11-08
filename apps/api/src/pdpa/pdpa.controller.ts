import {
  Body,
  Controller,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RequestDataExportDto } from './dto/request-data-export.dto';
import { RecordConsentDto } from './dto/record-consent.dto';
import { PdpaExportService } from './pdpa-export.service';
import { PdpaConsentService } from './pdpa-consent.service';
import { extractAnalyticsContext } from 'src/analytics/analytics-context';

@ApiTags('pdpa')
@Controller('pdpa')
@TermsAccess('essential')
export class PdpaController {
  constructor(
    private readonly exportService: PdpaExportService,
    private readonly consentService: PdpaConsentService,
  ) {}

  /**
   * PDPA consent capture (prod-readiness F13). Public: cookie/tracking consent
   * is recorded for anonymous visitors too, keyed by the client's per-install
   * consentId. OptionalFirebaseAuthGuard attaches userId when a valid Bearer
   * is present; invalid tokens are rejected (401). Rate-limited to stop
   * anonymous consent-record flooding.
   */
  @UseGuards(OptionalFirebaseAuthGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiBearerAuth()
  @Post('consent')
  recordConsent(@Req() req: Request, @Body() body: RecordConsentDto) {
    const user = req['user'] as { sub?: string } | undefined;
    return this.consentService.recordConsent(body, user?.sub);
  }

  /**
   * Bounded repair for sessions minted before every auth exchange propagated
   * the install consent id. Both identities are request-derived: the account
   * comes only from the verified backend bearer token and the install comes
   * only from X-PDPA-Consent-ID. Caller-supplied body ids are never read.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 6,
    key: 'pdpa:consent-account-link',
    authenticatedPrincipal: { maxPerClient: 60 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('consent/account-link')
  linkConsentToCurrentUser(@Req() req: Request) {
    const user = req['user'] as { sub?: string } | undefined;
    const userId = user?.sub?.trim();
    if (!userId) {
      throw new UnauthorizedException(
        'Your session has expired. Please sign in again.',
      );
    }

    const consentId = extractAnalyticsContext(req).consentId;
    if (!consentId) {
      return { linked: false };
    }
    return this.consentService.linkConsentToUser(consentId, userId);
  }

  /**
   * Session-bound data export. Subject is always req.user.sub — any body id
   * fields are ignored (DTO only allows locale).
   *
   * P-M1 (#5862): each export builds a zip of up to 25 MB in memory and sends
   * an email. The service holds one export per member a day, with requests
   * sent together included; this budget, spent after sign-in, stops one
   * client from flooding the route.
   *
   * R1-L1 (#5862 review round 1): 2 a minute per signed-in member, not per
   * address. A per-address budget was shared by members behind one carrier
   * NAT, and a caller who forged the address header (while `CF_EDGE_SECRET`
   * is unset) was never stopped. The address keeps a ceiling of 10 a minute
   * across all its members.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 2,
    authenticatedPrincipal: { maxPerClient: 10 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('data-export')
  requestDataExport(@Req() req: Request, @Body() body: RequestDataExportDto) {
    const user = req['user'] as { sub?: string };
    const userId = user?.sub;
    if (!userId) {
      throw new Error('Authenticated subject missing');
    }
    return this.exportService.requestDataExport(userId, body.locale ?? 'en');
  }
}
