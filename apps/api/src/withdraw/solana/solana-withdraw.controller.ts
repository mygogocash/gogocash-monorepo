import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiParam,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';

import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { PlayIntegrityAction } from 'src/play-integrity/play-integrity-action.decorator';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';

import { SolanaChallengeDto, SolanaSubmitDto } from './dto/solana-withdraw.dto';
import {
  SolanaWithdrawService,
  type SolanaChallengeView,
  type SolanaWithdrawConfigView,
} from './solana-withdraw.service';
import type { SolanaWithdrawStatusView } from './solana-withdraw-view';

/**
 * #2988 — the Solana USDC rail's member routes (contract v0 §7.1).
 *
 * Guards in the contract's order: FirebaseAuthGuard, TermsAcceptanceGuard,
 * RateLimitGuard, and on the submit PlayIntegrityGuard LAST, so a nonce is
 * only consumed for a signed-in, rate-limited member. The submit's action is
 * `tokenOptional`: a dApp Store build can never be Play-recognised, and a
 * token that is presented is still verified. Rate limits key on the member
 * with a per-client ceiling (`withdraw:solana:<route>`).
 *
 * Off by default: every route is reachable, and with the rail off `GET
 * config` answers the disabled shape while the challenge answers `503
 * SOLANA_RAIL_UNAVAILABLE` (`disabled`). The submit answers its body and
 * challenge checks first (§7.1 steps 2 to 7), so a non-member cannot tell on
 * from off (SEC-12); a submit that gets past them answers the same `503` at
 * step 8, before any write.
 *
 * Terms: `essential`, as the legacy `WithdrawController`: a member's access
 * to their own balance is not gated on re-accepting changed Terms, so the
 * §7.2 `428 TERMS_REACCEPTANCE_REQUIRED` row cannot fire on these routes.
 * Moving the rail to `current_required` is an owner and legal decision.
 */
@ApiTags('withdraw')
@ApiSecurity('access-token')
@ApiBearerAuth()
@TermsAccess('essential')
@Controller('withdraw/solana')
export class SolanaWithdrawController {
  constructor(private readonly solana: SolanaWithdrawService) {}

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    key: 'withdraw:solana:config',
    authenticatedPrincipal: { maxPerClient: 120 },
  })
  @Get('config')
  getConfig(
    @Req() req: AuthenticatedRequest,
  ): Promise<SolanaWithdrawConfigView> {
    return this.solana.getConfig(req.user?.sub as string);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    key: 'withdraw:solana:challenge',
    authenticatedPrincipal: { maxPerClient: 40 },
  })
  @HttpCode(201)
  @Post('challenge')
  createChallenge(
    @Req() req: AuthenticatedRequest,
    @Body() body: SolanaChallengeDto,
  ): Promise<SolanaChallengeView> {
    return this.solana.createChallenge(req.user?.sub as string, body);
  }

  @UseGuards(
    FirebaseAuthGuard,
    TermsAcceptanceGuard,
    RateLimitGuard,
    PlayIntegrityGuard,
  )
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    key: 'withdraw:solana:withdrawals',
    authenticatedPrincipal: { maxPerClient: 20 },
  })
  @PlayIntegrityAction('withdraw.solana_submit', { tokenOptional: true })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'solana-<challenge_id>; a retry returns the same withdrawal.',
  })
  @HttpCode(201)
  @Post('withdrawals')
  async submit(
    @Req() req: AuthenticatedRequest,
    @Body() body: SolanaSubmitDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SolanaWithdrawStatusView & { reused: boolean }> {
    const result = await this.solana.submit(
      req.user?.sub as string,
      idempotencyKey,
      body,
    );
    // §7.1: 201 for a new row, 200 for a replay.
    res.status(result.httpStatus);
    return result.body;
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 60,
    key: 'withdraw:solana:withdrawal',
    authenticatedPrincipal: { maxPerClient: 240 },
  })
  @ApiParam({ name: 'id', description: 'Withdrawal id, 24 lowercase hex.' })
  @Get('withdrawals/:id')
  getWithdrawal(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<SolanaWithdrawStatusView> {
    return this.solana.getWithdrawal(req.user?.sub as string, id);
  }
}
