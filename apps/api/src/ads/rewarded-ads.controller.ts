import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { isMaintenanceRefusal } from '@gogocash/contracts';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { CreateRewardedAdPermitDto } from './dto/create-rewarded-ad-permit.dto';
import { isRewardedAdsEnabled } from './rewarded-ads-enabled';
import { extractSsvQueryString, RewardedAdsSsvError } from './rewarded-ads-ssv';
import { RewardedAdsService } from './rewarded-ads.service';
import { ConsumesRawBody } from '../common/consumes-raw-body.decorator';
import { MaintenanceExempt } from '../common/maintenance.decorators';

@ApiTags('ads')
@Controller('ads/rewarded')
@TermsAccess('essential')
export class RewardedAdsController {
  constructor(private readonly rewardedAds: RewardedAdsService) {}

  @Post('permit')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    key: 'ads:rewarded-permit',
    authenticatedPrincipal: { maxPerClient: 60 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: CreateRewardedAdPermitDto })
  async issuePermit(
    @Req() req: { user?: { sub?: string } },
    @Body() body: CreateRewardedAdPermitDto,
    @Res({ passthrough: true })
    res?: { setHeader(name: string, value: string): unknown },
  ) {
    this.assertEnabled();
    try {
      return await this.rewardedAds.issuePermit(
        this.requireUserId(req),
        body.placementId,
      );
    } catch (error) {
      // Paused issuance (#3011) answers the maintenance contract, which
      // carries Retry-After equal to the body's retry_after_seconds.
      const retryAfter = maintenanceRetryAfter(error);
      if (retryAfter !== null) res?.setHeader('Retry-After', retryAfter);
      throw error;
    }
  }

  @Get('status')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    key: 'ads:rewarded-status',
    authenticatedPrincipal: { maxPerClient: 120 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async status(@Req() req: { user?: { sub?: string } }) {
    this.assertEnabled();
    return this.rewardedAds.getStatus(this.requireUserId(req));
  }

  @ConsumesRawBody()
  @MaintenanceExempt()
  @Get('ssv')
  @HttpCode(200)
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 120, key: 'ads:rewarded-ssv' })
  ssvGet(
    @Req()
    req: {
      originalUrl?: string;
      url?: string;
      rawBody?: Buffer;
      body?: unknown;
    },
  ) {
    return this.handleSsv(req);
  }

  @ConsumesRawBody()
  @MaintenanceExempt()
  @Post('ssv')
  @HttpCode(200)
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 120, key: 'ads:rewarded-ssv' })
  ssvPost(
    @Req()
    req: {
      originalUrl?: string;
      url?: string;
      rawBody?: Buffer;
      body?: unknown;
    },
  ) {
    return this.handleSsv(req);
  }

  private async handleSsv(req: {
    originalUrl?: string;
    url?: string;
    rawBody?: Buffer;
    body?: unknown;
  }) {
    if (!isRewardedAdsEnabled()) {
      return { ok: true, minted: false, reason: 'disabled' };
    }
    try {
      return await this.rewardedAds.handleSsv({
        queryString: extractSsvQueryString(req),
      });
    } catch (error) {
      if (error instanceof RewardedAdsSsvError) {
        throw new BadRequestException({
          code: 'REWARDED_ADS_SSV_INVALID',
          message: 'Invalid rewarded-ad callback.',
        });
      }
      throw error;
    }
  }

  private assertEnabled(): void {
    if (!isRewardedAdsEnabled()) {
      throw new NotFoundException({
        code: 'REWARDED_ADS_DISABLED',
        message: 'Not found',
      });
    }
  }

  private requireUserId(req: { user?: { sub?: string } }): string {
    const userId = req.user?.sub?.trim();
    if (!userId) {
      throw new UnauthorizedException(
        'Your session has expired. Please sign in again.',
      );
    }
    return userId;
  }
}

/** `Retry-After` for a MAINTENANCE refusal, or null for any other error. */
function maintenanceRetryAfter(error: unknown): string | null {
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse() as {
    code?: unknown;
    retry_after_seconds?: unknown;
  };
  if (!isMaintenanceRefusal(error.getStatus(), body?.code)) return null;
  const seconds = body.retry_after_seconds;
  return Number.isSafeInteger(seconds) && (seconds as number) > 0
    ? String(seconds)
    : null;
}
