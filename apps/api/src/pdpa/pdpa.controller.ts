import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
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
   * Session-bound data export. Subject is always req.user.sub — any body id
   * fields are ignored (DTO only allows locale).
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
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
