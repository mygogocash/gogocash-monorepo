import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { SubmitMinigameAttemptDto } from './dto/submit-minigame-attempt.dto';
import { MinigameService } from './minigame.service';

@ApiTags('Minigame')
@Controller('minigame')
export class MinigameController {
  constructor(private readonly service: MinigameService) {}

  /**
   * Today's board. Public: the puzzle is the same for everyone and carries no
   * member data, so a logged-out visitor can play. Earning, when it lands,
   * will require a session — playing never will.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60, key: 'minigame-today' })
  @Get(':gameKey/today')
  @ApiOperation({
    summary: "Today's puzzle for a game. Givens only — never the solution.",
  })
  today(@Param('gameKey') gameKey: string) {
    return this.service.today(gameKey);
  }

  /**
   * Submit a finished board.
   *
   * Authenticated because it writes an attempt row against a member, and
   * because this is the endpoint that will award points. The rate limit uses
   * a two-bucket scheme so one NAT'd network cannot exhaust a member's budget
   * — see `resolveClientKey` for why the per-client ceiling is the wider one.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    key: 'minigame-attempt',
    authenticatedPrincipal: { maxPerClient: 300 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post(':gameKey/attempt')
  @ApiOperation({
    summary:
      'Judge a submitted board. The server rebuilds the puzzle and replays the move log; nothing the client claims is trusted.',
  })
  submit(
    @Req() req: Request,
    @Param('gameKey') gameKey: string,
    @Body() body: SubmitMinigameAttemptDto,
  ) {
    const user = req['user'] as { sub?: string } | undefined;
    return this.service.submit({
      userId: String(user?.sub ?? ''),
      gameKey,
      puzzleDay: body.puzzle_day,
      board: body.board,
      moves: body.moves,
      durationMs: body.duration_ms,
      hintsUsed: body.hints_used,
    });
  }
}
