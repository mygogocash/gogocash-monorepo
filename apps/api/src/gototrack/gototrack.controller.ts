import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ActivationRequestDto } from './dto/activation-request.dto';
import { DetectionRequestDto } from './dto/detection-request.dto';
import { GototrackSettingsDto } from './dto/gototrack-settings.dto';
import { ACTIVATE_RATE_LIMIT, DETECT_RATE_LIMIT } from './gototrack-rate-limit';
import { GototrackService } from './gototrack.service';
import { readTapClient } from 'src/tracking-tap/tap-client';

const getRequestUserId = (req: Request) => {
  const user = req['user'] as { sub?: string; userId?: string } | undefined;
  const id = user?.sub || user?.userId;
  if (!id) throw new UnauthorizedException('Missing authenticated user');
  return id;
};

@ApiTags('GoGoTrack')
@Controller('gototrack')
@TermsAccess('current_required')
export class GototrackController {
  constructor(private readonly gototrackService: GototrackService) {}

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('merchants')
  getMerchants(@Query('country') country?: string) {
    return this.gototrackService.listCatalogMerchants(country);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('merchants/search')
  searchMerchants(
    @Query('q') query?: string,
    @Query('country') country?: string,
  ) {
    return this.gototrackService.searchPublicMerchants(query, country);
  }

  // Authentication runs first so unauthenticated traffic never consumes the
  // detect write budget (knowledge/identity/guard-ordering.md). The 5-minute
  // per-package cooldown that bounds this endpoint in practice lives in the
  // client and cannot be trusted — see DETECT_RATE_LIMIT for the sizing.
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(DETECT_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: DetectionRequestDto })
  @ApiResponse({ status: 201, description: 'Detection event recorded' })
  @Post('detect')
  detect(@Body() detectionRequest: DetectionRequestDto, @Req() req: Request) {
    return this.gototrackService.detect(
      getRequestUserId(req),
      detectionRequest,
    );
  }

  // Authentication must run first so unauthenticated traffic never consumes
  // mint-handler capacity or reaches the external affiliate provider.
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(ACTIVATE_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ActivationRequestDto })
  @ApiResponse({ status: 201, description: 'Cashback activation created' })
  @Post('activate')
  activate(
    @Body() activationRequest: ActivationRequestDto,
    @Req() req: Request,
  ) {
    return this.gototrackService.activate(
      getRequestUserId(req),
      activationRequest,
      readTapClient(req),
    );
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('timeline')
  getTimeline(@Req() req: Request) {
    return this.gototrackService.getMemberTimeline(getRequestUserId(req));
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('screenshot')
  createScreenshotJob(@Req() req: Request) {
    return this.gototrackService.createScreenshotJob(getRequestUserId(req));
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('screenshot/:id')
  getScreenshotJob(@Param('id') id: string, @Req() req: Request) {
    return this.gototrackService.getScreenshotJob(getRequestUserId(req), id);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('settings')
  getSettings(@Req() req: Request) {
    return this.gototrackService.getSettings(getRequestUserId(req));
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: GototrackSettingsDto })
  @Post('settings')
  updateSettings(@Body() settings: GototrackSettingsDto, @Req() req: Request) {
    return this.gototrackService.updateSettings(
      getRequestUserId(req),
      settings,
    );
  }
}
