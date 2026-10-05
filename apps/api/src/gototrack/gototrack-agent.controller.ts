import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AgentActivateCashbackDto } from './dto/agent-activate-cashback.dto';
import { AgentMatchMerchantDto } from './dto/agent-match-merchant.dto';
import { GototrackAgentService } from './gototrack-agent.service';
import { readTapClient } from 'src/tracking-tap/tap-client';
import { ACTIVATE_RATE_LIMIT, DETECT_RATE_LIMIT } from './gototrack-rate-limit';

const getRequestUserId = (req: Request) => {
  const user = req['user'] as { sub?: string; userId?: string } | undefined;
  const id = user?.sub || user?.userId;
  if (!id) throw new UnauthorizedException('Missing authenticated user');
  return id;
};

@ApiTags('GoGoTrack Agent')
@Controller('agent/v1/gototrack')
@TermsAccess('current_required')
export class GototrackAgentController {
  constructor(private readonly agentService: GototrackAgentService) {}

  // #972 defect 1 — this route previously declared RateLimitGuard ONLY, which
  // published the merchant catalogue and its cashback rates to the open
  // internet and let anonymous callers drive repeated full-collection reads of
  // `gogosense_merchants` (Atlas M0 = 512 MB). Its sibling
  // `GET /gototrack/merchants/search` was already authenticated, so the gap was
  // an accident rather than a decision. Auth first, then the rate limit, per
  // knowledge/identity/guard-ordering.md.
  @Get('merchants/search')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Agent — search enabled GoGoTrack merchants with structured options cards',
  })
  searchMerchants(@Query('q') query?: string) {
    return this.agentService.searchMerchants(query);
  }

  // #972 defect 2 follow-up — match-merchant delegates to
  // GototrackService.detect (Mongo write + full-catalogue match), the same
  // paid-ish write path that DETECT_RATE_LIMIT closes on POST /gototrack/detect.
  // Auth alone left this as an unthrottled second surface; the shared `key` on
  // DETECT_RATE_LIMIT exists specifically so a second detect surface joins the
  // ceiling instead of silently doubling it.
  @Post('match-merchant')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(DETECT_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: AgentMatchMerchantDto })
  @ApiOperation({
    summary:
      'Agent — match a merchant from chat context and record a detection event',
  })
  matchMerchant(@Body() body: AgentMatchMerchantDto, @Req() req: Request) {
    return this.agentService.matchMerchant(getRequestUserId(req), body);
  }

  // Authentication must run first so unauthenticated traffic never consumes
  // mint-handler capacity or reaches the external affiliate provider. This
  // delegates to the same GototrackService.activate that
  // GototrackController.activate protects — the budget must stay shared so
  // the two routes to the same provider call can't drift apart.
  @Post('activate-cashback')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit(ACTIVATE_RATE_LIMIT)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: AgentActivateCashbackDto })
  @ApiOperation({
    summary:
      'Agent — activate cashback tracking and return affiliate + app deeplinks',
  })
  activateCashback(
    @Body() body: AgentActivateCashbackDto,
    @Req() req: Request,
  ) {
    return this.agentService.activateCashback(
      getRequestUserId(req),
      body,
      readTapClient(req),
    );
  }

  @Get('timeline')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Agent — fetch user GoGoTrack detection and activation history',
  })
  getTimeline(@Req() req: Request) {
    return this.agentService.getTimeline(getRequestUserId(req));
  }
}
