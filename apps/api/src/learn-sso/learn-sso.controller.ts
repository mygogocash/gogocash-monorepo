import {
  Body,
  Controller,
  Get,
  Header,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import {
  AuthorizeLearnSsoDto,
  ConsumeLearnLogoutDto,
  ExchangeLearnSsoDto,
  RevokeLearnSessionDto,
} from './dto/learn-sso.dto';
import { LearnSessionGuard, LEARN_SESSION_HEADER } from './learn-session.guard';
import { LearnServerGuard } from './learn-server.guard';
import { LearnSsoService, ResolvedLearnSession } from './learn-sso.service';

type LearnRequest = Request & {
  user?: { sub?: unknown; userId?: unknown };
  learnSession?: ResolvedLearnSession;
};

@ApiTags('Learn SSO')
@Controller('auth')
export class LearnSsoController {
  constructor(private readonly learnSso: LearnSsoService) {}

  @Post('learn-sso/authorize')
  @UseGuards(FirebaseAuthGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10, key: 'learn-sso-authorize' })
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  authorize(@Req() request: LearnRequest, @Body() body: AuthorizeLearnSsoDto) {
    return this.learnSso.authorize(request.user ?? {}, body);
  }

  @Post('learn-sso/exchange')
  @UseGuards(LearnServerGuard)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  exchange(@Body() body: ExchangeLearnSsoDto) {
    return this.learnSso.exchange(body);
  }

  @Post('learn-sso/logout/consume')
  @UseGuards(FirebaseAuthGuard)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  consumeLogout(
    @Req() request: LearnRequest,
    @Body() body: ConsumeLearnLogoutDto,
  ) {
    return this.learnSso.consumeLogoutGrant(request.user ?? {}, body);
  }

  @Get('learn-session/profile')
  @UseGuards(LearnServerGuard, LearnSessionGuard)
  @Header('Cache-Control', 'private, no-store')
  @Header('Pragma', 'no-cache')
  profile(@Req() request: LearnRequest) {
    return this.learnSso.getProfile(request.learnSession!);
  }

  @Post('learn-session/revoke')
  @UseGuards(LearnServerGuard, LearnSessionGuard)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  revoke(@Req() request: LearnRequest, @Body() body: RevokeLearnSessionDto) {
    const value = request.headers[LEARN_SESSION_HEADER];
    const token = (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
    return this.learnSso.revokeAndCreateLogoutGrant(
      request.learnSession!,
      token,
      body.returnTo,
    );
  }
}
