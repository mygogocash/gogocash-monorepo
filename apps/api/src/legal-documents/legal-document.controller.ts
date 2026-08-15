import {
  Body,
  Controller,
  Get,
  HttpException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AcceptTermsDto, DeclineTermsDto } from './dto/legal-document.dto';
import { LegalDocumentService } from './legal-document.service';
import { TermsAcceptanceGuard } from './terms-acceptance.guard';
import { TermsAccess } from './terms-access.decorator';
import { TERMS_DECISION_RATE_LIMIT } from './terms-decision-rate-limit';

@ApiTags('Legal Documents')
@Controller('legal-documents')
export class LegalDocumentController {
  constructor(private readonly service: LegalDocumentService) {}

  @Get()
  async list(@Res({ passthrough: true }) response: Response) {
    const index = await this.service.listPublic();
    const hash = createHash('sha256')
      .update(JSON.stringify(index))
      .digest('hex');
    this.setContentHeaders(response, hash);
    return index;
  }

  @Get('readiness')
  @TermsAccess('essential')
  async readiness() {
    const readiness = await this.service.availabilityReadiness();
    if (!readiness.ready) {
      throw new HttpException(
        { statusCode: 503, code: 'LEGAL_UNAVAILABLE', ...readiness },
        503,
      );
    }
    return readiness;
  }

  @Get(':slug/current')
  async current(
    @Param('slug') slug: string,
    @Res({ passthrough: true }) response: Response,
    @Query('market') market?: string,
  ) {
    // ?market serves the market variant slug (<slug>-<market>) when one is
    // authored, falling back to the base document (M2). The registration
    // terms-acceptance flow deliberately does not send this — see
    // getCurrentForMarket.
    const document = await this.service.getCurrentForMarket(slug, market);
    this.setContentHeaders(response, document.contentSha256);
    return document;
  }

  @Get(':slug/versions/:version')
  async version(
    @Param('slug') slug: string,
    @Param('version') version: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const document = await this.service.getVersion(slug, version);
    this.setContentHeaders(response, document.contentSha256, true);
    return document;
  }

  @Get('terms/acceptance-status')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  acceptanceStatus(@Req() request: Request) {
    const user = (request as Request & { user?: { sub?: string } }).user;
    return this.service.acceptanceStatus(String(user?.sub ?? ''));
  }

  @Post('terms/acceptances')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(TERMS_DECISION_RATE_LIMIT)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  accept(@Req() request: Request, @Body() dto: AcceptTermsDto) {
    const user = (request as Request & { user?: { sub?: string } }).user;
    return this.service.acceptTerms(String(user?.sub ?? ''), dto);
  }

  @Post('terms/declines')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(TERMS_DECISION_RATE_LIMIT)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  decline(@Req() request: Request, @Body() dto: DeclineTermsDto) {
    const user = (request as Request & { user?: { sub?: string } }).user;
    return this.service.declineTerms(String(user?.sub ?? ''), dto);
  }

  private setContentHeaders(
    response: Response,
    hash: string,
    immutable = false,
  ): void {
    response.setHeader('ETag', `"${hash}"`);
    response.setHeader(
      'Cache-Control',
      immutable
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=0, s-maxage=60, must-revalidate',
    );
  }
}
