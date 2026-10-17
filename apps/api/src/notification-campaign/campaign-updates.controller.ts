import { createHash } from 'node:crypto';

import type {
  CampaignUpdateItem,
  CampaignUpdatesListResponse,
  CampaignUpdatesSummary,
} from '@gogocash/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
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

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';

import { isCampaignInboxEnabled } from './campaign-inbox-enabled';
import { CampaignUpdatesService } from './campaign-updates.service';
import {
  CampaignUpdatesLocaleQueryDto,
  ListCampaignUpdatesQueryDto,
  MarkCampaignUpdatesReadDto,
} from './dto/campaign-updates.dto';

/** 60 requests a minute per signed-in member; a wider ceiling per client. */
const MEMBER_RATE = { windowMs: 60_000, max: 60 } as const;
const PER_CLIENT_CEILING = { maxPerClient: 300 } as const;

/**
 * The member's "GoGoCash updates" feed.
 *
 * Same guard pair as `NotificationController` (Firebase auth, then Terms), plus
 * a per-principal rate limit. No route takes a user id: the subject comes from
 * the verified token only, and every read is filtered by it. Off unless
 * `CAMPAIGN_INBOX_ENABLED=1`, when every route answers 404 `UPDATES_DISABLED`
 * so the app hides the feed row.
 */
@ApiTags('notifications')
@Controller('notifications/updates')
@TermsAccess('current_required')
export class CampaignUpdatesController {
  constructor(private readonly updates: CampaignUpdatesService) {}

  @Get()
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    ...MEMBER_RATE,
    key: 'notifications:updates:list',
    authenticatedPrincipal: PER_CLIENT_CEILING,
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({ summary: "This member's GoGoCash updates, newest first." })
  async list(
    @Req() req: Request,
    @Query() query: ListCampaignUpdatesQueryDto,
  ): Promise<CampaignUpdatesListResponse> {
    this.assertEnabled();
    return this.updates.list(this.requireSubject(req), {
      cursor: query.cursor,
      limit: query.limit,
      locale: query.locale,
    });
  }

  /**
   * Unread badge and hub preview. Polled on focus, so it carries an ETag:
   * Express answers a matching `If-None-Match` with 304 and no body.
   */
  @Get('summary')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    ...MEMBER_RATE,
    key: 'notifications:updates:summary',
    authenticatedPrincipal: PER_CLIENT_CEILING,
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Unread count and the newest update.' })
  async summary(
    @Req() req: Request,
    @Query() query: CampaignUpdatesLocaleQueryDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CampaignUpdatesSummary> {
    this.assertEnabled();
    const summary = await this.updates.summary(this.requireSubject(req), {
      locale: query.locale,
    });
    const etag = createHash('sha256')
      .update(`${query.locale ?? ''}|${JSON.stringify(summary)}`)
      .digest('hex')
      .slice(0, 32);
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('ETag', `"${etag}"`);
    return summary;
  }

  @Get(':campaignId')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    ...MEMBER_RATE,
    key: 'notifications:updates:item',
    authenticatedPrincipal: PER_CLIENT_CEILING,
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'One update. 404 unless it was delivered to this member.',
  })
  async getOne(
    @Req() req: Request,
    @Param('campaignId') campaignId: string,
    @Query() query: CampaignUpdatesLocaleQueryDto,
  ): Promise<CampaignUpdateItem> {
    this.assertEnabled();
    return this.updates.getOne(this.requireSubject(req), campaignId, {
      locale: query.locale,
    });
  }

  @Post('read')
  @HttpCode(204)
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({
    ...MEMBER_RATE,
    key: 'notifications:updates:read',
    authenticatedPrincipal: PER_CLIENT_CEILING,
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: MarkCampaignUpdatesReadDto })
  @ApiOperation({
    summary: 'Mark updates read through a time. Idempotent; never moves back.',
  })
  async markRead(
    @Req() req: Request,
    @Body() body: MarkCampaignUpdatesReadDto,
  ): Promise<void> {
    this.assertEnabled();
    await this.updates.markRead(this.requireSubject(req), body.through_sent_at);
  }

  private assertEnabled(): void {
    if (!isCampaignInboxEnabled()) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'UPDATES_DISABLED',
        message: 'Updates are not available right now.',
      });
    }
  }

  /** Fail closed on a missing subject; never fall back to another identity. */
  private requireSubject(req: Request): string {
    const user = req['user'] as { sub?: string } | undefined;
    const sub = user?.sub?.trim();
    if (!sub) {
      throw new UnauthorizedException(
        'Your session is missing. Please sign in again.',
      );
    }
    return sub;
  }
}
