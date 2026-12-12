import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  NotFoundException,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { CreateRewardedAdPermitDto } from './dto/create-rewarded-ad-permit.dto';
import {
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  AD_REWARD_PLACEMENT_DOUBLE_REWARD,
  isRewardedAdsDoubleEnabled,
} from './rewarded-ads-double';
import { isRewardedAdsEnabled } from './rewarded-ads-enabled';
import { extractSsvQueryString, RewardedAdsSsvError } from './rewarded-ads-ssv';
import { RewardedAdsService } from './rewarded-ads.service';

@ApiTags('ads')
@Controller('ads/rewarded')
@TermsAccess('essential')
export class RewardedAdsController {
  private readonly logger = new Logger(RewardedAdsController.name);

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
  ) {
    this.assertEnabled();
    if (
      (body.placementId === AD_REWARD_PLACEMENT_DOUBLE_REWARD ||
        body.placementId === AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST) &&
      !isRewardedAdsDoubleEnabled()
    ) {
      throw this.disabled();
    }
    return this.rewardedAds.issuePermit(
      this.requireUserId(req),
      body.placementId,
      new Date(),
      body.grant,
    );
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
        // The code, and for a refused field the name Google documents for
        // it (`other` for any name it does not): never the message, which
        // can carry callback text (a key_id), and never a value.
        this.logger.warn(
          `rewarded_ads_ssv_refused code=${error.code}${
            error.field === null ? '' : ` field=${error.field}`
          }`,
        );
        throw new BadRequestException({
          code: 'REWARDED_ADS_SSV_INVALID',
          message: 'Invalid rewarded-ad callback.',
        });
      }
      throw error;
    }
  }

  private assertEnabled(): void {
    if (!isRewardedAdsEnabled()) throw this.disabled();
  }

  private disabled(): NotFoundException {
    return new NotFoundException({
      code: 'REWARDED_ADS_DISABLED',
      message: 'Not found',
    });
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
