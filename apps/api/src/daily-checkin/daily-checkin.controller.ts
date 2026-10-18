import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { assertDailyCheckinEnabled } from './daily-checkin-enabled';
import { DailyCheckinEnabledGuard } from './daily-checkin-enabled.guard';
import { DailyCheckinService } from './daily-checkin.service';
import { ClaimDailyCheckinDto } from './dto/claim-daily-checkin.dto';

type MemberRequest = { user?: { sub?: string } };

const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;

/**
 * The claim's real fence is one row per member per Bangkok day, so the key
 * is never stored; it is required so every client is built retry-safe (one
 * stable key per `day_key`) from the start. Same shape rule as the withdraw
 * and reward-grant keys.
 */
function requireClaimIdempotencyKey(raw: string | undefined): void {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) {
    throw new BadRequestException('Idempotency-Key header is required.');
  }
  if (
    key.length > IDEMPOTENCY_KEY_MAX_LENGTH ||
    !IDEMPOTENCY_KEY_PATTERN.test(key)
  ) {
    throw new BadRequestException(
      'The Idempotency-Key header you provided is not valid.',
    );
  }
}

function requireUserId(req: MemberRequest): string {
  const userId = req.user?.sub?.trim();
  if (!userId) {
    throw new UnauthorizedException(
      'Your session has expired. Please sign in again.',
    );
  }
  return userId;
}

/**
 * Daily Rewards (plan 2026-09-27-v2-engagement, Contracts table).
 *
 * The member is always `req.user.sub`, never the body or params. Guards run
 * FirebaseAuthGuard → TermsAcceptanceGuard → RateLimitGuard, as on
 * `rewarded-ads.controller.ts`, so the rate-limit budget is per member.
 * Terms access is `current_required` (owner decision 2026-09-27): status and
 * claim answer 428 TERMS_REACCEPTANCE_REQUIRED until the member accepts the
 * latest Terms, and the app shows its Terms prompt. The guest schedule preview
 * has no session and no Terms guard, so it stays public.
 * The kill switch is checked first on every route: `DailyCheckinEnabledGuard`
 * is a controller-level guard, so Nest runs it before the method guards and
 * the global ValidationPipe. While the switch is off, all three routes answer
 * 404 `DAILY_CHECKIN_DISABLED` before anything else is validated. The handlers
 * repeat the check so a route can never serve with the guard missing.
 */
@ApiTags('rewards')
@Controller('rewards/daily-checkin')
@UseGuards(DailyCheckinEnabledGuard)
@TermsAccess('current_required')
export class DailyCheckinController {
  constructor(private readonly dailyCheckin: DailyCheckinService) {}

  @Get()
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    key: 'rewards:daily-checkin-status',
    authenticatedPrincipal: { maxPerClient: 120 },
  })
  // The member's own status (v2: it can also carry a bearer coupon code).
  @Header('Cache-Control', 'private, no-store')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async status(@Req() req: MemberRequest) {
    assertDailyCheckinEnabled();
    return this.dailyCheckin.getStatus(requireUserId(req));
  }

  @Get('schedule')
  @UseGuards(RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 60,
    key: 'rewards:daily-checkin-schedule',
  })
  async schedule() {
    assertDailyCheckinEnabled();
    return this.dailyCheckin.getSchedule();
  }

  @Post('claim')
  @HttpCode(200)
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    key: 'rewards:daily-checkin-claim',
    authenticatedPrincipal: { maxPerClient: 60 },
  })
  @Header('Cache-Control', 'private, no-store')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Stable per Bangkok day_key; a retry reuses it.',
  })
  @ApiBody({ type: ClaimDailyCheckinDto })
  async claim(
    @Req() req: MemberRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    // Validated as `{}` by the global pipe; never read.
    @Body() _body: ClaimDailyCheckinDto,
  ) {
    assertDailyCheckinEnabled();
    const userId = requireUserId(req);
    requireClaimIdempotencyKey(idempotencyKey);
    return this.dailyCheckin.claim(userId);
  }
}
