import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { PlayIntegrityChallengeDto } from './dto/play-integrity-challenge.dto';
import { PlayIntegrityChallengeService } from './play-integrity-challenge.service';
import {
  playIntegrityCloudProjectNumber,
  resolvePlayIntegrityMode,
} from './play-integrity-mode';

export type PlayIntegrityChallengeResponse =
  | { enabled: false }
  | {
      enabled: true;
      nonce: string;
      expires_at: string;
      cloud_project_number?: string;
    };

@ApiTags('play-integrity')
@Controller('play-integrity')
@TermsAccess('essential')
export class PlayIntegrityController {
  constructor(private readonly challenges: PlayIntegrityChallengeService) {}

  /**
   * Mint the nonce the Android app passes to a classic Play Integrity request
   * before one money action. With PLAY_INTEGRITY_MODE off this answers
   * `{ enabled: false }` and the app sends no token at all.
   *
   * Rate limited per member (10 a minute): every nonce can buy one decode
   * call against the shared daily quota, so the nonce supply is the cap. The
   * per-client ceiling is higher because members behind one carrier NAT
   * address share it; a throttled challenge would look like a missing token.
   */
  @Post('challenge')
  @HttpCode(200)
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    authenticatedPrincipal: { maxPerClient: 60 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: PlayIntegrityChallengeDto })
  async challenge(
    @Req() req: { user?: { sub?: string } },
    @Body() body: PlayIntegrityChallengeDto,
  ): Promise<PlayIntegrityChallengeResponse> {
    if (resolvePlayIntegrityMode() === 'off') return { enabled: false };

    const userId = req.user?.sub?.trim();
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new UnauthorizedException(
        'Your session has expired. Please sign in again.',
      );
    }
    const { nonce, expiresAt } = await this.challenges.issue({
      userId,
      action: body.action,
      idempotencyKey: body.idempotency_key?.trim() || undefined,
    });
    const cloudProjectNumber = playIntegrityCloudProjectNumber();
    return {
      enabled: true,
      nonce,
      expires_at: expiresAt.toISOString(),
      ...(cloudProjectNumber
        ? { cloud_project_number: cloudProjectNumber }
        : {}),
    };
  }
}
