import { createHash } from 'node:crypto';

import type {
  SupportChatHome,
  SupportChatMessagesPage,
  SupportChatSendResult,
} from '@gogocash/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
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
import type { Request, Response } from 'express';

import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RateLimit } from '../auth/rate-limit.decorator';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { TermsAccess } from '../legal-documents/terms-access.decorator';

import {
  SupportChatLocaleQueryDto,
  SupportChatMessagesQueryDto,
} from './dto/support-chat-query.dto';
import { MarkSupportChatReadDto } from './dto/support-chat-read.dto';
import { SendMemberSupportMessageDto } from './dto/support-chat-send.dto';
import {
  isSupportChatEnabled,
  supportChatDisabled,
} from './support-chat-enabled';
import { SupportChatService } from './support-chat.service';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const MINUTE = 60_000;

/**
 * The member's own in-app support thread (plan 2026-09-27 §5.3, S10).
 *
 * Guards, in order: Firebase auth → Terms → per-principal rate limit.
 * `@TermsAccess('essential')`: a member blocked on new Terms can still reach
 * support (T5). No route takes a thread id or a user id — the thread is found
 * from the verified subject only (T1). Off unless `SUPPORT_CHAT_ENABLED=1`,
 * when every route answers 404 `SUPPORT_CHAT_DISABLED`.
 */
@ApiTags('support-chat')
@Controller('support/chat')
@TermsAccess('essential')
export class SupportChatController {
  constructor(private readonly chat: SupportChatService) {}

  /**
   * Thread summary, topics and hours. Polled while the Messages segment is
   * open, so it carries a weak ETag: Express answers a matching
   * `If-None-Match` with 304 and no body.
   */
  @Get()
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: MINUTE,
    max: 120,
    key: 'support:chat:home',
    authenticatedPrincipal: { maxPerClient: 300 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "This member's support thread summary. Never creates a thread.",
  })
  async home(
    @Req() req: Request,
    @Query() query: SupportChatLocaleQueryDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SupportChatHome> {
    assertEnabled();
    const home = await this.chat.home(requireSubject(req), {
      locale: query.locale,
    });
    const etag = createHash('sha256')
      .update(`${query.locale ?? ''}|${JSON.stringify(home)}`)
      .digest('hex')
      .slice(0, 32);
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('ETag', `W/"${etag}"`);
    return home;
  }

  @Get('messages')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: MINUTE,
    max: 120,
    key: 'support:chat:messages',
    authenticatedPrincipal: { maxPerClient: 300 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'A page of this member’s support messages (before / after cursor).',
  })
  async messages(
    @Req() req: Request,
    @Query() query: SupportChatMessagesQueryDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SupportChatMessagesPage> {
    assertEnabled();
    const page = await this.chat.listMessages(requireSubject(req), {
      before: query.before,
      after: query.after,
      limit: query.limit,
      locale: query.locale,
    });
    response.setHeader('Cache-Control', 'private, no-store');
    return page;
  }

  /** 201 on the first write; 200 with the same message on an identical replay. */
  @Post('messages')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: MINUTE,
    max: 10,
    key: 'support:chat:send',
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: SendMemberSupportMessageDto })
  @ApiOperation({ summary: 'Send a message to GoGoCash Support.' })
  async send(
    @Req() req: Request,
    @Body() body: SendMemberSupportMessageDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SupportChatSendResult> {
    assertEnabled();
    const { created, result } = await this.chat.send(requireSubject(req), body);
    response.status(created ? 201 : 200);
    return result;
  }

  @Post('read')
  @HttpCode(204)
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    windowMs: MINUTE,
    max: 60,
    key: 'support:chat:read',
    authenticatedPrincipal: { maxPerClient: 150 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: MarkSupportChatReadDto })
  @ApiOperation({
    summary: 'Mark support messages read through a cursor. Idempotent.',
  })
  async markRead(
    @Req() req: Request,
    @Body() body: MarkSupportChatReadDto,
  ): Promise<void> {
    assertEnabled();
    await this.chat.markRead(requireSubject(req), body.through);
  }
}

function assertEnabled(): void {
  if (!isSupportChatEnabled()) throw supportChatDisabled();
}

/**
 * The verified GoGoCash user id. Fails closed on a missing or malformed
 * subject; never falls back to another identity.
 */
function requireSubject(req: Request): string {
  const user = req['user'] as { sub?: unknown } | undefined;
  const sub = typeof user?.sub === 'string' ? user.sub.trim() : '';
  if (!EXACT_OBJECT_ID_HEX.test(sub)) {
    throw new UnauthorizedException(
      'Your session is missing. Please sign in again.',
    );
  }
  return sub.toLowerCase();
}
